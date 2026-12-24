// ─── Cost Model ───
// Models Hyperliquid taker fee + hourly funding rate cost for paper trading.
// Ensures paper PnL reflects REAL costs — no fake profits.
//
// Data sources:
//   - Taker fee: 0.045% (4.5 bps HL standard perp tier; override per market if known)
//   - Funding rate: HL WS activeAssetCtx.funding (per-HOUR rate, settled hourly on HL perps)
//
// Fees are deducted at trade execution time.
// Funding cost is accumulated per cycle for open positions.

// ─── HL Official Fee Schedule (Perpetuals) ───
// Source: https://hyperliquid.gitbook.io/hyperliquid-docs/trading/fees
// Standard tier (no volume discount):
const HL_TAKER_FEE_RATE = 0.00045; // 0.045% = 4.5 bps
/** Hyperliquid perpetual funding settles every 1 hour (activeAssetCtx.funding is an hourly rate). */
const FUNDING_SETTLEMENT_HOURS = 1;

// ─── Public Functions ───

/** Calculate taker fee in USD for a given notional (optional per-market feeRate override). */
export function calculateTakerFee(notionalUsd: number, feeRate: number = HL_TAKER_FEE_RATE): number {
  const rate = Number.isFinite(feeRate) && feeRate >= 0 ? feeRate : HL_TAKER_FEE_RATE;
  return Math.abs(notionalUsd) * rate;
}

/** Calculate funding cost for holding a position over a period.
 *  @param positionNotionalUsd — position value in USD (positive = long, negative = short)
 *  @param fundingRate — from WS HLMarkPrice.fundingRate (Hyperliquid quotes per 1h settlement)
 *  @param hoursHeld — number of hours the position has been held since last settlement
 *  @returns cost in USD (positive = paying, negative = receiving)
 *
 *  Long pays funding when fundingRate > 0 (bullish sentiment).
 *  Short pays when fundingRate < 0.
 */
export function calculateFundingCost(
  positionNotionalUsd: number,
  fundingRate: number,
  hoursHeld: number,
): number {
  if (!Number.isFinite(positionNotionalUsd) || !Number.isFinite(fundingRate) || !Number.isFinite(hoursHeld)) return 0;
  if (fundingRate === 0 || hoursHeld <= 0) return 0;
  const hourlyRate = fundingRate / FUNDING_SETTLEMENT_HOURS;
  return positionNotionalUsd * hourlyRate * hoursHeld;
}

/** Get a human-readable summary of current fee rates */
export function getFeeSummary(): string {
  return [
    '=== Fee Model (Hyperliquid Perps) ===',
    `Taker Fee: ${(HL_TAKER_FEE_RATE * 100).toFixed(3)}%`,
    `Funding Settlement: Every ${FUNDING_SETTLEMENT_HOURS}h`,
    '==================================',
  ].join('\n');
}

export { HL_TAKER_FEE_RATE, FUNDING_SETTLEMENT_HOURS };