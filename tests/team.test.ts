// The team: what is measured, who gets which data, what binds the leader, and
// how the record of each member changes his weight.

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { readJsonAnswer } from '../src/llm/json-answer.ts';
import { readChecks, readOpinions, readWishes } from '../src/team/answers.ts';
import { HOUR, conditionAt, expectedMove, hoursOfCondition, oddsAfter, turningLevels, turns } from '../src/team/conditions.ts';
import { FlowRecord, meaningOf } from '../src/team/flow.ts';
import { MarketHistory, type Bar } from '../src/team/history.ts';
import { barriersFor, forbidden, teamView, type Around, type Voice } from '../src/team/rules.ts';
import { Fit } from '../src/team/fit.ts';
import { JUDGED_AFTER, Scoreboard, type Call } from '../src/team/scoreboard.ts';
import { measure, readBook, togetherness, type OpenTrade, type Sheet, type SheetInput } from '../src/team/sheet.ts';
import { Team, type LookInput, type Question } from '../src/team/team.ts';
import { ANALYSTS, type Analyst, type Member } from '../src/team/types.ts';

const NOW = Date.UTC(2026, 11, 20, 12, 30);
const START = NOW - 30 * 60_000;
let folder = '';
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'mats-team-'));
});

/** Hours that end at the running hour. `closes` gives the price after each hour, `swing` the size of an hour around it. */
function bars(closes: readonly number[], swing: (i: number) => number = () => 0.002): Bar[] {
  return closes.map((c, i) => {
    const o = closes[i - 1] ?? c;
    return { t: START - (closes.length - 1 - i) * HOUR, o, c, h: Math.max(o, c) * (1 + swing(i)), l: Math.min(o, c) * (1 - swing(i)), v: 100, n: 50 };
  });
}
/** 60 quiet days: the price swings a little around 100 and comes back every day. */
const quiet = Array.from({ length: 60 * 24 }, (_, i) => 100 + 0.8 * Math.sin((2 * Math.PI * i) / 24) + 0.3 * Math.sin(i * 1.7));
const then = (...moves: number[]) => {
  const closes = [...quiet];
  for (const move of moves) closes.push(closes.at(-1)! * (1 + move));
  return closes;
};
const listing = (symbol: string, over: Partial<Sheet['listing']> = {}): Sheet['listing'] => ({
  symbol, name: symbol.split(':').pop()!, category: 'crypto', keywords: [], price: 100, priceChangePercent: 0, funding: 0.00001, premium: 0.0002, openInterest: 1000, spreadPct: 0.0001, feeRate: 0.0001, volume24h: 1e6, ...over,
});
const everything: Around = { now: NOW, open: [], nothingNew: null, ownTrades: [], withoutStop: [], ownerForbids: () => null };
function sheet(symbol: string, over: Partial<SheetInput> = {}, around: Partial<Around> = {}): Sheet {
  const hours = over.hours ?? bars(quiet);
  const measured = measure({
    listing: listing(symbol, { price: hours.at(-1)!.c }), hours, days: bars(quiet.slice(0, 400)), minutes: [], payments: [], changes: [], book: null, open: null, past: [], news: [], ...over,
  });
  return { ...measured, barriers: barriersFor(measured, { ...everything, ...around }) };
}
const openTrade = (symbol: string, over: Partial<OpenTrade> = {}): OpenTrade => ({
  symbol, side: 'buy', entry: 99, openedAt: NOW - 5 * HOUR, gain: 1.5, stop: 97, target: 106, thesis: 'the floor at 99 held three times', ...over,
});

