// The team: what is measured, who gets which data, what binds the leader, and
// how the record of each member changes his weight.

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { readJsonAnswer } from '../src/llm/json-answer.ts';
import { readChecks, readOpinions, readWishes } from '../src/team/answers.ts';
import { HOUR, conditionAt, expectedMove, hoursOfCondition, longWay, oddsAfter, placeInDay, turningLevels, turns } from '../src/team/conditions.ts';
import { FlowRecord, costOfHolding, meaningOf, paymentNow, tradingNow } from '../src/team/flow.ts';
import { MarketHistory, type Bar } from '../src/team/history.ts';
import { quiet as nothingToSay } from '../src/team/quiet.ts';
import { barriersFor, carried, forbidden, teamView, undecided, young, type Around, type Refusal, type Voice } from '../src/team/rules.ts';
import { Fit } from '../src/team/fit.ts';
import { JUDGED_AFTER, Scoreboard, type Call } from '../src/team/scoreboard.ts';
import { measure, readBook, togetherness, type OpenTrade, type PastTrade, type Sheet, type SheetInput } from '../src/team/sheet.ts';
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
const everything: Around = { now: NOW, open: [], nothingNew: null, ownTrades: [], withoutStop: [], refusals: {}, ownerForbids: () => null };
function sheet(symbol: string, over: Partial<SheetInput> = {}, around: Partial<Around> = {}): Sheet {
  const hours = over.hours ?? bars(quiet);
  const measured = measure({
    listing: listing(symbol, { price: hours.at(-1)!.c }), hours, days: bars(quiet.slice(0, 400)), minutes: [], payments: [], changes: [], book: null, open: null, past: [], news: [], ...over,
  });
  return { ...measured, barriers: barriersFor(measured, { ...everything, ...around }) };
}
/** So many days that end at `to`, each a little higher or lower than the one before. */
const daysTo = (to: number, step: number, count = 120) => bars(Array.from({ length: count }, (_, i) => to * (1 - step * (count - 1 - i))));
/** Half a day up, and the long way points up too. */
const RISE = then(...Array<number>(12).fill(0.004));
const rising = (over: Partial<SheetInput> = {}) => sheet('BTC', { hours: bars(RISE), days: daysTo(RISE.at(-1)!, 0.002), ...over });
/** Every analyst has something to say here: new positions, a record of the desk itself, a fresh headline. */
const pastTrades = (symbol: string, gains: readonly number[]): PastTrade[] =>
  gains.map((gain, i) => ({ symbol, side: 'buy', openedAt: NOW - (i * 30 + 40) * HOUR, closedAt: NOW - (i * 30 + 30) * HOUR, gain, how: 'its stop', review: '' }));
const busy = (over: Partial<SheetInput> = {}) =>
  rising({ changes: [{ hours: 24, open: 0.08, price: 0.03 }], past: pastTrades('BTC', [2, -1, 2, -1, 1]), news: [{ title: 'A fund buys', publisher: 'Reuters', at: Date.now() - HOUR }], ...over });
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

