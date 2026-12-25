// Where the stop and the target of the AI team's trades go.
import { describe, expect, it } from 'vitest';
import { MIN_GAIN_PER_RISK, computeSmartSLTP } from '../src/analysis/smart-sltp.ts';
import { REVERSAL_POINT_EXIT, exitPriceLockConfig } from '../src/runtime/config-helpers.ts';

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
  it('is not closed early by a rule unless the user has switched that rule on', () => {
    expect(process.env['EXIT_PRICE_CLOSE_ENABLED']).toBeUndefined();
    expect(process.env['REVERSAL_POINT_EXIT']).toBeUndefined();
    expect(exitPriceLockConfig.enabled).toBe(false);
    expect(REVERSAL_POINT_EXIT).toBe(false);
  });
});
