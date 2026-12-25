// Where the stop and the target of the AI team's trades go.
import { describe, expect, it } from 'vitest';
import { MIN_GAIN_PER_RISK, computeSmartSLTP } from '../src/analysis/smart-sltp.ts';
import { REVERSAL_POINT_EXIT, exitPriceLockConfig } from '../src/runtime/config-helpers.ts';
import { rememberFeeRates, worthSecuring } from '../src/trading/cost-model.ts';

const base = {
  entryPrice: 100, srSupport: 99, srResistance: 100.5, srSupportStrength: 'strong', srResistanceStrength: 'strong',
  candleHigh: null, candleLow: null, atr: 0.5, stopLossPct: 0.02, takeProfitPct: 0.03, leverage: 3,
} as const;

describe('a target', () => {
  it('is at least twice as far away as the stop, even when a resistance is nearer', () => {
    const buy = computeSmartSLTP({ ...base, side: 'buy' });
    expect(buy.sl).toBeLessThan(100);
    expect(buy.tp - 100).toBeCloseTo(MIN_GAIN_PER_RISK * (100 - buy.sl), 6);
    const sell = computeSmartSLTP({ ...base, side: 'sell', srSupport: 99.5, srResistance: 101 });
    expect(sell.sl).toBeGreaterThan(100);
    expect(100 - sell.tp).toBeCloseTo(MIN_GAIN_PER_RISK * (sell.sl - 100), 6);
  });

  it('stays at the resistance when that is further away', () => {
    const { tp } = computeSmartSLTP({ ...base, side: 'buy', srResistance: 106 });
    expect(tp).toBeCloseTo(106 * 0.998, 6);
  });

  it('is never more than 10 % away, however wide the stop is', () => {
    const { sl, tp } = computeSmartSLTP({ ...base, side: 'buy', srSupport: 80 });
    expect(sl).toBeCloseTo(95, 6);
    expect(tp).toBeCloseTo(110, 6);
  });
});

describe('an open trade', () => {
  it('may be closed early to secure a gain, or when the market turns, unless that is switched off', () => {
    expect(process.env['EXIT_PRICE_CLOSE_ENABLED']).toBeUndefined();
    expect(process.env['REVERSAL_POINT_EXIT']).toBeUndefined();
    expect(exitPriceLockConfig.enabled).toBe(true);
    expect(REVERSAL_POINT_EXIT).toBe(true);
  });

  it('is not closed for a gain that the exchange would eat', () => {
    // Getting in and out of $1,000 costs $0.90 on Bitcoin and $0.18 on a market of trade.xyz in growth mode.
    rememberFeeRates([{ symbol: 'BTC', feeRate: 0.00045 }, { symbol: 'xyz:SILVER', feeRate: 0.00009 }]);
    expect(worthSecuring(1.79, 1_000, 'BTC')).toBe(false);
    expect(worthSecuring(1.81, 1_000, 'BTC')).toBe(true);
    expect(worthSecuring(0.35, 1_000, 'xyz:SILVER')).toBe(false);
    expect(worthSecuring(0.37, 1_000, 'xyz:SILVER')).toBe(true);
    expect(worthSecuring(-5, 1_000, 'BTC')).toBe(false);
    expect(worthSecuring(null, 1_000, 'BTC')).toBe(false);
  });
});
