// ─── Perpetual Isolated-Margin Leverage Safety ───
// Ported from app.mats.trading (enter-app/src/lib/trading/perp-leverage-safety.ts
// and hyperliquid-risk.ts isolated liquidation formula).
//
// Isolated liquidation estimate for a fresh leg:
//   long:  liq = entry * (1 - 1/L + fee) / (1 - mmr)
//   short: liq = entry * (1 + 1/L - fee) / (1 + mmr)
// where mmr = half initial margin at the asset's maxLeverage (rounded up in bps).
// The liquidation price must sit strictly beyond the stop-loss plus
// HL_LIQUIDATION_BUFFER_BPS (10%) of the stop distance.

import { HL_STOP_LOSS_BPS } from './volatility-protection.ts';

const BPS = 10_000;
const BPS_BIG = 10_000n;

/** Extra buffer beyond the stop-loss as a fraction of stop distance (10%). */
export const HL_LIQUIDATION_BUFFER_BPS = 1_000;
export const HL_MIN_LEVERAGE = 1;
export const HL_PLATFORM_MAX_LEVERAGE = 10;

export interface IsolatedLiquidationInput {
  readonly entryPrice: number;
  readonly side: 'long' | 'short';
  readonly leverage: number;
  readonly maintenanceMarginBps: number;
  readonly takerFeeBps: number;
}

/** First-tier Hyperliquid maintenance margin rate in bps: ceil(10_000 / (2 * maxLeverage)). */
export function halfInitialMarginBps(maxLeverage: number): number {
  if (!Number.isFinite(maxLeverage) || maxLeverage <= 0) {
    throw new RangeError(`Invalid maxLeverage: ${String(maxLeverage)}`);
  }
  return Math.ceil(BPS / (2 * maxLeverage));
}

/**
 * Estimate isolated-margin liquidation price using exact integer ratios on
 * leverage, mmr (bps), and taker fee (bps). Returns null for invalid inputs.
 */
export function estimateIsolatedLiquidationPrice(input: IsolatedLiquidationInput): number | null {
  const { entryPrice, side, leverage, maintenanceMarginBps, takerFeeBps } = input;
  if (
    !Number.isFinite(entryPrice) ||
    entryPrice <= 0 ||
    !Number.isInteger(leverage) ||
    leverage < 1 ||
    !Number.isFinite(maintenanceMarginBps) ||
    !(maintenanceMarginBps > 0) ||
    maintenanceMarginBps >= BPS ||
    !Number.isFinite(takerFeeBps) ||
    takerFeeBps < 0 ||
    takerFeeBps >= BPS
  ) {
    return null;
  }

  const lev = BigInt(leverage);
  const mmr = BigInt(Math.ceil(maintenanceMarginBps));
  const fee = BigInt(Math.ceil(takerFeeBps));

  // ratio = (BPS * L - BPS + fee * L) / ((BPS - mmr) * L) for long
  // ratio = (BPS * L + BPS - fee * L) / ((BPS + mmr) * L) for short
  const num =
    side === 'long'
      ? BPS_BIG * lev - BPS_BIG + fee * lev
      : BPS_BIG * lev + BPS_BIG - fee * lev;
  const den = side === 'long' ? (BPS_BIG - mmr) * lev : (BPS_BIG + mmr) * lev;
  if (den <= 0n || num <= 0n) return null;

  const ratio = Number(num) / Number(den);
  const liq = entryPrice * ratio;
  return Number.isFinite(liq) && liq > 0 ? liq : null;
}

/** Whether both a fresh long and a fresh short keep liquidation beyond stop + safety buffer. */
export function liquidationClearsStop(input: {
  readonly leverage: number;
  readonly maintenanceMarginBps: number;
  readonly takerFeeBps: number;
  readonly stopLossBps?: number;
}): boolean {
  const { leverage, maintenanceMarginBps, takerFeeBps } = input;
  const stopLossBps = input.stopLossBps ?? HL_STOP_LOSS_BPS;
  if (
    !Number.isInteger(leverage) ||
    leverage < 1 ||
    !Number.isFinite(maintenanceMarginBps) ||
    !(maintenanceMarginBps > 0) ||
    maintenanceMarginBps >= BPS ||
    !Number.isFinite(takerFeeBps) ||
    takerFeeBps < 0 ||
    !Number.isInteger(stopLossBps) ||
    stopLossBps <= 0 ||
    stopLossBps >= BPS
  ) {
    return false;
  }

  const longLiq = estimateIsolatedLiquidationPrice({
    entryPrice: 1,
    side: 'long',
    leverage,
    maintenanceMarginBps,
    takerFeeBps,
  });
  const shortLiq = estimateIsolatedLiquidationPrice({
    entryPrice: 1,
    side: 'short',
    leverage,
    maintenanceMarginBps,
    takerFeeBps,
  });
  if (longLiq === null || shortLiq === null) return false;

  const bufferedStop = (stopLossBps / BPS) * (1 + HL_LIQUIDATION_BUFFER_BPS / BPS);
  if (bufferedStop >= 1) return false;
  return longLiq < 1 - bufferedStop && shortLiq > 1 + bufferedStop;
}

export type LeverageLowered = 'venue_maximum' | 'liquidation_inside_stop';

export interface SafeLeverage {
  readonly leverage: number;
  readonly lowered: LeverageLowered | null;
}

/**
 * Largest integer leverage in [1, min(requested, maxLeverage, HL_PLATFORM_MAX_LEVERAGE)]
 * whose isolated liquidation price clears the stop plus safety buffer.
 * Returns null if even 1x fails.
 */
export function safePerpLeverage(input: {
  readonly requested: number;
  readonly maxLeverage: number;
  readonly maintenanceMarginBps: number;
  readonly takerFeeBps: number;
  readonly stopLossBps?: number;
}): SafeLeverage | null {
  if (!Number.isFinite(input.requested) || !Number.isFinite(input.maxLeverage) || input.maxLeverage < 1) {
    return null;
  }
  const requested = Math.min(HL_PLATFORM_MAX_LEVERAGE, Math.max(HL_MIN_LEVERAGE, Math.trunc(input.requested)));
  const ceiling = Math.min(requested, Math.max(1, Math.trunc(input.maxLeverage)), HL_PLATFORM_MAX_LEVERAGE);
  for (let leverage = ceiling; leverage >= 1; leverage -= 1) {
    if (
      liquidationClearsStop({
        leverage,
        maintenanceMarginBps: input.maintenanceMarginBps,
        takerFeeBps: input.takerFeeBps,
        stopLossBps: input.stopLossBps,
      })
    ) {
      return {
        leverage,
        lowered: leverage === requested ? null : leverage === ceiling ? 'venue_maximum' : 'liquidation_inside_stop',
      };
    }
  }
  return null;
}
