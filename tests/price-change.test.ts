// What MATS says a price did has to be what it did: these figures refuse trades, widen stops and are told to the AI.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getMomentum } from '../src/analysis/atr.ts';
import { computeMom24PctFromCandles, shouldBlockChaseTail, shouldBlockMom24 } from '../src/analysis/mom24-guard.ts';
import { priceChangePct } from '../src/analysis/momentum-directional-bias.ts';
import { fetchCandleHighLow } from '../src/analysis/smart-sltp.ts';
import { candleCache } from '../src/data/candle-cache.ts';

const HOUR = 3_600_000;
const NOW = 1_800_000_000_000;
/** Hourly candles whose last one is still running. */
const hours = (closes: number[]) => closes.map((c, i) => ({ t: NOW - (closes.length - i) * HOUR + HOUR / 2, o: c, h: c * 1.001, l: c * 0.999, c, v: 1 }));
/** Two weak hours down for each strong one up: the price rises, although most hours fall. */
const staircase = (n: number) => Array.from({ length: n }, (_, i) => 100 * 1.01 ** Math.floor(i / 3) * 0.998 ** (i - Math.floor(i / 3)));
const guard = (mom24Pct: number | null, m4hPct: number | null = null) => shouldBlockMom24({ mom24Pct, side: 'buy', low: -0.5, high: 0.5, m4hPct });

describe('the change of a price', () => {
  it('is the last price against the first, however it got there', () => {
    const prices = staircase(26);
    expect(prices.at(-1)!).toBeGreaterThan(prices[0]!);
    expect(priceChangePct(prices)).toBeCloseTo((prices.at(-1)! / prices[0]! - 1) * 100, 10);
    expect(priceChangePct([100, 101])).toBeCloseTo(1, 10); // not 2
    expect(priceChangePct([100, 101, 99])).toBeCloseTo(-1, 10);
  });

  it('is unknown without two real prices', () => {
    expect(priceChangePct(null)).toBeNull();
    expect(priceChangePct([100])).toBeNull();
    expect(priceChangePct([{ c: Number.NaN }, null, { c: 0 }, { c: 100 }])).toBeNull();
  });

  it('over 24 hours needs 25 closed ones and leaves out the one that is still running', () => {
    const closes = [...Array.from({ length: 25 }, (_, i) => 100 + i), 500];
    expect(computeMom24PctFromCandles(hours(closes), NOW)).toBeCloseTo(24, 10);
    expect(computeMom24PctFromCandles(hours(closes.slice(1)), NOW)).toBeNull();
  });
});

describe('buying', () => {
  it('is refused when the price falls or stands still, and not when it rises', () => {
    expect(guard(computeMom24PctFromCandles(hours([...staircase(25), 1]), NOW)).blocked).toBe(false);
    expect(guard(-2).blocked).toBe(true);
    expect(guard(0.2).blocked).toBe(true);
    expect(guard(0.2, 0.8).blocked).toBe(false); // it has just begun to rise
    expect(guard(null).blocked).toBe(false);
    expect(shouldBlockChaseTail({ mom24Pct: 3, last1Pct: -0.4, side: 'buy' }).blocked).toBe(true);
    expect(shouldBlockChaseTail({ mom24Pct: 3, last1Pct: 0.4, side: 'buy' }).blocked).toBe(false);
  });
});

describe('the figures behind a stop-loss', () => {
  let closes: number[] = [];
  beforeEach(() => {
    vi.spyOn(candleCache, 'getCandles').mockImplementation(async () => hours(closes));
  });
  afterEach(() => vi.restoreAllMocks());

  it('a falling price is a falling price', async () => {
    closes = [110, 108, 106, 104, 102, 100];
    expect(await getMomentum('btc', 5)).toBeCloseTo(100 / 108 - 1, 10);
    closes = [100, 102, 104, 106, 108, 110];
    expect(await getMomentum('btc', 5)).toBeCloseTo(110 / 102 - 1, 10);
  });

  it('the highest and lowest price are those of the hours asked for', async () => {
    closes = [...Array.from({ length: 50 }, () => 500), ...Array.from({ length: 50 }, () => 100)];
    const { high, low } = await fetchCandleHighLow('btc', 50);
    expect(high).toBeCloseTo(100.1, 6);
    expect(low).toBeCloseTo(99.9, 6);
  });
});
