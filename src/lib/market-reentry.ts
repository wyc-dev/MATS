// ─── Market Re-entry Gate ───
// Ported from app.mats.trading (enter-app/src/lib/trading/ai-led/reentry.ts).
// Pure deterministic checks so re-entry discipline lives in code rather than
// relying on prompt compliance.

export const DEFAULT_LOSS_LOOKBACK_MINUTES = 1_440; // 24 hours

export type ReentrySide = 'buy' | 'sell';

export interface MarketExitEvidence {
  readonly reopen: ReentrySide;
  /** Better price vs the previous exit, in bps (positive = cheaper re-entry). */
  readonly backBps: number;
  /** Minutes elapsed since that exit closed. */
  readonly minutes: number;
}

export interface MarketSideLoss {
  readonly reopen: ReentrySide;
  /** Minutes elapsed since that losing trade closed. */
  readonly minutes: number;
  /** Realized net return in bps (strictly negative for a loss). */
  readonly netBps: number;
  /** Consecutive loss count on this side. */
  readonly run: number;
}

export interface MarketReentryTape {
  /** Returns in percent (e.g. 1.0 = +1.0% = +100 bps). */
  readonly hourPct?: number;
  readonly h4Pct?: number;
  readonly dayPct?: number;
  /** Hourly ATR in bps. */
  readonly atrBps?: number;
}

export interface MarketReentryEvaluation {
  readonly allowed: boolean;
  readonly reason: 'no_reentry_restriction' | 'winner_reentry_net_positive' | 'worse_than_exit' | 'loss_cooldown_cleared' | 'loss_cooldown';
  readonly reentryNetBps: number | null;
}

/**
 * Net bps saved by re-opening now vs the prior exit after round-trip crossing
 * cost and worst-case impact (if an array of size impacts is passed).
 * Positive means strictly better than the previous exit after costs.
 */
export function reentryNet(
  exit: MarketExitEvidence,
  costBps: number,
  impactBps: number | readonly number[] = 0,
): number {
  const impact = Array.isArray(impactBps)
    ? impactBps.filter((v): v is number => typeof v === 'number' && Number.isFinite(v)).reduce((m, v) => Math.max(m, v), 0)
    : (typeof impactBps === 'number' && Number.isFinite(impactBps) ? Math.max(0, impactBps) : 0);
  const safeCost = Number.isFinite(costBps) ? costBps : 0;
  return Number((exit.backBps - safeCost - impact).toFixed(1)) + 0;
}

/**
 * Whether a recent winning exit on the same side may be re-entered:
 * the exit must fall inside `horizonMinutes` with finite `backBps`, and the
 * cost-adjusted `reentryNet` must be strictly positive.
 */
export function shouldAllowWinnerReentry(
  exit: MarketExitEvidence,
  costBps: number,
  horizonMinutes: number,
  impactBps: number | readonly number[] = 0,
): boolean {
  if (
    !Number.isFinite(exit.backBps) ||
    !Number.isFinite(exit.minutes) ||
    exit.minutes < 0 ||
    exit.minutes > horizonMinutes
  ) {
    return false;
  }
  return reentryNet(exit, costBps, impactBps) > 0;
}

/**
 * Whether the market has turned decisively for a side that just lost:
 *   1. loss is older than `horizonMinutes`,
 *   2. 1h move favors the side by more than `costBps`,
 *   3. 4h move favors the side by more than 1 hourly ATR (`atrBps > 0`),
 *   4. 24h move favors the side (> 0).
 * Tape percent fields use percentage points (1.0 = 1% = 100 bps). Missing fields
 * fail closed (return false) so the side waits out the look-back.
 */
export function sideTurned(
  tape: MarketReentryTape,
  loss: MarketSideLoss,
  horizonMinutes: number,
  costBps: number,
): boolean {
  if (!Number.isFinite(loss.minutes) || !Number.isFinite(horizonMinutes) || !Number.isFinite(costBps)) {
    return false;
  }
  const sign = loss.reopen === 'buy' ? 1 : -1;
  const forSideBps = (pct: unknown): number =>
    typeof pct === 'number' && Number.isFinite(pct) ? Math.round(pct * sign * 1_000) / 10 : Number.NaN;
  const atr = tape.atrBps;
  return (
    loss.minutes > horizonMinutes &&
    forSideBps(tape.hourPct) > costBps &&
    typeof atr === 'number' &&
    Number.isFinite(atr) &&
    atr > 0 &&
    forSideBps(tape.h4Pct) > atr &&
    forSideBps(tape.dayPct) > 0
  );
}

/** Combined deterministic re-entry decision for a flat perpetual entry attempt. */
export function evaluateMarketReentry(input: {
  readonly side: ReentrySide;
  readonly horizonMinutes: number;
  readonly costBps: number;
  readonly impactBps?: number | readonly number[];
  readonly exit?: MarketExitEvidence;
  readonly recentLoss?: MarketSideLoss;
  readonly tape?: MarketReentryTape;
  readonly lossLookbackMinutes?: number;
}): MarketReentryEvaluation {
  const lookback = input.lossLookbackMinutes ?? DEFAULT_LOSS_LOOKBACK_MINUTES;
  const loss = input.recentLoss;
  if (
    loss &&
    loss.reopen === input.side &&
    Number.isFinite(loss.minutes) &&
    loss.minutes >= 0 &&
    loss.minutes <= lookback &&
    Number.isFinite(loss.netBps) &&
    loss.netBps < 0 &&
    Number.isSafeInteger(loss.run) &&
    loss.run > 0
  ) {
    if (input.tape && sideTurned(input.tape, loss, input.horizonMinutes, input.costBps)) {
      return { allowed: true, reason: 'loss_cooldown_cleared', reentryNetBps: null };
    }
    return { allowed: false, reason: 'loss_cooldown', reentryNetBps: null };
  }

  const exit = input.exit;
  if (
    exit &&
    exit.reopen === input.side &&
    Number.isFinite(exit.backBps) &&
    Number.isFinite(exit.minutes) &&
    exit.minutes >= 0 &&
    exit.minutes <= input.horizonMinutes
  ) {
    const net = reentryNet(exit, input.costBps, input.impactBps ?? 0);
    return net > 0
      ? { allowed: true, reason: 'winner_reentry_net_positive', reentryNetBps: net }
      : { allowed: false, reason: 'worse_than_exit', reentryNetBps: net };
  }

  return { allowed: true, reason: 'no_reentry_restriction', reentryNetBps: null };
}
