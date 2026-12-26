// When a trade is over: the stop it begins with, and the three rules that are checked every round.
import { describe, expect, it } from 'vitest';
import type { Candle } from '../src/data/candle-cache.ts';
import { HOUR } from '../src/team/conditions.ts';
import { endedBy, stopAtEntry } from '../src/trading/exits.ts';
import { FURTHEST, firstStops } from '../src/trading/first-stops.ts';

const NOW = Date.UTC(2026, 11, 20, 12);
const FEE = 0.0001;
/** 40 days in which the price swings by 0.8 % around 100, then the given hours; the last of them is full at NOW. */
const quiet = Array.from({ length: 40 * 24 }, (_, i) => 100 + 0.8 * Math.sin((2 * Math.PI * i) / 24));
function hoursWith(...moves: number[]): Candle[] {
  const closes = [...quiet];
  for (const move of moves) closes.push(closes.at(-1)! * (1 + move));
  return closes.map((c, i) => {
    const o = closes[i - 1] ?? c;
    return { t: NOW - (closes.length - i) * HOUR, o, c, h: Math.max(o, c) * 1.002, l: Math.min(o, c) * 0.998, v: 100 };
  });
}
const trade = (over: Partial<Parameters<typeof endedBy>[0]> = {}) => ({ side: 'buy' as const, entry: 100, openedAt: NOW - 6 * HOUR, stop: 98, firstStop: 98, best: 100, ...over });
const around = (hours: Candle[], price = hours.at(-1)!.c) => ({ now: NOW, price, hours, feeRate: FEE });

describe('a market that turns against a trade', () => {
  const falling = hoursWith(...Array<number>(12).fill(-0.004));

  it('ends it while it is losing, for bought and for sold ones', () => {
    expect(endedBy(trade({ entry: falling.at(-1)!.c * 1.01 }), around(falling))).toMatchObject({ rule: 'turned', why: expect.stringContaining('falling') });
    const rising = hoursWith(...Array<number>(12).fill(0.004));
    expect(endedBy(trade({ side: 'sell', entry: rising.at(-1)!.c * 0.99 }), around(rising))).toMatchObject({ rule: 'turned', why: expect.stringContaining('rising') });
  });

  it('leaves one that is winning, and one the market goes along with', () => {
    expect(endedBy(trade({ entry: falling.at(-1)!.c * 0.999 }), around(falling))).toBeNull();
    expect(endedBy(trade({ side: 'sell', entry: falling.at(-1)!.c * 0.999 }), around(falling))).toBeNull();
  });
});

describe('a sudden run', () => {
  const calm = hoursWith();
  it('is taken when it is four times as long as usual within four hours, and only then', () => {
    const entry = calm.at(-1)!.c;
    const run = (by: number, over = {}) => endedBy(trade({ entry, openedAt: NOW - HOUR, ...over }), around(calm, entry * (1 + by)))?.rule ?? null;
    expect(run(0.001)).toBeNull();
    expect(run(0.08)).toBe('spike');
    expect(run(-0.08, { side: 'sell' })).toBe('spike');
    // Against the trade it is no gift.
    expect(run(-0.08)).toBeNull();
  });

  it('counts only the last four hours of an older trade', () => {
    const entry = calm.at(-1)!.c / 1.08;
    expect(endedBy(trade({ entry, openedAt: NOW - 30 * HOUR }), around(calm))).toBeNull();
  });

  it('says nothing about a market whose past is not known', () => {
    expect(endedBy(trade(), around(calm.slice(-10), 108))).toBeNull();
    expect(endedBy(trade(), around([], 108))).toBeNull();
  });
});

describe('a trade that has gained what it risked', () => {
  it('gets its stop at the entry and the fees, for bought and for sold ones', () => {
    expect(stopAtEntry(trade({ best: 102.1 }), { price: 101.5, feeRate: FEE })).toBeCloseTo(100.04);
    expect(stopAtEntry(trade({ side: 'sell', firstStop: 102, stop: 102, best: 97.9 }), { price: 98.5, feeRate: FEE })).toBeCloseTo(99.96);
  });

  it('keeps its stop until then, and one that is nearer already', () => {
    expect(stopAtEntry(trade({ best: 101.9 }), { price: 101.9, feeRate: FEE })).toBeNull();
    expect(stopAtEntry(trade({ best: 104, stop: 101 }), { price: 103, feeRate: FEE })).toBeNull();
    expect(stopAtEntry(trade({ best: 104, firstStop: undefined }), { price: 103, feeRate: FEE })).toBeNull();
  });

  it('never gets a stop the price has passed already: that would close it at once', () => {
    expect(stopAtEntry(trade({ best: 102.1 }), { price: 100.01, feeRate: FEE })).toBeNull();
  });
});

describe('the first stop', () => {
  const swinging = (size: number): Candle[] => Array.from({ length: 30 }, (_, i) => ({ t: NOW - (30 - i) * HOUR, o: 100, c: 100, h: 100 * (1 + size / 2), l: 100 * (1 - size / 2), v: 1 }));
  it('lies one and a half usual swings away, never nearer than 1.5 % nor further than 5 %; the target twice as far', () => {
    expect(firstStops('buy', 100, swinging(0.02)).sl).toBeCloseTo(97);
    expect(firstStops('buy', 100, swinging(0.02)).tp).toBeCloseTo(106);
    expect(firstStops('sell', 100, swinging(0.02))).toEqual({ sl: expect.closeTo(103), tp: expect.closeTo(94) });
    expect(firstStops('buy', 100, swinging(0.001)).sl).toBeCloseTo(98.5);
    expect(firstStops('buy', 100, swinging(0.2)).sl).toBeCloseTo(100 * (1 - FURTHEST));
  });

  it('is 2.5 % when the hours are not known', () => {
    for (const hours of [null, [], swinging(0.02).slice(0, 5)]) expect(firstStops('buy', 100, hours).sl).toBeCloseTo(97.5);
  });
});