describe('the condition of a market', () => {
  it('is measured in its own usual hours', () => {
    expect(conditionAt(bars(quiet))).toBe('sideways');
    expect(conditionAt(bars(then(...Array<number>(12).fill(0.004))))).toBe('rising');
    expect(conditionAt(bars(then(...Array<number>(12).fill(-0.004))))).toBe('falling');
    const wild = then(0.01, -0.01, 0.01);
    expect(conditionAt(bars(wild, (i) => (i >= quiet.length ? 0.03 : 0.002)))).toBe('stormy');
  });

  it('is not guessed when there is too little history', () => {
    expect(conditionAt(bars(quiet.slice(0, 40)))).toBeNull();
    expect(expectedMove(bars(quiet.slice(0, 40)), 4)).toBeNull();
  });

  it('counts how long it has lasted', () => {
    const hours = bars(then(...Array<number>(12).fill(0.004)));
    const lasted = hoursOfCondition(hours);
    expect(conditionAt(hours, hours.length - lasted)).toBe('rising');
    expect(conditionAt(hours, hours.length - 1 - lasted)).not.toBe('rising');
  });

  it('expects larger moves after lively hours', () => {
    const calm = expectedMove(bars(quiet), 4)!;
    const lively = expectedMove(bars(quiet, (i) => (i >= quiet.length - 6 ? 0.012 : 0.002)), 4)!;
    expect(lively).toBeGreaterThan(1.5 * calm);
  });

  it('counts what followed without counting an hour twice, and says when it is only chance', () => {
    const hours = bars(quiet);
    const odds = oddsAfter(hours, null, 4)!;
    expect(odds.cases).toBeLessThanOrEqual(hours.length / 4);
    expect(odds.clear).toBe(false);
    const always = oddsAfter(bars(Array.from({ length: 1000 }, (_, i) => 100 * 1.001 ** i)), null, 4)!;
    expect(always).toMatchObject({ up: 1, clear: true });
    expect(oddsAfter(hours, 'falling', 4)).toBeNull();
  });

  it('finds the turning points and the prices where the market turned more than once', () => {
    const hours = bars([...Array(4).keys()].flatMap(() => [100, 101, 102, 103, 104, 103, 102, 101]));
    const found = turns(hours, 0.02);
    expect(found.map((t) => t.high)).toEqual([true, false, true, false, true, false, true, false]);
    const levels = turningLevels(hours, 102, 0.004);
    expect(levels.above[0]!.turns).toBeGreaterThan(2);
    expect(levels.below[0]!.price).toBeLessThan(101);
  });
});

