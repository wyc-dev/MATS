// How much is bought, what it costs, and where its stop goes.
import { describe, expect, it } from 'vitest';
import { leverageWithin, orderSize, safeLeverage } from '../src/trading/amounts.ts';
import { feeRateIn, feeRateOf, feeRateOfMarket, rememberFeeRates } from '../src/trading/fees.ts';
import { firstStops } from '../src/trading/first-stops.ts';

describe('the size of an order', () => {
  const base = { equity: 1_000, sizePct: 0.2, price: 50, leverage: 2, deposits: 0, maxPortionPct: 0.5 };
  const value = (more: Partial<typeof base>) => {
    const size = orderSize({ ...base, ...more });
    return 'error' in size ? size.error : size.quantity * (more.price ?? base.price);
  };

  it('is the share of the account the owner chose', () => {
    expect(value({})).toBeCloseTo(200);
    expect(value({ leverage: 5 })).toBeCloseTo(200); // borrowed money makes the deposit smaller, not the trade larger
  });

  it('keeps all deposits together under the owner\'s limit', () => {
    expect(value({ deposits: 450 })).toBeCloseTo(100); // 50 left, twice
    expect(value({ deposits: 450, leverage: 1 })).toBeCloseTo(50);
    expect(value({ deposits: 499 })).toMatch(/cumulative margin/);
    expect(value({ deposits: 800 })).toMatch(/cumulative margin/);
  });

  it('is never below the smallest order of the exchange', () => {
    expect(value({ equity: 40 })).toBeCloseTo(10);
    expect(value({ equity: 9.99 })).toMatch(/Insufficient balance/);
    expect(value({ equity: NaN })).toMatch(/Insufficient balance/);
    expect(value({ price: 0 })).toMatch(/No price/);
  });
});

describe('borrowed money', () => {
  it('is limited by the market, by MATS, and by where the exchange would close by force', () => {
    expect(leverageWithin(10, { most: 5, feeRate: 0.0005 }, 0.02)).toBe(5);
    expect(leverageWithin(30, { most: 40, feeRate: 0.0005 }, 0.02)).toBe(10);
    const tight = leverageWithin(10, { most: 40, feeRate: 0.0005 }, 0.1)!;
    expect(tight).toBeLessThan(10);
    // What is left of the deposit when the stop is reached must still be more than the exchange asks for.
    expect(1 / tight - 0.0005 - 0.1).toBeGreaterThan(1.1 / 80);
    expect(leverageWithin(5, { most: 10, feeRate: 0.0005 }, 0.95)).toBeNull();
    expect(leverageWithin(0.4, { most: 10, feeRate: 0.0005 }, 0.05)).toBe(1);
  });

  it('is none when the figure is nonsense', () => {
    expect([0, -3, NaN, Infinity, 51, undefined, null].map(safeLeverage)).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect(safeLeverage(7)).toBe(7);
  });
});

describe('the fee', () => {
  it('is 0.045 % on Hyperliquid, twice that on trade.xyz, and a tenth of it in growth mode', () => {
    expect(feeRateOfMarket({})).toBeCloseTo(0.00045, 12);
    expect(feeRateOfMarket({ deployerFeeScale: '1.0' })).toBeCloseTo(0.0009, 12);
    expect(feeRateOfMarket({ deployerFeeScale: '1.0', growthMode: 'enabled' })).toBeCloseTo(0.00009, 12);
    rememberFeeRates([{ symbol: 'xyz:SILVER', feeRate: 0.00009 }]);
    expect(feeRateIn('xyz:silver')).toBe(0.00009);
    expect(feeRateIn('NEVER-SEEN')).toBe(0.00045);
  });

  it('is what the exchange says it took, when it says something sensible', () => {
    expect(feeRateOf({ price: 100, size: 2, fee: 0.05 })).toBeCloseTo(0.00025, 12);
    expect(feeRateOf({ price: 100, size: 2, fee: -0.01 })).toBe(0); // paid back by the exchange
    expect(feeRateOf({ price: 100, size: 2 })).toBeUndefined();
    expect(feeRateOf({ price: 100, size: 2, fee: 90 })).toBeUndefined();
    expect(feeRateOf(undefined)).toBeUndefined();
  });
});

describe('the first stop and target', () => {
  const hours = (swing: number) => Array.from({ length: 30 }, (_, i) => ({ t: i, o: 100, h: 100 * (1 + swing / 2), l: 100 * (1 - swing / 2), c: 100, v: 1 }));

  it('lie one and a half usual hours away, the target twice as far', () => {
    const { sl, tp } = firstStops('buy', 200, hours(0.02));
    expect(sl).toBeCloseTo(200 * 0.97, 6);
    expect(tp).toBeCloseTo(200 * 1.06, 6);
    const short = firstStops('sell', 200, hours(0.02));
    expect(short.sl).toBeCloseTo(200 * 1.03, 6);
    expect(short.tp).toBeCloseTo(200 * 0.94, 6);
  });

  it('are never nearer than 1.5 % and never further than 5 %, and usual ones without a history', () => {
    expect(firstStops('buy', 100, hours(0.001)).sl).toBeCloseTo(98.5, 6);
    for (const [swings, sl, tp] of [[hours(0.2), 95, 110], [null, 97.5, 105]] as const) {
      const stops = firstStops('buy', 100, swings);
      expect(stops.sl).toBeCloseTo(sl, 6);
      expect(stops.tp).toBeCloseTo(tp, 6);
    }
  });
});
