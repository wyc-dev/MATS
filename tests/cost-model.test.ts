import { describe, it, expect } from 'vitest';
import {
  HL_TAKER_FEE_RATE,
  FUNDING_SETTLEMENT_HOURS,
  calculateTakerFee,
  calculateFundingCost,
} from '../src/trading/cost-model.ts';

describe('cost-model', () => {
  it('uses HL standard 4.5 bps taker fee and 1h funding settlement', () => {
    expect(HL_TAKER_FEE_RATE).toBe(0.00045);
    expect(FUNDING_SETTLEMENT_HOURS).toBe(1);
  });

  it('calculates taker fee with default and custom feeRate overrides', () => {
    expect(calculateTakerFee(10_000)).toBeCloseTo(4.5, 10);
    expect(calculateTakerFee(-10_000)).toBeCloseTo(4.5, 10);
    expect(calculateTakerFee(10_000, 0.001)).toBeCloseTo(10, 10);
    expect(calculateTakerFee(10_000, 0)).toBe(0);
    // Negative or non-finite override falls back to default HL_TAKER_FEE_RATE
    expect(calculateTakerFee(10_000, -0.01)).toBeCloseTo(4.5, 10);
    expect(calculateTakerFee(10_000, Number.NaN)).toBeCloseTo(4.5, 10);
  });

  it('calculates 1-hour Hyperliquid funding (8x higher than old /8 bug)', () => {
    // Long $10k at 0.01%/hr for 1 hour pays $1.00
    expect(calculateFundingCost(10_000, 0.0001, 1)).toBeCloseTo(1.0, 10);
    // Short $10k receives $1.00 when funding rate is positive
    expect(calculateFundingCost(-10_000, 0.0001, 1)).toBeCloseTo(-1.0, 10);
    // Scales linearly with hoursHeld
    expect(calculateFundingCost(10_000, 0.0001, 4)).toBeCloseTo(4.0, 10);
  });

  it('guards non-finite inputs and non-positive hoursHeld', () => {
    expect(calculateFundingCost(Number.NaN, 0.0001, 1)).toBe(0);
    expect(calculateFundingCost(10_000, Number.POSITIVE_INFINITY, 1)).toBe(0);
    expect(calculateFundingCost(10_000, 0.0001, Number.NaN)).toBe(0);
    expect(calculateFundingCost(10_000, 0.0001, 0)).toBe(0);
    expect(calculateFundingCost(10_000, 0.0001, -2)).toBe(0);
    expect(calculateFundingCost(10_000, 0, 5)).toBe(0);
  });
});
