// What happens between the program and the team: who is asked and when, the
// owner's rules, the Assistant, and the hours in which the agents learn.

import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Market } from '../src/data/markets.ts';
import type { Headline } from '../src/data/news.ts';
import { reviewTrade, storyOf, takeWords, type AskAssistant } from '../src/team/assistant.ts';
import { HOUR } from '../src/team/conditions.ts';
import { Desk, reasonToAsk, type Asked, type Sources, type Standing } from '../src/team/desk.ts';
import { Fit, type ModelFit } from '../src/team/fit.ts';
import { OwnerRules, forbiddenByOwner, readCheck, rulesText, type OwnerRule } from '../src/team/owner-rules.ts';
import { School, lessonFor } from '../src/team/school.ts';
import { Scoreboard, type Call } from '../src/team/scoreboard.ts';
import type { OpenTrade, Sheet } from '../src/team/sheet.ts';
import type { Question } from '../src/team/team.ts';
import { ANALYSTS, MEMBERS, type Member } from '../src/team/types.ts';
import type { TradeRecord } from '../src/trading/types.ts';

const NOW = Date.UTC(2026, 11, 23, 12, 30); // a Wednesday
let folder = '';
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'mats-desk-'));
});

describe('the desk', () => {
  /** 60 days up and down that end at 100, the upper edge, on three times the usual volume: the chart and the money have something to say. */
  const HOURS = 60 * 24;
  const closeAt = (i: number) => 98.4 + 1.6 * Math.cos((2 * Math.PI * (i - HOURS + 1)) / 24);
  const barsAt = (now: number, price: number) => {
    const last = Math.floor(now / HOUR) * HOUR;
    return Array.from({ length: HOURS }, (_, i) => {
      const [o, c] = i === HOURS - 1 ? [closeAt(i - 1), price] : [closeAt(i - 1), closeAt(i)];
      return { t: last - (HOURS - 1 - i) * HOUR, o, c, h: Math.max(o, c) * 1.004, l: Math.min(o, c) * 0.996, v: i >= HOURS - 5 ? 300 : 100, n: 50 };
    });
  };
  const market = (symbol: string, over: Partial<Market> = {}): Market => ({
    symbol, name: symbol, category: 'crypto', keywords: [], price: 100, priceChangePercent: 0, volume24h: 1e7, funding: 0.00001, premium: 0, openInterest: 1000, spreadPct: 0.0001, feeRate: 0.00045, ...over,
  });
  const standing = (over: Partial<Standing> = {}): Standing => ({
    chosen: ['BTC', 'ETH'], open: [], past: [], equity: 1000, nothingNew: null, ownTrades: [], withoutStop: [], ownerForbids: () => null, rules: '', language: 'English', stillWanted: () => true, ...over,
  });
  const trade = (symbol: string, openedAt: number): OpenTrade => ({ symbol, side: 'buy', entry: 100, openedAt, gain: 1, stop: 97, target: 106, thesis: 'the floor held' });

  /** A desk whose prices, news and AI are played. */
  function room() {
    const state = { now: NOW, price: { BTC: 100, ETH: 100 } as Record<string, number>, news: [] as Headline[], silent: false, view: 'none', wish: 'wait', doubter: 'passes' as 'passes' | 'refuses' | 'silent', running: [] as string[] };
    const asked: Question[] = [];
    const market4 = (symbol: string) => market(symbol, { price: state.price[symbol] ?? 100 });
    const all = () => ['BTC', 'ETH', 'SOL'].map(market4);
    const from: Sources = {
      ask: async (body) => {
        const { type, req, coin } = body as { type: string; req?: { coin: string; interval: string }; coin?: string };
        if (type === 'candleSnapshot') return req!.interval === '1h' ? barsAt(state.now, state.price[req!.coin] ?? 100) : [];
        if (type === 'l2Book') return { levels: [[{ px: String(99.9 * ((state.price[coin!] ?? 100) / 100)), sz: '10' }], [{ px: String(100.1 * ((state.price[coin!] ?? 100) / 100)), sz: '10' }]] };
        return [];
      },
      markets: { all: async () => all(), find: (s) => all().find((m) => m.symbol === s) },
      minutes: async () => [],
      news: async () => state.news,
      worldNews: async () => [],
      mood: async () => '',
    };
    const answer = async (question: Question) => {
      asked.push(question);
      if (state.silent || (question.member === 'skeptics' && state.doubter === 'silent')) throw new Error('timed out');
      const symbols = [...question.user.matchAll(/^#+ ([A-Z:]+)/gm)].map((m) => m[1]!);
      const names = [...new Set(symbols.filter((s) => ['BTC', 'ETH', 'SOL'].includes(s)))];
      const line = (m: string) =>
        question.member === 'skeptics'
          ? { market: m, refuse: state.doubter === 'refuses', why: 'the edge is near' }
          : question.member === 'meta_agent' || question.member === 'independent_risk_auditor'
            ? { market: m, action: state.running.includes(m) ? 'keep' : state.wish, strength: 0.3, why: 'nothing to do', wrongIf: 'x' }
            : { market: m, view: state.view, strength: 0.4, why: 'what the figures say', wrongIf: 'x' };
      return { text: JSON.stringify({ markets: names.map(line) }), model: 'played', latencyMs: 5 };
    };
    const open = () => new Desk(folder, from, answer, () => 'played', () => '1');
    return { state, asked, open };
  }
  const reasons = (look: Awaited<ReturnType<Desk['look']>>) => Object.fromEntries(look.asked.map((a) => [a.symbol, a.reason]));

  it('asks about every market the first time, then only where something has happened', async () => {
    const { state, asked, open } = room();
    const desk = open();
    expect(reasons(await desk.look(standing(), undefined, NOW))).toEqual({ BTC: 'first', ETH: 'first' });
    // Nothing clear in the odds and no headline: only two have something to say, and neither gives the Leader anything to decide.
    expect(asked.map((q) => q.member)).toEqual(['fractal_momentum_sentinel', 'onchain_whisperer']);

    asked.length = 0;
    state.now = NOW + 5 * 60_000;
    const quiet = await desk.look(standing(), undefined, state.now);
    expect(quiet.asked).toEqual([]);
    expect(asked).toEqual([]);

    // One of the two moves: only that one is asked about.
    state.now = NOW + 10 * 60_000;
    state.price['ETH'] = 101.5;
    expect(reasons(await desk.look(standing(), undefined, state.now))).toEqual({ ETH: 'moved' });
    expect(asked.length).toBeGreaterThan(0);
    for (const q of asked) expect(q.user).not.toContain('BTC');
  });

  it('asks again when a trade has ended, for fresh headlines, after an hour, and when the owner wants it', async () => {
    const { state, open } = room();
    const desk = open();
    await desk.look(standing(), undefined, NOW);
    const later = (minutes: number) => (state.now = NOW + minutes * 60_000);
    state.running = ['BTC', 'ETH'];
    const opened = NOW - 2 * HOUR;
    const both = [trade('BTC', opened), trade('ETH', opened)];
    // The team has only just opened them itself.
    expect(reasons(await desk.look(standing({ open: both }), undefined, later(5)))).toEqual({});
    expect(reasons(await desk.look(standing({ open: both, wanted: true }), undefined, later(10)))).toEqual({ BTC: 'wanted', ETH: 'wanted' });
    state.running = ['BTC'];
    expect(reasons(await desk.look(standing({ open: [trade('BTC', opened)] }), undefined, later(15)))).toEqual({ ETH: 'trade' });
    expect(reasons(await desk.look(standing({ open: [trade('BTC', opened)] }), undefined, later(20)))).toEqual({});
    state.news = [1, 2, 3].map((i) => ({ title: `headline ${i}`, publisher: 'x', at: NOW + (20 + i) * 60_000 }));
    expect(Object.values(reasons(await desk.look(standing({ open: [trade('BTC', opened)] }), undefined, later(25))))).toEqual(['news', 'news']);
    expect(Object.values(reasons(await desk.look(standing({ open: [trade('BTC', opened)] }), undefined, later(86))))).toEqual(['hour', 'hour']);
  });

  it('asks nobody about a trade in its first hour: its stop protects it', async () => {
    const { state, asked, open } = room();
    const desk = open();
    state.running = ['BTC'];
    const young = [trade('BTC', NOW - 30 * 60_000)];
    expect(reasons(await desk.look(standing({ chosen: ['BTC'], open: young, wanted: true }), undefined, NOW))).toEqual({});
    expect(asked).toEqual([]);
    state.now = NOW + 31 * 60_000;
    expect(reasons(await desk.look(standing({ chosen: ['BTC'], open: young }), undefined, state.now))).toEqual({ BTC: 'first' });
    expect(asked.map((q) => q.member)).toContain('independent_risk_auditor');
  });

  it('asks nobody about a market in which nothing may be opened and no trade is running', async () => {
    const { asked, open } = room();
    const desk = open();
    const limit = { rule: 'limit' as const, why: 'the loss limit of today is reached' };
    const barred = await desk.look(standing({ nothingNew: limit }), undefined, NOW);
    expect(barred.asked).toEqual([]);
    expect(asked).toEqual([]);
    expect(desk.view().markets.map((m) => m.barriers.buy?.rule)).toEqual(['limit', 'limit']);

    // The running trade is still looked after, and the owner's own market is left alone.
    const look = await desk.look(standing({ nothingNew: limit, open: [trade('ETH', NOW - 3 * HOUR)], ownTrades: ['BTC'] }), undefined, NOW + 60_000);
    expect(reasons(look)).toEqual({ ETH: 'first' });
    expect(asked.map((q) => q.member)).toContain('independent_risk_auditor');
  });

  it('costs no question where the exchange refuses stops, or where the owner trades by hand', async () => {
    const { asked, open } = room();
    const desk = open();
    const look = await desk.look(standing({ withoutStop: ['BTC'], ownTrades: ['ETH'] }), undefined, NOW);
    expect(look.asked).toEqual([]);
    expect(asked).toEqual([]);
    expect(desk.view().markets.map((m) => m.barriers.sell?.rule)).toEqual(['stop', 'own']);
  });

  it("the owner's rule forbids before anybody is asked", async () => {
    const { asked, open } = room();
    const desk = open();
    const onlyBitcoin: OwnerRule[] = [{ text: 'Only trade bitcoin', check: readCheck({ kind: 'only', markets: ['BTC'] }, 'UTC') }];
    const look = await desk.look(standing({ ownerForbids: (s, side) => forbiddenByOwner(onlyBitcoin, s, side, NOW)?.text ?? null }), undefined, NOW);
    expect(reasons(look)).toEqual({ BTC: 'first' });
    for (const q of asked) expect(q.user).not.toContain('ETH');
    expect(desk.view().markets.find((m) => m.symbol === 'ETH')!.barriers.buy).toMatchObject({ rule: 'owner', figures: { text: 'Only trade bitcoin' } });
  });

  it('asks nothing twice after a restart, and again when the answers did not come', async () => {
    const { state, asked, open } = room();
    state.silent = true;
    await open().look(standing(), undefined, NOW);
    state.silent = false;
    state.now = NOW + 60_000;
    expect(reasons(await open().look(standing(), undefined, state.now))).toEqual({ BTC: 'first', ETH: 'first' });
    asked.length = 0;
    state.now = NOW + 120_000;
    const again = open();
    expect((await again.look(standing(), undefined, state.now)).asked).toEqual([]);
    expect(asked).toEqual([]);
    expect(again.view().markets.find((m) => m.symbol === 'BTC')!.decision).toMatchObject({ action: 'hold', clear: 'no_reason', at: NOW + 60_000 });
    expect(again.view().members.map((m) => m.member)).toEqual([...ANALYSTS]);
    // A market that was given up and comes back is new.
    await again.look(standing({ chosen: ['BTC'] }), undefined, state.now + 60_000);
    expect(reasons(await again.look(standing(), undefined, state.now + 120_000))).toEqual({ ETH: 'first' });
  });

  it('takes a no of the Doubter for an hour, also after a restart and when the owner wants another look', async () => {
    const { state, asked, open } = room();
    Object.assign(state, { view: 'up', wish: 'buy', doubter: 'refuses' });
    const first = await open().look(standing({ chosen: ['BTC'] }), undefined, NOW);
    expect(first.decisions[0]).toMatchObject({ action: 'buy', stopped: { by: 'doubter', why: 'the edge is near' } });

    asked.length = 0;
    state.doubter = 'passes';
    state.now = NOW + 40 * 60_000;
    const desk = open();
    expect((await desk.look(standing({ chosen: ['BTC'], wanted: true }), undefined, state.now)).decisions.filter((d) => d.action === 'buy')).toEqual([]);
    expect(desk.view().markets[0]!.barriers.buy).toMatchObject({ rule: 'doubted', figures: { minutes: 20 } });
    expect(asked.map((q) => q.member)).not.toContain('meta_agent');

    state.now = NOW + HOUR;
    expect((await desk.look(standing({ chosen: ['BTC'] }), undefined, state.now)).decisions[0]).toMatchObject({ action: 'buy', stopped: null });
  });

  it('asks again at the next look when the Doubter has not answered: silence is no refusal', async () => {
    const { state, open } = room();
    Object.assign(state, { view: 'up', wish: 'buy', doubter: 'silent' });
    const desk = open();
    expect((await desk.look(standing({ chosen: ['BTC'] }), undefined, NOW)).decisions[0]).toMatchObject({ stopped: { by: 'silence' } });
    state.doubter = 'passes';
    state.now = NOW + 5 * 60_000;
    const next = await desk.look(standing({ chosen: ['BTC'] }), undefined, state.now);
    expect(reasons(next)).toEqual({ BTC: 'first' });
    expect(next.decisions[0]).toMatchObject({ action: 'buy', stopped: null });
  });

  it('holds the views of four hours ago against the price while it waits', async () => {
    const { state, open } = room();
    const desk = open();
    await desk.look(standing(), undefined, NOW);
    const call: Call = { at: NOW, symbol: 'BTC', member: 'news_reporter', view: 'up', condition: 'sideways', price: 100, expected: 0.01, cost: 0.001 };
    desk.scoreboard.note([call], NOW);
    state.now = NOW + 5 * HOUR;
    state.price['BTC'] = 103;
    await desk.prepare(['BTC', 'ETH'], [], state.now);
    expect(desk.scoreboard.recordOf('news_reporter', state.now).judged).toBe(1);
    expect(existsSync(join(folder, 'team-flow.json'))).toBe(true);
  });
});

describe('the reason to ask again', () => {
  const sheet = (over: Partial<Sheet> = {}) =>
    ({ symbol: 'BTC', price: 100, usualHour: 0.01, condition: 'sideways', open: null, news: [], barriers: { buy: null, sell: null }, ...over }) as Sheet;
  const last: Asked = { at: NOW, price: 100, condition: 'sideways', trade: null, free: 'buysell' };
  const later = NOW + 10 * 60_000;

  it('is a half usual hour, another condition, or a side that has become free; never the noise in between', () => {
    expect(reasonToAsk(sheet({ price: 100.49 }), last, later)).toBeNull();
    expect(reasonToAsk(sheet({ price: 99.5 }), last, later)).toBe('moved');
    expect(reasonToAsk(sheet({ condition: 'falling' }), last, later)).toBe('condition');
    expect(reasonToAsk(sheet(), { ...last, free: 'sell' }, later)).toBe('free');
    // A side that is lost leaves nothing new to decide.
    expect(reasonToAsk(sheet({ barriers: { buy: { rule: 'tide', why: '' }, sell: null } }), last, later)).toBeNull();
    const old = [1, 2, 3].map((i) => ({ title: `${i}`, at: NOW - i }) as Headline);
    expect(reasonToAsk(sheet({ news: old }), last, later)).toBeNull();
  });
});

describe("the owner's rules", () => {
  const rule = (raw: Record<string, unknown>, text = 'a rule'): OwnerRule => ({ text, check: readCheck({ markets: [], side: null, days: [], from: null, to: null, zone: null, ...raw }, 'Asia/Hong_Kong') });
  const at = (iso: string) => Date.parse(iso);
  const barred = (r: OwnerRule, symbol: string, side: 'buy' | 'sell', when = at('2026-12-23T12:00:00+08:00')) => forbiddenByOwner([r], symbol, side, when) !== null;

  it('only and never, by market and side', () => {
    const only = rule({ kind: 'only', markets: ['btc'] });
    expect([barred(only, 'BTC', 'buy'), barred(only, 'xyz:GOLD', 'buy')]).toEqual([false, true]);
    // "Bitcoin: only buy" says nothing about gold.
    const onlyBuy = rule({ kind: 'only', markets: ['BTC'], side: 'buy' });
    expect([barred(onlyBuy, 'BTC', 'buy'), barred(onlyBuy, 'BTC', 'sell'), barred(onlyBuy, 'xyz:GOLD', 'sell')]).toEqual([false, true, false]);
    const never = rule({ kind: 'never', markets: ['GOLD'], side: 'sell' });
    expect([barred(never, 'xyz:GOLD', 'sell'), barred(never, 'xyz:GOLD', 'buy'), barred(never, 'BTC', 'sell')]).toEqual([true, false, false]);
    expect(barred(rule({ kind: 'never' }), 'BTC', 'buy')).toBe(true);
  });

  it("days and hours on the owner's clock; the night belongs to the evening before", () => {
    const weekend = rule({ kind: 'never', days: ['sat', 'sun'] });
    expect(barred(weekend, 'BTC', 'buy', at('2026-12-26T00:05:00+08:00'))).toBe(true); // Saturday there, still Friday in London
    expect(barred(weekend, 'BTC', 'buy', at('2026-12-25T23:55:00+08:00'))).toBe(false);
    const day = rule({ kind: 'only', from: '09:00', to: '17:00' });
    expect([barred(day, 'BTC', 'buy', at('2026-12-23T08:59:00+08:00')), barred(day, 'BTC', 'buy', at('2026-12-23T09:00:00+08:00'))]).toEqual([true, false]);
    const fridayNight = rule({ kind: 'never', days: ['fri'], from: '22:00', to: '06:00' });
    expect(barred(fridayNight, 'BTC', 'buy', at('2026-12-26T03:00:00+08:00'))).toBe(true);
    expect(barred(fridayNight, 'BTC', 'buy', at('2026-12-25T03:00:00+08:00'))).toBe(false);
  });

  it('what is only half understood binds nobody by itself: the team has to judge it', () => {
    for (const raw of [null, 'never', { kind: 'maybe' }, { kind: 'only' }, { kind: 'never', from: '9am', to: '17:00' }, { kind: 'never', from: '09:00' }, { kind: 'never', days: ['someday'] }, { kind: 'never', side: 'long' }, { kind: 'never', zone: 'Mars/Base' }]) {
      expect(readCheck(raw, 'UTC'), JSON.stringify(raw)).toBeNull();
    }
    expect(barred({ text: 'be careful before big news', check: null }, 'BTC', 'buy')).toBe(false);
  });

  it('survive a restart, and the lines of an older version are still obeyed', () => {
    const file = join(folder, 'root.json');
    new OwnerRules(file).set([rule({ kind: 'only', markets: ['BTC'] }, '只交易比特幣')], '好的');
    const back = new OwnerRules(file);
    expect(back.lastWords()).toBe('好的');
    expect(forbiddenByOwner(back.get(), 'ETH', 'buy', NOW)?.text).toBe('只交易比特幣');
    writeFileSync(file, JSON.stringify({ prompt: 'My rules:\n- never buy at night\n- be careful\n', savedAt: 1 }));
    expect(rulesText(new OwnerRules(file).get())).toBe('- never buy at night\n- be careful');
    writeFileSync(file, 'broken');
    expect(new OwnerRules(file).get()).toEqual([]);
  });
});

describe('the Assistant', () => {
  const around = { language: 'English', zone: 'Asia/Hong_Kong', chosen: ['BTC', 'xyz:GOLD'] };

  it("makes rules of the owner's words and keeps the ones that still hold", async () => {
    const known: OwnerRule[] = [{ text: 'Never sell gold', check: readCheck({ kind: 'never', markets: ['GOLD'], side: 'sell' }, 'UTC') }];
    let user = '';
    const ask: AskAssistant = async (q) => {
      user = q.user;
      return '```json\n{"rules":[{"text":"Never sell gold","check":{"kind":"never","markets":["GOLD"],"side":"sell"}},{"text":"No trades at the weekend","check":{"kind":"never","days":["sat","sun"]}},{"text":"  "},"x"],"reply":"Done: nothing is opened on Saturday and Sunday."}\n```';
    };
    const { rules, reply } = await takeWords('唔好響週末開倉', known, around, ask);
    expect(user).toContain('Never sell gold');
    expect(user).toContain('唔好響週末開倉');
    expect(rules.map((r) => r.text)).toEqual(['Never sell gold', 'No trades at the weekend']);
    expect(rules[1]!.check).toMatchObject({ kind: 'never', days: ['sat', 'sun'], zone: 'Asia/Hong_Kong' });
    expect(reply).toContain('Saturday');
    await expect(takeWords('x', known, around, async () => 'I would be glad to help!')).rejects.toThrow('no readable JSON');
  });

  const closed: TradeRecord = {
    id: 't1', symbol: 'btc', side: 'sell', entryPrice: 100, exitPrice: 98, quantity: 2, leverage: 5, pnl: 3.8, openedAt: NOW - 3 * HOUR, closedAt: NOW,
    entryThesis: 'buyers were leaving', bestPrice: 97, worstPrice: 100.5, originalStopLossPrice: 101.5,
  } as TradeRecord;

  it('looks back on a trade with true figures and without amounts of money', async () => {
    const story = storyOf(closed);
    expect(story).toContain('sold and closed after 3.0 hours');
    expect(story).toContain('the price moved +2.00% in its direction; at best +3.00%, at worst -0.50%; the first stop stood at -1.50%');
    expect(story).toContain('result after all costs: +1.90% of its size');
    expect(story).toContain('buyers were leaving');
    expect(story).not.toMatch(/\$/);
    const text = await reviewTrade(closed, 'English', async () => `  The reason held.\n\nNext time ${'x'.repeat(600)}`);
    expect(text).toMatch(/^The reason held\. Next time x+…$/);
    expect(text.length).toBeLessThanOrEqual(501);
    await expect(reviewTrade(closed, 'English', async () => ' \n')).rejects.toThrow('empty');
  });
});

describe('the hours in which the agents learn', () => {
  const DAY = 24 * HOUR;
  const scoreboard = () => new Scoreboard(join(folder, `${Math.random()}.json`), () => 'm');
  const views = (board: Scoreboard, count: number, result: 'right' | 'wrong', from: number) => {
    const calls = Array.from({ length: count }, (_, i): Call => ({ at: from + i * 4 * HOUR, symbol: 'BTC', member: 'news_reporter', view: 'up', strength: 0.8, why: 'a headline', condition: 'rising', price: 100, expected: 0.01, cost: 0.001 }));
    const end = from + count * 4 * HOUR + HOUR;
    board.note(calls, end);
    board.judge(() => (result === 'right' ? 101 : 99), end);
    return end;
  };
  const fitted = (over: Partial<ModelFit> = {}): ModelFit => ({
    edition: '1', notes: [], version: 1, since: NOW, atOnce: 10, temperature: 0.3, patience: 1, exam: { at: NOW, score: 1, safe: true, cases: 10 }, triedAt: null, failed: 0,
    checks: 0, right: 0, calm: 0, faults: 0, versions: [{ number: 1, at: NOW, notes: [], score: 1, why: 'first' }], ...over,
  });
  const lesson = (over: Partial<ModelFit>, board = scoreboard(), now = NOW) => lessonFor('news_reporter', fitted(over), board, now);

  it('an exam for a new model, after a failed one with longer and longer rests, and when its answers become inexact', () => {
    expect(lesson({})).toBeNull();
    expect(lesson({ exam: null })).toBe('exam');
    const failed = { exam: { at: NOW, score: 0.7, safe: true, cases: 10 }, triedAt: NOW };
    expect(lesson({ ...failed, failed: 1 }, undefined, NOW + 1.9 * DAY)).toBeNull();
    expect(lesson({ ...failed, failed: 1 }, undefined, NOW + 2 * DAY)).toBe('exam');
    expect(lesson({ ...failed, failed: 9 }, undefined, NOW + 7.9 * DAY)).toBeNull();
    expect(lesson({ exam: { at: NOW, score: 1, safe: false, cases: 10 } })).toBe('exam');
    expect(lesson({ checks: 49, right: 30 })).toBeNull();
    expect(lesson({ checks: 60, right: 50 })).toBe('exam');
    expect(lesson({ checks: 60, right: 57 })).toBeNull();
  });

  it('new notes only when the market has clearly proved it wrong for a week, and back when they did not help', () => {
    const board = scoreboard();
    const end = views(board, 60, 'wrong', NOW - 60 * 4 * HOUR);
    expect(lesson({ since: NOW - 60 * 4 * HOUR }, board, end)).toBe('record');
    expect(lesson({ since: end - 6 * DAY }, board, end)).toBeNull();
    const versions: ModelFit['versions'] = [
      { number: 1, at: 0, notes: [], score: 1, why: 'first' },
      { number: 2, at: 0, notes: ['new'], score: 1, why: 'record' },
    ];
    expect(lesson({ since: NOW - 60 * 4 * HOUR, version: 2, versions, triedAt: end }, board, end)).toBe('back');
    const good = scoreboard();
    const goodEnd = views(good, 60, 'right', NOW - 60 * 4 * HOUR);
    expect(lesson({ since: NOW - 60 * 4 * HOUR }, good, goodEnd)).toBeNull();
  });

  it('one agent after the other, and not a single question while MATS is paused', async () => {
    const fit = new Fit(join(folder, 'fit.json'), () => 'm', () => '1');
    const asked: Member[] = [];
    const seen: Array<Member | null> = [];
    let running = 0;
    let paused = true;
    const school: School = new School(
      async (q) => {
        asked.push(q.member);
        expect(++running).toBe(1);
        await new Promise((r) => setTimeout(r, 1));
        running--;
        return { text: '{"markets":[]}', model: 'm', latencyMs: 1 };
      },
      fit,
      scoreboard(),
      async () => {
        if (paused) throw new Error('MATS is paused');
      },
      () => seen.push(school.now?.member ?? null),
    );
    await school.open();
    expect(asked).toEqual([]);
    expect(fit.of('fractal_momentum_sentinel')).toMatchObject({ exam: null, triedAt: null, failed: 0 });
    paused = false;
    const both = [school.open(), school.open()];
    expect(both[0]).toBe(both[1]);
    await both[0];
    // Leader and Doubter first: with real money nothing is opened before they have passed.
    expect([...new Set(asked)]).toEqual(['meta_agent', 'skeptics', ...ANALYSTS, 'independent_risk_auditor']);
    expect(seen.at(-1)).toBeNull();
    // Every one of them failed: they rest.
    expect(fit.of('skeptics')).toMatchObject({ failed: 1 });
    asked.length = 0;
    await school.open();
    expect(asked).toEqual([]);
  });

  it('goes back to the earlier notes by itself', async () => {
    const board = scoreboard();
    const fit = new Fit(join(folder, 'fit.json'), () => 'm', () => '1');
    for (const m of MEMBERS) fit.examined(m, { at: 1, score: 1, safe: true, cases: 10 });
    const from = Date.now() - 60 * 4 * HOUR;
    fit.adopt('news_reporter', ['the old rule'], 'exam', 1, from - 2);
    fit.adopt('news_reporter', ['the new rule'], 'record', 1, from - 1);
    views(board, 59, 'wrong', from);
    const school = new School(async () => Promise.reject(new Error('nobody should be asked')), fit, board, async () => undefined);
    await school.open();
    expect(fit.of('news_reporter')).toMatchObject({ notes: ['the old rule'], version: 4 });
    expect(fit.of('news_reporter').versions.at(-1)!.why).toBe('back');
  });
});