describe('what Hyperliquid tells', () => {
  it('is loaded once, then only what is new, and a failure keeps what is known', async () => {
    const asked: Array<Record<string, unknown>> = [];
    let broken = false;
    const history = new MarketHistory((body) => {
      const b = body as { type: string; req?: { interval: string; startTime: number }; startTime?: number };
      asked.push(b as never);
      if (broken) return Promise.reject(new Error('down'));
      if (b.type === 'fundingHistory') return Promise.resolve([{ time: NOW - HOUR, fundingRate: '0.00001', premium: '0.0001' }]);
      const all = bars(quiet).filter((x) => x.t >= b.req!.startTime);
      return Promise.resolve(all.map((x) => ({ ...x, o: String(x.o), c: String(x.c), h: String(x.h), l: String(x.l), v: '5' })));
    });
    await history.refresh('BTC', NOW);
    expect(history.hours('BTC')).toHaveLength(quiet.length);
    asked.length = 0;
    await history.refresh('BTC', NOW + 5 * 60_000);
    // The days are still fresh; the hours are asked from the running one on.
    expect(asked.map((a) => a['type'])).toEqual(['candleSnapshot', 'fundingHistory']);
    expect((asked[0]!['req'] as { startTime: number }).startTime).toBe(START);
    expect(history.hours('BTC')).toHaveLength(quiet.length);
    broken = true;
    await history.refresh('BTC', NOW + 10 * 60_000);
    expect(history.hours('BTC')).toHaveLength(quiet.length);
    expect(history.payments('BTC')).toHaveLength(1);
  });

  it('gives the price at a past moment, and nothing outside its hours', async () => {
    const history = new MarketHistory((b) => Promise.resolve((b as { type: string }).type === 'candleSnapshot' ? [{ t: START, o: '100', h: '103', l: '99', c: '102', v: '1', n: 1 }] : []));
    await history.refresh('BTC', NOW);
    expect(history.priceAt('BTC', START + HOUR / 2)).toBeCloseTo(101);
    expect(history.priceAt('BTC', START + 2 * HOUR)).toBeNull();
    expect(history.priceAt('BTC', START - 1)).toBeNull();
  });

  it('writes down how much is open and tells what a change means', () => {
    const file = join(folder, 'flow.json');
    const flow = new FlowRecord(file);
    for (let m = 60; m >= 0; m -= 5) flow.note('BTC', 1000 + (60 - m), 100 + (60 - m) / 60, NOW - m * 60_000);
    flow.save();
    const again = new FlowRecord(file);
    const change = again.since('BTC', 1, 1060, 101, NOW)!;
    expect(change.open).toBeCloseTo(0.06);
    expect(meaningOf(change)).toBe('new buyers push the price up');
    expect(again.since('BTC', 24, 1060, 101, NOW)).toBeNull();
    expect(meaningOf({ hours: 1, open: -0.05, price: 0.01 })).toBe('sellers give up and buy back');
  });

  it('counts only the waiting orders near the price', () => {
    const book = { levels: [[{ px: '99.9', sz: '10' }, { px: '95', sz: '1000' }], [{ px: '100.1', sz: '5' }, { px: '106', sz: '1000' }]] };
    const found = readBook(book, 100, 0.01)!;
    expect(found.within).toBeCloseTo(0.005);
    expect([found.buyers, found.sellers].map(Math.round)).toEqual([999, 501]);
    expect(readBook({ levels: [[], []] }, 100, 0.01)).toBeNull();
  });

  it('sees when two markets are the same bet', () => {
    const a = bars(quiet);
    expect(togetherness(a, a)).toBeCloseTo(1);
    expect(togetherness(a, bars(quiet.map((_, i) => 100 + Math.sin(i * 2.9))))!).toBeLessThan(0.5);
  });
});

describe('reading answers', () => {
  it('finds the JSON in fences, among words, with a comma too many or cut off', () => {
    expect(readJsonAnswer('Sure!\n```json\n{"markets":[{"a":1},]}\n```', 'markets')).toEqual({ markets: [{ a: 1 }] });
    expect(readJsonAnswer('{"note":"x"} then {"markets":[]}', 'markets')).toEqual({ markets: [] });
    expect(readJsonAnswer('{"markets":[{"market":"BTC","why":"a, {b}"},{"market":"ET', 'markets')).toEqual({ markets: [{ market: 'BTC', why: 'a, {b}' }] });
    expect(readJsonAnswer('I cannot help with that.', 'markets')).toBeNull();
  });

  it('drops markets nobody asked for, unknown words and directions without a reason', () => {
    const answer = JSON.stringify({
      markets: [
        { market: 'gold', view: 'UP', strength: 70, why: 'held 3,600' },
        { market: 'DOGE', view: 'up', strength: 1, why: 'moon' },
        { market: 'BTC', view: 'up', strength: 0.8, why: '' },
        { market: 'ETH', view: 'maybe', strength: 0.8, why: 'x' },
      ],
    });
    expect(readOpinions(answer, ['BTC', 'xyz:GOLD', 'ETH'])).toEqual([
      { symbol: 'xyz:GOLD', view: 'up', strength: 0.7, why: 'held 3,600', wrongIf: '' },
      { symbol: 'BTC', view: 'none', strength: 0, why: '', wrongIf: '' },
    ]);
  });

  it('knows keep and close only where a trade is running', () => {
    const answer = JSON.stringify({ markets: [{ market: 'BTC', action: 'close', strength: 0.6, why: 'x' }, { market: 'ETH', action: 'close', strength: 0.6, why: 'x' }] });
    expect(readWishes(answer, ['BTC', 'ETH'], new Set(['BTC']))!.map((w) => w.symbol)).toEqual(['BTC']);
    expect(readChecks('{"markets":[{"market":"BTC","refuse":"no"}]}', ['BTC'])).toEqual([]);
  });
});