describe('the long way', () => {
  it('is known when a month and a quarter agree', () => {
    expect(longWay(daysTo(100, 0.002), 100)).toMatchObject({ way: 1 });
    expect(longWay(daysTo(100, -0.002), 100)).toMatchObject({ way: -1 });
    // Lower than a quarter ago, but higher than a month ago.
    const turned = [...Array<number>(60).fill(120), ...Array<number>(60).fill(90), 100];
    expect(longWay(bars(turned), 100)).toMatchObject({ month: 100 / 90 - 1, quarter: 100 / 120 - 1, way: 0 });
  });

  it('is not guessed for a young market', () => {
    expect(longWay(daysTo(100, 0.002, 20), 100)).toEqual({ month: null, quarter: null, way: 0 });
    expect(longWay(daysTo(100, 0.002, 60), 100)).toMatchObject({ quarter: null, way: 0 });
  });

  it('knows the place of the price in its day', () => {
    const day = bars(then(...Array<number>(24).fill(0)));
    const [low, high] = [Math.min(...day.slice(-24).map((h) => h.l)), Math.max(...day.slice(-24).map((h) => h.h))];
    expect(placeInDay(day, low)).toBe(0);
    expect(placeInDay(day, high * 1.01)).toBe(1);
    expect(placeInDay(day, (low + high) / 2)).toBeCloseTo(0.5);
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

  it('reckons what holding a trade costs the side that pays, never more than a day has shown', () => {
    const hourly = (rate: number, count = 48) => Array.from({ length: count }, (_, i) => ({ at: NOW - (count - i) * HOUR, rate, premium: 0 }));
    expect(costOfHolding(hourly(0.0001), 0.0001)).toEqual({ buy: expect.closeTo(0.0008, 9), sell: 0 });
    expect(costOfHolding(hourly(-0.0001), -0.0001)).toEqual({ buy: 0, sell: expect.closeTo(0.0008, 9) });
    // One dear hour after a usual day is no promise, and neither is a cheap one.
    expect(costOfHolding(hourly(0.00001), 0.001).buy).toBeCloseTo(0.00008, 9);
    expect(costOfHolding(hourly(0.001), 0.00001).buy).toBeCloseTo(0.00008, 9);
    expect(costOfHolding(hourly(0.001), -0.001)).toEqual({ buy: 0, sell: 0 });
    expect(costOfHolding([], 0.001)).toEqual({ buy: 0, sell: 0 });
    expect(costOfHolding(hourly(0.001), null)).toEqual({ buy: 0, sell: 0 });
  });

  it('compares the payment and the trading with what is usual', () => {
    const week = Array.from({ length: 168 }, (_, i) => ({ at: NOW - i * HOUR, rate: 0.00001 * (1 + (i % 5) / 10), premium: 0 }));
    expect(paymentNow(week, 0.0001)).toMatchObject({ now: 0.0001, lower: 1, higher: 0 });
    expect(paymentNow(week, 0.000005)).toMatchObject({ lower: 0, higher: 1 });
    expect(paymentNow(week.slice(0, 20), 0.0001)).toBeNull();
    // The running hour has only begun: that it is thin so far says nothing.
    const hours = bars(quiet).map((h, i) => (i === quiet.length - 1 ? { ...h, v: 1, n: 1 } : i >= quiet.length - 5 ? { ...h, v: 300, n: 50 } : h));
    const found = tradingNow(hours)!;
    expect(found.lastHour).toBeCloseTo(300 / (100 + (200 * 4) / 336), 1);
    expect(found.order / found.usualOrder).toBeGreaterThan(2.5);
    expect(tradingNow(hours.slice(-100))).toBeNull();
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

  it('knows a market also when the whole heading was copied, and mixes none up', () => {
    const says = (market: string, asked: string[]) => readOpinions(JSON.stringify({ markets: [{ market, view: 'up', strength: 0.6, why: 'the low held' }] }), asked)?.map((o) => o.symbol) ?? null;
    expect(says('MINT (Mint, crypto)', ['MOSS', 'MINT'])).toEqual(['MINT']);
    expect(says('xyz:MU (Micron, stock) 754.52', ['xyz:MU', 'xyz:MUX'])).toEqual(['xyz:MU']);
    expect(says('MU (Micron, stock)', ['xyz:MU'])).toEqual(['xyz:MU']);
    expect(says('**BTC**', ['BTC'])).toEqual(['BTC']);
    expect(says('BTC-USD', ['BTC', 'ETH'])).toEqual(['BTC']);
    // Another market with the same beginning, a name without its code, nothing at all.
    expect(says('BTCDOM (Dominance, crypto)', ['BTC'])).toBeNull();
    expect(says('Bitcoin', ['BTC'])).toBeNull();
    expect(says('', ['BTC'])).toBeNull();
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

  const barrier = (sheet: Sheet, side: 'buy' | 'sell') => sheet.barriers[side]?.rule ?? null;

  it('takes out what cannot pay or goes against the market, before anybody is asked', () => {
    expect([barrier(sheet('BTC'), 'buy'), barrier(sheet('BTC'), 'sell')]).toEqual([null, null]);
    expect(barrier(sheet('NEW', { hours: bars(quiet.slice(0, 30)) }), 'buy')).toBe('data');
    expect(barrier(sheet('DEAR', { listing: listing('DEAR', { feeRate: 0.002 }) }), 'buy')).toBe('cost');
    // Never against a rise or a fall.
    expect([barrier(rising(), 'buy'), barrier(rising(), 'sell')]).toEqual([null, 'against']);
    const fall = then(...Array<number>(12).fill(-0.004));
    expect([barrier(sheet('BTC', { hours: bars(fall) }), 'buy'), barrier(sheet('BTC', { hours: bars(fall) }), 'sell')]).toEqual(['against', null]);
    // Never against the long way: a rise within a fall of months leaves nothing to do.
    const swing = rising({ days: daysTo(RISE.at(-1)!, -0.002) });
    expect([barrier(swing, 'buy'), barrier(swing, 'sell')]).toEqual(['long', 'against']);
    expect(swing.barriers.buy).toMatchObject({ why: expect.stringMatching(/^the long way points against it: -\d/), figures: { month: expect.any(Number), quarter: expect.any(Number) } });
    expect([barrier(sheet('BTC', { days: daysTo(100, 0.002) }), 'buy'), barrier(sheet('BTC', { days: daysTo(100, 0.002) }), 'sell')]).toEqual([null, 'long']);
    // Clear odds against it.
    const odds = { ...sheet('BTC'), oddsHere: { cases: 90, up: 0.2, mean: -0.01, typical: 0.01, clear: true } };
    expect(barriersFor(odds, everything)).toMatchObject({ buy: { rule: 'odds' }, sell: null });
  });

  it('knows a market whose fees are too high at every hour of the day from one that is only quiet now', () => {
    // The price goes up and down once a day: here it stands before the turn, where little happens in four hours.
    const hours = bars(quiet.slice(0, -19));
    const barrierAt = (feeRate: number) => sheet('DEAR', { hours, listing: listing('DEAR', { feeRate, price: hours.at(-1)!.c }) }).barriers.buy;
    expect(barrierAt(0.0001)).toBeNull();
    expect(barrierAt(0.0008)).toMatchObject({ rule: 'cost', figures: { kind: 'now' } });
    const { figures } = barrierAt(0.004)!;
    expect(figures).toMatchObject({ kind: 'always' });
    expect(figures!['liveliest']).toBeGreaterThan(2 * Number(figures!['move']));
  });

  it('a refusal of the Doubter holds for an hour, or until the market changes', () => {
    const after = (minutes: number, over: Partial<Refusal> = {}, on: Partial<SheetInput> = {}) =>
      sheet('BTC', on, { refusals: { BTC: { side: 'buy', at: NOW - minutes * 60_000, condition: 'sideways', ...over } } }).barriers;
    expect(after(20)).toMatchObject({ buy: { rule: 'doubted', figures: { minutes: 40 } }, sell: null });
    expect(after(59.5)).toMatchObject({ buy: { rule: 'doubted', figures: { minutes: 1 } } });
    expect(after(60).buy).toBeNull();
    expect(after(20, { condition: 'falling' }).buy).toBeNull();
    expect(sheet('ETH', {}, { refusals: { BTC: { side: 'buy', at: NOW, condition: 'sideways' } } }).barriers.buy).toBeNull();
  });

  it('counts the payments a side would make as part of the cost', () => {
    const payments = Array.from({ length: 48 }, (_, i) => ({ at: NOW - (48 - i) * HOUR, rate: 0.0004, premium: 0 }));
    const dear = sheet('BTC', { payments, listing: listing('BTC', { funding: 0.0004 }) });
    expect([barrier(dear, 'buy'), barrier(dear, 'sell')]).toEqual(['cost', null]);
    expect(dear.barriers.buy!.figures!['cost']).toBeCloseTo(0.0035, 6);
  });

  it('wants two reasons, or one when the market and the long way carry the trade', () => {
    const flat = sheet('BTC');
    expect(carried(flat, 'buy')).toBe(false);
    expect(forbidden(flat, 'buy', all('up', 'up', 'none', 'none'))).toBeNull();
    expect(forbidden(flat, 'buy', all('up', 'none', 'none', 'none'))).toMatchObject({ rule: 'team', figures: { reasons: 1 } });
    expect(forbidden(flat, 'sell', all('up', 'up', 'none', 'none'))).toMatchObject({ rule: 'team', why: 'nobody in the team has a reason for it' });
    // Two for it, but the others outweigh them.
    expect(forbidden(flat, 'buy', all('up', 'up', 'down', 'none'))).toBeNull();
    expect(forbidden(flat, 'buy', all('up', 'up', 'down', 'down'))).toMatchObject({ rule: 'team', figures: { reasons: 2 } });

    const good = rising();
    expect(carried(good, 'buy')).toBe(true);
    expect(forbidden(good, 'buy', all('up', 'none', 'none', 'none'))).toBeNull();
    expect(forbidden(good, 'buy', all('none', 'none', 'none', 'none'))).toMatchObject({ rule: 'team' });
    expect(forbidden(good, 'buy', all('up', 'down', 'none', 'none'))).toMatchObject({ rule: 'team' });
    expect(forbidden(good, 'sell', all('down', 'down', 'none', 'none'))).toMatchObject({ rule: 'against' });
  });

  it('does not take a missing answer for a view', () => {
    const missing = (...views: Array<'up' | 'none' | null>): Voice[] => all(...views).map((v) => ({ ...v, unheard: !v.opinion }));
    expect(forbidden(rising(), 'buy', missing('up', null, null, 'none'))).toBeNull();
    expect(forbidden(rising(), 'buy', missing('up', null, null, null))).toMatchObject({ rule: 'data' });
    // What the program answered by itself is no answer of an AI.
    const quietly = missing('up', null, 'none', 'none').map((v) => (v.opinion?.view === 'none' ? { ...v, opinion: { ...v.opinion, quiet: 'usual' as const } } : v));
    expect(forbidden(rising(), 'buy', quietly)).toBeNull();
    expect(forbidden(rising(), 'buy', [{ ...voice(a!, null), unheard: true }, ...quietly.slice(2)])).toMatchObject({ rule: 'data' });
  });

  it('knows where the leader has something to decide', () => {
    expect(undecided(rising(), all('up', 'none', 'none', 'none'), undefined)).toBe(true);
    expect(undecided(rising(), all('none', 'none', 'none', 'none'), undefined)).toBe(false);
    const open = rising({ open: openTrade('BTC') });
    expect(undecided(open, all('up', 'none', 'none', 'none'), { action: 'keep' })).toBe(false);
    expect(undecided(open, all('up', 'none', 'none', 'none'), { action: 'close' })).toBe(true);
    expect(undecided(open, all('down', 'none', 'none', 'none'), { action: 'keep' })).toBe(true);
    // Nobody has said whether its reason still holds.
    expect(undecided(open, all('up', 'none', 'none', 'none'), undefined)).toBe(true);
  });

  it('leaves a trade alone in its first hour, unless its market has turned', () => {
    const since = (minutes: number, side: 'buy' | 'sell' = 'buy') => rising({ open: openTrade('BTC', { side, openedAt: NOW - minutes * 60_000 }) });
    expect(young(since(59), NOW)).toBe(true);
    expect(young(since(60), NOW)).toBe(false);
    expect(young(since(5, 'sell'), NOW)).toBe(false);
    expect(young(rising(), NOW)).toBe(false);
  });
});

describe('who has something to say', () => {
  const [chart, money, odds, news] = ANALYSTS;
  const around = { now: NOW, mood: '49 of 100 (neutral), a week ago 52' };
  const say = (analyst: Analyst, over: Partial<SheetInput> = {}, mood = around.mood) => nothingToSay(analyst, sheet('BTC', over), { ...around, mood });
  /** Two days up to an edge and back, so that the price stands at `place` of its day. */
  const at = (place: number) => bars([...quiet, ...Array.from({ length: 24 }, (_, i) => 100 + (i % 12) / 12), 100 + place]);

  it('Price trend: not in the middle of a sideways day', () => {
    expect(say(chart!, { hours: at(0.5) })).toBe('middle');
    expect(say(chart!, { hours: at(0.95) })).toBeNull();
    expect(say(chart!, { hours: at(-0.2) })).toBeNull();
    expect(say(chart!, { hours: bars(RISE) })).toBeNull();
    expect(say(chart!, { hours: at(0.5), open: openTrade('BTC') })).toBeNull();
  });

  it('Money flow: only where a figure is unusual', () => {
    const week = Array.from({ length: 168 }, (_, i) => ({ at: NOW - (168 - i) * HOUR, rate: 0.00001 * (1 + (i % 5) / 10), premium: 0 }));
    expect(say(money!, { payments: week })).toBe('usual');
    expect(say(money!, { payments: week, listing: listing('BTC', { funding: 0.0002 }) })).toBeNull();
    expect(say(money!, { payments: week, listing: listing('BTC', { funding: -0.0002 }) })).toBeNull();
    // Rare, but small change.
    expect(say(money!, { payments: week, listing: listing('BTC', { funding: -0.000004 }) })).toBe('usual');
    expect(say(money!, { changes: [{ hours: 24, open: 0.03, price: 0 }, { hours: 4, open: 0.01, price: 0 }] })).toBe('usual');
    expect(say(money!, { changes: [{ hours: 4, open: -0.03, price: 0 }] })).toBeNull();
    const loud = bars(quiet).map((h, i) => (i >= quiet.length - 5 ? { ...h, v: 300, n: 150 } : h));
    expect(say(money!, { hours: loud })).toBeNull();
    const large = bars(quiet).map((h, i) => (i >= quiet.length - 5 ? { ...h, n: 20 } : h));
    expect(say(money!, { hours: large })).toBeNull();
  });

  it('Odds and mood: only with clear odds, an extreme mood or a record of its own', () => {
    expect(say(odds!)).toBe('chance');
    expect(say(odds!, {}, '18 of 100 (extreme fear)')).toBeNull();
    expect(say(odds!, {}, '81 of 100 (extreme greed)')).toBeNull();
    // The mood of the holders of coins says nothing about oil.
    expect(say(odds!, { listing: listing('xyz:CL', { category: 'commodities' }) }, '18 of 100 (extreme fear)')).toBe('chance');
    expect(say(odds!, {}, '')).toBe('chance');
    expect(say(odds!, { past: pastTrades('BTC', [1, 1, 1, 1]) })).toBe('chance');
    expect(say(odds!, { past: pastTrades('BTC', [1, 1, 1, 1, 1]) })).toBeNull();
    const clear = { ...sheet('BTC'), oddsHere: { cases: 90, up: 0.7, mean: 0.01, typical: 0.01, clear: true } };
    expect(nothingToSay(odds!, clear, around)).toBeNull();
  });

  it('News: only with a headline of the last day', () => {
    const headline = (hours: number | null) => [{ title: 'x', publisher: 'y', at: hours === null ? null : NOW - hours * HOUR }];
    expect(say(news!)).toBe('no_news');
    expect(say(news!, { news: headline(30) })).toBe('no_news');
    expect(say(news!, { news: headline(null) })).toBe('no_news');
    expect(say(news!, { news: headline(3) })).toBeNull();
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

  it('is kept apart for every model: a new one begins without a record, the old one finds its own again', () => {
    let model = 'old';
    const board = new Scoreboard(join(folder, 's.json'), () => model);
    history(board, 'news_reporter', 40, () => -0.01);
    expect(board.isResting('news_reporter', NOW)).toBe(true);
    model = 'new';
    expect(board.recordOf('news_reporter', NOW).judged).toBe(0);
    expect(board.weightOf('news_reporter', 'rising', NOW)).toBe(1);
    // The same hours count for the new one as well.
    history(board, 'news_reporter', 10, () => 0.01);
    expect(board.recordOf('news_reporter', NOW)).toMatchObject({ judged: 10, right: 10 });
    model = 'old';
    expect(board.recordOf('news_reporter', NOW)).toMatchObject({ judged: 40, right: 0 });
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
    sheets: [busy()], breadth: 'crypto: 30 of 40 higher', mood: '34 (fear)', worldNews: '', equity: 1000, past: [], rules: '- never trade against the long trend', language: 'English', priceAt: () => 100, stillWanted: () => true, ...over,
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
    await made.look(input({ sheets: [busy({ payments: Array.from({ length: 48 }, (_, i) => ({ at: NOW - i * HOUR, rate: 0.00001, premium: 0.0001 })) })] }));
    const only: Array<[Analyst, RegExp]> = [
      ['fractal_momentum_sentinel', /turning points/], ['onchain_whisperer', /hourly payment/], ['rbc_sentiment_analyst', /not clearly different from chance/], ['news_reporter', /A fund buys/],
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

  it('stops a trade that is against the market or the team before anybody examines it', async () => {
    const { made, asked } = team({ meta_agent: () => act('sell') });
    expect((await made.look(input())).decisions[0]).toMatchObject({ action: 'sell', stopped: { by: 'against' } });
    // Sideways at the upper edge of its day.
    const flat = busy({ hours: bars([...quiet, 100.2, 100.4, 100.6, 100.8, 100.9, 101]), days: daysTo(101, 0) });
    expect((await made.look(input({ sheets: [flat] }))).decisions[0]).toMatchObject({ action: 'sell', stopped: { by: 'team' } });
    expect(asked.some((q) => q.member === 'skeptics')).toBe(false);
  });

  it('lets the sceptic stop a trade; without his answer nothing is opened', async () => {
    const no = await team({ skeptics: () => ({ markets: [{ market: 'BTC', refuse: true, why: 'it already rose 3%' }] }) }).made.look(input());
    expect(no.decisions[0]!.stopped).toEqual({ by: 'doubter', why: 'it already rose 3%' });
    const silent = await team({ skeptics: () => new Error('timed out') }).made.look(input());
    expect(silent.decisions[0]!.stopped!.by).toBe('silence');
    expect(silent.said.find((s) => s.member === 'skeptics')).toMatchObject({ failure: 'timeout', lines: [] });
  });

  it('examines open trades with the risk member, whose words reach the leader', async () => {
    const { made, to } = team({ meta_agent: () => act('close'), independent_risk_auditor: () => ({ markets: [{ market: 'BTC', action: 'close', strength: 0.7, why: 'the floor at 99 is broken' }] }) });
    const result = await made.look(input({ sheets: [busy({ open: openTrade('BTC') })] }));
    expect(to('independent_risk_auditor')).toContain('the floor at 99 held three times');
    expect(to('meta_agent')).toContain('Risk check: close 0.70 the floor at 99 is broken');
    expect(to('skeptics')).toContain('close the open trade');
    expect(result).toMatchObject({ questions: 7, decisions: [{ action: 'close', stopped: null }] });
  });

  it('closes also when the sceptic does not answer, but not when he shows that only fear speaks', async () => {
    const open = input({ sheets: [busy({ open: openTrade('BTC') })] });
    const silent = await team({ independent_risk_auditor: () => act('close'), meta_agent: () => act('close'), skeptics: () => new Error('offline: fetch failed') }).made.look(open);
    expect(silent.decisions[0]).toMatchObject({ action: 'close', stopped: null });
    const fear = await team({ independent_risk_auditor: () => act('close'), meta_agent: () => act('close'), skeptics: () => ({ markets: [{ market: 'BTC', refuse: true, why: 'only fear' }] }) }).made.look(open);
    expect(fear.decisions[0]!.stopped).toEqual({ by: 'doubter', why: 'only fear' });
  });

  it('opens nothing when most analysts are silent, asks nobody else, and leaves the market for the next look', async () => {
    const off = () => new Error('not signed in');
    const one = team({ onchain_whisperer: off, rbc_sentiment_analyst: off, news_reporter: off });
    expect((await one.made.look(input())).decisions).toEqual([]);
    expect(one.asked).toHaveLength(4);
    const { made, asked } = team({ fractal_momentum_sentinel: off, onchain_whisperer: off, rbc_sentiment_analyst: () => 'Sorry, no.', news_reporter: off });
    const none = await made.look(input());
    expect(none.decisions).toEqual([]);
    expect(asked).toHaveLength(4);
    expect(none.said.map((s) => s.failure).sort()).toEqual(['signed_out', 'signed_out', 'signed_out', 'unreadable']);
  });

  it('asks an analyst only about markets in which its own figures say something, and answers the rest itself', async () => {
    const { made, asked, to, board } = team();
    const flat = sheet('ETH', { hours: bars([...quiet, ...Array.from({ length: 24 }, (_, i) => 100 + (i % 12) / 12), 100.5]) });
    const { said, decisions } = await made.look(input({ sheets: [busy(), flat], mood: '49 of 100 (neutral)' }));
    for (const q of asked) expect(q.user).not.toContain('### ETH');
    expect(to('news_reporter')).toContain('A fund buys');
    const words = Object.fromEntries(said.map((s) => [s.member, s.lines.find((l) => l.symbol === 'ETH')]));
    expect(words).toMatchObject({
      fractal_momentum_sentinel: { word: 'none', quiet: 'middle' }, onchain_whisperer: { quiet: 'usual' }, rbc_sentiment_analyst: { quiet: 'chance' }, news_reporter: { quiet: 'no_news' },
    });
    expect(decisions.map((d) => [d.symbol, d.action, d.clear])).toEqual([['BTC', 'buy', undefined], ['ETH', 'hold', 'no_reason']]);
    // The leader reads why somebody has nothing to say, and no one is judged by an answer they never gave.
    const half = team();
    await half.made.look(input({ sheets: [busy({ changes: [] })], mood: '49 of 100 (neutral)' }));
    expect(half.to('meta_agent')).toContain('Money flow (weight 1.00): none every figure is usual');
    board.judge(() => 200, Date.now() + JUDGED_AFTER);
    expect(board.recordOf('onchain_whisperer', Date.now() + JUDGED_AFTER).judged).toBe(1);
  });

  it('asks nobody at all when no figure says anything', async () => {
    const { made, asked } = team();
    const seen: string[] = [];
    const flat = sheet('ETH', { hours: bars([...quiet, ...Array.from({ length: 24 }, (_, i) => 100 + (i % 12) / 12), 100.5]) });
    const result = await made.look(input({ sheets: [flat], mood: '' }), (member, state) => seen.push(state === 'thinking' ? 'thinking' : member));
    expect(asked).toEqual([]);
    expect(result).toMatchObject({ questions: 0, decisions: [{ symbol: 'ETH', action: 'hold', clear: 'no_reason' }] });
    expect(seen).not.toContain('thinking');
  });

  it('does not trouble the leader where the reason of an open trade stands and nobody speaks against it', async () => {
    const { made, asked } = team();
    const result = await made.look(input({ sheets: [busy({ open: openTrade('BTC') })] }));
    expect(asked.map((q) => q.member)).toEqual([...ANALYSTS, 'independent_risk_auditor']);
    expect(result.decisions).toMatchObject([{ action: 'hold', clear: 'stands', why: 'the floor at 99.2 held' }]);
    const doubted = team({ fractal_momentum_sentinel: () => view('down', 0.8), onchain_whisperer: () => view('down') });
    await doubted.made.look(input({ sheets: [busy({ open: openTrade('BTC') })] }));
    expect(doubted.asked.map((q) => q.member)).toContain('meta_agent');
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
