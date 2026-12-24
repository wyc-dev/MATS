// ─── Volatility-Based Protection Sizing ───
// Ported from app.mats.trading (enter-app/src/lib/trading/volatility-protection.ts).
//
// Stop distance = 4 * measured hourly ATR, clamped to [200, 1000] bps (2%–10%).
// Target preserves the 2.5:1 reward/risk ratio (500 bps at 200 bps stop).
// sizeBps scales position size by (200 / stopLossBps) so widening the stop
// never widens the loss budget.

export const PROTECTION_ATR_MULTIPLE = 4;
export const HL_STOP_LOSS_BPS = 200;
export const HL_TAKE_PROFIT_BPS = 500;
export const PROTECTION_MAX_STOP_BPS = 1_000;

export interface VolatilityProtection {
  readonly stopLossBps: number;
  readonly takeProfitBps: number;
  /** Share of the unmodified order size, in basis points (at most 10,000). */
  readonly sizeBps: number;
}

export function volatilityProtection(atrBps: number | null | undefined): VolatilityProtection | null {
  if (atrBps === null || atrBps === undefined || !Number.isFinite(atrBps) || !(atrBps > 0)) {
    return null;
  }
  return protectionAtStop(Math.round(PROTECTION_ATR_MULTIPLE * atrBps));
}

/** Pair every admissible stop with the same loss budget and reward multiple. */
export function protectionAtStop(bps: number): VolatilityProtection {
  if (!Number.isFinite(bps)) throw new RangeError('Invalid stop distance');
  const stopLossBps = Math.min(PROTECTION_MAX_STOP_BPS, Math.max(HL_STOP_LOSS_BPS, Math.round(bps)));
  return {
    stopLossBps,
    takeProfitBps: Math.round((stopLossBps * HL_TAKE_PROFIT_BPS) / HL_STOP_LOSS_BPS),
    sizeBps: Math.min(10_000, Math.floor((10_000 * HL_STOP_LOSS_BPS) / stopLossBps)),
  };
}