const voice = (member: Analyst, view: 'up' | 'down' | 'none' | null, strength = 0.6, weight = 1): Voice => ({
  member, weight, opinion: view === null ? undefined : { symbol: 'BTC', view, strength, why: 'x', wrongIf: '' },
});

describe('what binds the leader', () => {
  const [a, b, c, d] = ANALYSTS;
  const all = (...views: Array<'up' | 'down' | 'none' | null>) => [a, b, c, d].map((m, i) => voice(m!, views[i]!));

  it('adds the voices by weight; no answer is no voice, "none" is one', () => {
    expect(teamView(all('up', 'none', 'none', 'none'))).toBeCloseTo(0.15);
    expect(teamView(all('up', null, null, null))).toBeCloseTo(0.6);
    expect(teamView([voice(a!, 'up', 0.6, 0.25), voice(b!, 'down', 0.6, 2.5)])).toBeLessThan(-0.4);
    expect(teamView([])).toBe(0);
  });

  it('allows a trade only with the team, enough data, a move worth the cost and no clear odds against it', () => {
    const good = sheet('BTC');
    expect(forbidden(good, 'buy', all('up', 'up', 'none', 'none'))).toBeNull();
    expect(forbidden(good, 'sell', all('up', 'up', 'none', 'none'))).toMatchObject({ rule: 'team' });
    expect(forbidden(good, 'buy', all('up', 'down', 'none', 'none'))).toMatchObject({ rule: 'team' });
    expect(forbidden(good, 'buy', all('up', null, null, null))).toMatchObject({ rule: 'data' });
    expect(forbidden(sheet('NEW', { hours: bars(quiet.slice(0, 30)) }), 'buy', all('up', 'up', 'up', 'up'))).toMatchObject({ rule: 'data' });
    expect(forbidden(sheet('DEAR', { listing: listing('DEAR', { feeRate: 0.002 }) }), 'buy', all('up', 'up', 'up', 'up'))).toMatchObject({ rule: 'cost' });
    const against = { ...good, oddsHere: { cases: 90, up: 0.2, mean: -0.01, typical: 0.01, clear: true } };
    against.barriers = barriersFor(against, everything);
    expect(forbidden(against, 'buy', all('up', 'up', 'up', 'up'))).toMatchObject({ rule: 'odds' });
    expect(forbidden(against, 'sell', all('down', 'down', 'none', 'none'))).toBeNull();
  });
});

