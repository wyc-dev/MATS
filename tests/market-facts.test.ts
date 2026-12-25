import { describe, expect, it } from 'vitest';
import { describeMarket, describeMarkets, factsOf, measureMarket, shorten } from '../src/analysis/market-facts.ts';
import { evaluateDataQuality } from '../src/analysis/data-quality.ts';
import { listTradableMarkets } from '../src/market-agent/index.ts';

const HOUR = 3_600_000;
const NOW = 1_800_000_000_000 - (1_800_000_000_000 % HOUR) + 20 * 60_000;
const START = NOW - 20 * 60_000;

/** Sixty closed hours around 100 with a range of 1, then the running hour. */
const hours = (change: (i: number) => Partial<{ h: number; l: number; c: number; v: number }> = () => ({})) =>
  Array.from({ length: 61 }, (_, i) => ({ t: START - (60 - i) * HOUR, o: 100, h: 100.5, l: 99.5, c: 100, v: 10, ...change(i) }));

describe('the market in figures', () => {
  it('measures a quiet market', () => {
    const facts = measureMarket(hours(), 100, NOW)!;
    expect(facts.atrPct).toBeCloseTo(0.01, 6);
    expect(facts.shockRatio).toBeCloseTo(1, 6);
    expect(facts.rangePosition).toBeCloseTo(0.5, 6);
    expect(facts.momentum24hPct).toBe(0);
    expect(facts.ema20DistPct).toBe(0);
    expect(facts.volumeRatio).toBe(1);
  });

  it('sees a sudden move, the place in the 24-hour range and the change over 24 hours', () => {
    // 24 hours ago the price was 88; the last full hour ran from 100 to 110.
    const facts = measureMarket(hours((i) => (i === 35 ? { l: 88, c: 88 } : i === 59 ? { h: 110, l: 100, c: 110, v: 30 } : {})), 110, NOW)!;
    expect(facts.shockRatio).toBeGreaterThan(2.2);
    expect(facts.rangePosition).toBe(1);
    expect(facts.momentum24hPct).toBeCloseTo(0.25, 6);
    expect(facts.ema20DistPct).toBeGreaterThan(0);
    expect(facts.volumeRatio).toBe(3);
  });

  it('says so when there are too few hours, and never guesses', () => {
    expect(measureMarket(hours().slice(-20), 100, NOW)).toBeNull();
    const words = describeMarket('xyz:NEW', null, { fundingPerHour: null, spreadPct: null });
    expect(words.match(/NOT AVAILABLE/g)).toHaveLength(3);
    expect(words).not.toMatch(/\d%/);
  });

  it('is told in words that explain themselves, costs included', () => {
    const words = describeMarket('btc', measureMarket(hours(), 100, NOW), { fundingPerHour: 0.0000125, spreadPct: 0.00002, feeRate: 0.00045 });
    expect(words).toBe(
      'btc: ATR(1h)=1.00% | widest range of the last 2 hours=1.00x the usual hour | momentum 24h=+0.00% | ' +
        'place in the 24h range=50% (0% = low 99.5, 100% = high 100.5) | price vs EMA20=+0.00% | EMA20 vs EMA50=+0.00% | ' +
        'last full hour volume=1.00x its 24h average | funding=+0.0013% per hour (buyers pay when positive) | spread=0.002% | ' +
        "fees for opening and closing=0.090% of the trade's size",
    );
  });

  it('stays whole when the rest of the context is cut', () => {
    const facts = describeMarkets(['btc: ATR(1h)=1.00%', 'eth: ATR(1h)=2.00%']);
    const context = `${facts}=== Market State ===\n${'x'.repeat(5_000)}`;
    expect(factsOf(context)).toBe(facts);
    expect(shorten(context, 20)).toBe(`${facts}=== Market State ===`);
    expect(shorten('no facts here', 8)).toBe('no facts');
  });
});

describe('the spread', () => {
  it('comes from the order book, not from its imbalance', () => {
    const market = (impactPxs: string[] | null) => ({ markPx: '49447.5', midPx: '49447.5', dayNtlVlm: '1', prevDayPx: '49679', funding: '0.0000125', impactPxs });
    const list = listTradableMarkets([[{ universe: [{ name: 'BTC' }, { name: 'NEW' }] }, [market(['49447', '49448']), market(null)]]], []);
    const of = (symbol: string) => list.find((m) => m.symbol === symbol)!;
    expect(of('BTC').spreadPct).toBeCloseTo(0.0000202, 6);
    expect(of('BTC').funding).toBe(0.0000125);
    expect(of('NEW').spreadPct).toBeNull();
    const quality = evaluateDataQuality({
      fundingRate: 0, fundingMean: 0, fundingStd: 1, volume: 0, volumeMean: 0, volumeStd: 0, spreadPct: of('BTC').spreadPct!, lastUpdateMs: 0,
    });
    expect(quality.warnings).toEqual([]);
  });
});