describe('the scoreboard', () => {
  const call = (over: Partial<Call>): Call => ({ at: NOW, symbol: 'BTC', member: 'news_reporter', view: 'up', condition: 'rising', price: 100, expected: 0.01, cost: 0.001, ...over });
  /** `n` views, four hours apart; the price then goes by `move` in the direction of the view. */
  function history(board: Scoreboard, member: Member, n: number, move: (i: number) => number, over: Partial<Call> = {}) {
    for (let i = n; i >= 1; i--) board.note([call({ member, at: NOW - i * JUDGED_AFTER, ...over })], NOW);
    board.judge((_, at) => 100 * (1 + move(Math.round((NOW - at) / JUDGED_AFTER))), NOW);
  }

  it('counts one view per member, market and four hours, and none for "none"', () => {
    const board = new Scoreboard(join(folder, 's.json'));
    board.note([call({}), call({ at: NOW + 60_000 }), call({ symbol: 'ETH' }), call({ symbol: 'SOL', view: 'none' })], NOW);
    board.judge(() => 101, NOW + JUDGED_AFTER + HOUR);
    expect(board.recordOf('news_reporter', NOW + JUDGED_AFTER + HOUR)).toMatchObject({ judged: 2, right: 2 });
  });

  it('waits until the price is known, and keeps its record over a restart', () => {
    const file = join(folder, 's.json');
    const board = new Scoreboard(file);
    board.note([call({ view: 'down' })], NOW);
    expect(board.due(NOW + HOUR)).toEqual([]);
    const later = NOW + JUDGED_AFTER;
    expect(board.due(later)).toEqual(['BTC']);
    board.judge(() => null, later);
    expect(board.recordOf('news_reporter', later).judged).toBe(0);
    const again = new Scoreboard(file);
    again.judge(() => 99, later);
    expect(again.recordOf('news_reporter', later)).toMatchObject({ judged: 1, right: 1 });
    writeFileSync(file, 'broken');
    expect(new Scoreboard(file).recordOf('news_reporter', later).judged).toBe(0);
    again.note([], later);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toHaveLength(1);
  });

  it('gives a good member a louder voice, and a clearly bad one a rest', () => {
    const board = new Scoreboard(join(folder, 's.json'));
    history(board, 'news_reporter', 60, (i) => (i % 4 === 0 ? -0.01 : 0.01));
    history(board, 'onchain_whisperer', 60, (i) => (i % 4 === 0 ? 0.01 : -0.01));
    expect(board.weightOf('news_reporter', 'rising', NOW)).toBeGreaterThan(1.8);
    expect(board.weightOf('onchain_whisperer', 'rising', NOW)).toBeLessThan(0.6);
    expect(board.isResting('onchain_whisperer', NOW)).toBe(true);
    expect(board.isResting('news_reporter', NOW)).toBe(false);
    expect(board.weightOf('rbc_sentiment_analyst', 'rising', NOW)).toBe(1);
  });

  it('is not impressed by a few lucky views, nor for ever by old ones', () => {
    const board = new Scoreboard(join(folder, 's.json'));
    history(board, 'news_reporter', 4, () => 0.01);
    expect(board.weightOf('news_reporter', 'rising', NOW)).toBeLessThan(1.6);
    const skill = board.recordOf('news_reporter', NOW).skill;
    expect(board.recordOf('news_reporter', NOW + 28 * 24 * HOUR).skill).toBeLessThan(skill / 2.5);
  });

  it('knows in which condition a member is good', () => {
    const board = new Scoreboard(join(folder, 's.json'));
    history(board, 'news_reporter', 40, () => 0.008);
    history(board, 'news_reporter', 40, () => -0.008, { condition: 'stormy', symbol: 'ETH' });
    expect(board.weightOf('news_reporter', 'rising', NOW)).toBeGreaterThan(1.3 * board.weightOf('news_reporter', 'stormy', NOW));
  });

  it('takes the veto from a Doubter who refuses trades that would have earned money', () => {
    const board = new Scoreboard(join(folder, 's.json'));
    expect(board.doubter(NOW).binding).toBe(true);
    history(board, 'skeptics', 50, (i) => (i % 5 === 0 ? -0.01 : 0.012), { refused: true });
    expect(board.doubter(NOW).binding).toBe(false);
  });
});

describe('one look', () => {
  type Say = Partial<Record<Member, (q: Question) => unknown>>;
  const view = (v: string, strength = 0.6) => ({ markets: [{ market: 'BTC', view: v, strength, why: `${v} because of 100.4`, wrongIf: '99' }] });
  const act = (action: string) => ({ markets: [{ market: 'BTC', action, strength: 0.65, why: 'the floor at 99.2 held', wrongIf: 'below 99' }] });
  const agree: Say = {
    fractal_momentum_sentinel: () => view('up'), onchain_whisperer: () => view('up'), rbc_sentiment_analyst: () => view('none'), news_reporter: () => view('none'),
    independent_risk_auditor: () => act('keep'), meta_agent: () => act('buy'), skeptics: () => ({ markets: [{ market: 'BTC', refuse: false, why: 'nothing speaks against it' }] }),
  };
  const input = (over: Partial<LookInput> = {}): LookInput => ({
    sheets: [sheet('BTC')], breadth: 'crypto: 30 of 40 higher', mood: '34 (fear)', worldNews: '', equity: 1000, past: [], rules: '- never trade against the long trend', language: 'English', priceAt: () => 100, stillWanted: () => true, ...over,
  });
  function team(say: Say = {}) {
    const asked: Question[] = [];
    const board = new Scoreboard(join(folder, `${Math.random()}.json`));
    const fit = new Fit(join(folder, `${Math.random()}.json`), () => 'm', () => '1');
    const made = new Team((q) => {
      asked.push(q);
      const answer = ({ ...agree, ...say }[q.member] as (q: Question) => unknown)(q);
      if (answer instanceof Error) return Promise.reject(answer);
      return Promise.resolve({ text: typeof answer === 'string' ? answer : JSON.stringify(answer), model: 'm', latencyMs: 5 });
    }, board, fit);
    return { made, asked, board, fit, to: (member: Member) => asked.find((q) => q.member === member)?.user };
  }

  it('asks six questions for a new trade, and lets it through when everybody agrees', async () => {
    const { made, asked } = team();
    const result = await made.look(input());
    expect(asked.map((q) => q.member)).toEqual([...ANALYSTS, 'meta_agent', 'skeptics']);
    expect(result.questions).toBe(6);
    expect(result.decisions).toEqual([{ symbol: 'BTC', action: 'buy', strength: 0.65, why: 'the floor at 99.2 held', wrongIf: 'below 99', team: 0.3, stopped: null }]);
  });

  it('gives every member data the others do not have, and the leader every word of them', async () => {
    const { made, to } = team();
    await made.look(input({ sheets: [sheet('BTC', { payments: Array.from({ length: 48 }, (_, i) => ({ at: NOW - i * HOUR, rate: 0.00001, premium: 0.0001 })) })] }));
    const only: Array<[Analyst, RegExp]> = [
      ['fractal_momentum_sentinel', /turning points/], ['onchain_whisperer', /hourly payment/], ['rbc_sentiment_analyst', /not clearly different from chance/], ['news_reporter', /headlines/],
    ];
    for (const [member, own] of only) {
      expect(to(member)).toMatch(own);
      for (const [other] of only) if (other !== member) expect(to(other)).not.toMatch(own);
    }
    expect(to('meta_agent')).toContain('Price trend (weight 1.00): up 0.60 up because of 100.4 Wrong if: 99');
    expect(to('meta_agent')).toContain('the team: 0.30');
    for (const own of [/turning points/, /hourly payment/, /different from chance/, /headlines/]) expect(to('skeptics')).toMatch(own);
    expect(to('meta_agent')).toContain('never trade against the long trend');
    expect(to('skeptics')).toContain('never trade against the long trend');
  });

  it('does not ask the sceptic when nothing is to happen, nor the risk member without a trade', async () => {
    const { made, asked } = team({ meta_agent: () => act('wait') });
    const result = await made.look(input());
    expect(asked).toHaveLength(5);
    expect(result.decisions[0]).toMatchObject({ action: 'hold', stopped: null });
  });

  it('stops a trade the team does not carry before anybody examines it', async () => {
    const { made, asked } = team({ meta_agent: () => act('sell') });
    const result = await made.look(input());
    expect(result.decisions[0]).toMatchObject({ action: 'sell', stopped: { by: 'team' } });
    expect(asked.some((q) => q.member === 'skeptics')).toBe(false);
  });

  it('lets the sceptic stop a trade; without his answer nothing is opened', async () => {
    const no = await team({ skeptics: () => ({ markets: [{ market: 'BTC', refuse: true, why: 'it already rose 3%' }] }) }).made.look(input());
    expect(no.decisions[0]!.stopped).toEqual({ by: 'doubter', why: 'it already rose 3%' });
    const silent = await team({ skeptics: () => new Error('timed out') }).made.look(input());
    expect(silent.decisions[0]!.stopped!.by).toBe('doubter');
    expect(silent.said.find((s) => s.member === 'skeptics')).toMatchObject({ failure: 'timeout', lines: [] });
  });

  it('examines open trades with the risk member, whose words reach the leader', async () => {
    const { made, to } = team({ meta_agent: () => act('close'), independent_risk_auditor: () => ({ markets: [{ market: 'BTC', action: 'close', strength: 0.7, why: 'the floor at 99 is broken' }] }) });
    const result = await made.look(input({ sheets: [sheet('BTC', { open: openTrade('BTC') })] }));
    expect(to('independent_risk_auditor')).toContain('the floor at 99 held three times');
    expect(to('meta_agent')).toContain('Risk check: close 0.70 the floor at 99 is broken');
    expect(to('skeptics')).toContain('close the open trade');
    expect(result).toMatchObject({ questions: 7, decisions: [{ action: 'close', stopped: null }] });
  });

  it('closes also when the sceptic does not answer, but not when he shows that only fear speaks', async () => {
    const open = input({ sheets: [sheet('BTC', { open: openTrade('BTC') })] });
    const silent = await team({ meta_agent: () => act('close'), skeptics: () => new Error('offline: fetch failed') }).made.look(open);
    expect(silent.decisions[0]).toMatchObject({ action: 'close', stopped: null });
    const fear = await team({ meta_agent: () => act('close'), skeptics: () => ({ markets: [{ market: 'BTC', refuse: true, why: 'only fear' }] }) }).made.look(open);
    expect(fear.decisions[0]!.stopped).toEqual({ by: 'doubter', why: 'only fear' });
  });

  it('opens nothing when most analysts are silent, and asks nobody else when all are', async () => {
    const off = () => new Error('not signed in');
    const one = await team({ onchain_whisperer: off, rbc_sentiment_analyst: off, news_reporter: off }).made.look(input());
    expect(one.decisions[0]!.stopped!.by).toBe('data');
    const { made, asked } = team({ fractal_momentum_sentinel: off, onchain_whisperer: off, rbc_sentiment_analyst: () => 'Sorry, no.', news_reporter: off });
    const none = await made.look(input());
    expect(none.decisions).toEqual([]);
    expect(asked).toHaveLength(4);
    expect(none.said.map((s) => s.failure).sort()).toEqual(['signed_out', 'signed_out', 'signed_out', 'unreadable']);
  });

  it('measures every view, decision and refusal afterwards, and the leader sees the records', async () => {
    const { made, board, to, asked } = team();
    await made.look(input());
    const later = Date.now() + JUDGED_AFTER;
    board.judge(() => 200, later);
    for (const member of ['fractal_momentum_sentinel', 'onchain_whisperer', 'meta_agent', 'skeptics'] as const) expect(board.recordOf(member, later)).toMatchObject({ judged: 1, right: 1 });
    expect(board.recordOf('news_reporter', later).judged).toBe(0);
    asked.length = 0;
    await made.look(input());
    expect(to('meta_agent')).toContain('Records of the members:\n- Price trend: no record yet');
  });

  it('puts a member with a bad record to rest and stops trading when the leader himself is clearly wrong', async () => {
    const { made, board, asked } = team();
    const now = Date.now();
    for (const member of ['news_reporter', 'meta_agent'] as const) {
      for (let i = 70; i >= 1; i--) board.note([{ at: now - i * JUDGED_AFTER, symbol: 'ETH', member, view: 'up', condition: 'rising', price: 100, expected: 0.01, cost: 0.001 }], now);
    }
    board.judge((_, at) => (Math.round((now - at) / JUDGED_AFTER) % 5 === 0 ? 101 : 99), now);
    await made.look(input());
    asked.length = 0;
    const second = await made.look(input());
    expect(asked.map((q) => q.member)).not.toContain('news_reporter');
    expect(second.decisions[0]).toMatchObject({ action: 'buy', stopped: { by: 'record' } });
  });

  it('tells the page who is thinking and what was said', async () => {
    const seen: string[] = [];
    await team().made.look(input(), (member, state) => seen.push(`${member}:${state === 'thinking' ? state : state.lines[0]!.word}`));
    expect(seen.slice(0, 4).every((s) => s.endsWith(':thinking'))).toBe(true);
    expect(seen.slice(-4)).toEqual(['meta_agent:thinking', 'meta_agent:buy', 'skeptics:thinking', 'skeptics:pass']);
  });
});
