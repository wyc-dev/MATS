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

const feeRates = new Map<string, number>();

/**
 * What Hyperliquid takes from an order that is filled at once, as a share of its value: 0.045 % on its own
 * markets, twice that on the markets of trade.xyz, and a tenth of it where these are in "growth mode".
 * Formula: https://hyperliquid.gitbook.io/hyperliquid-docs/trading/fees
 */
export function feeRateOfMarket(market: { deployerFeeScale?: string; growthMode?: string }): number {
  const scale = Number(market.deployerFeeScale ?? 0) || 0;
  return HL_TAKER_FEE_RATE * (scale < 1 ? 1 + scale : 2 * scale) * (market.growthMode === 'enabled' ? 0.1 : 1);
}

export function rememberFeeRates(markets: Iterable<{ symbol: string; feeRate: number }>): void {
  for (const { symbol, feeRate } of markets) feeRates.set(symbol.toLowerCase(), feeRate);
}

/** The fee of one order in this market; the usual rate as long as the market list has not been read. */
export function takerFeeRate(symbol: string): number {
  return feeRates.get(symbol.toLowerCase()) ?? HL_TAKER_FEE_RATE;
}

/** Calculate taker fee in USD for a given notional (optional per-market feeRate override). */
export function calculateTakerFee(notionalUsd: number, feeRate: number = HL_TAKER_FEE_RATE): number {
  const rate = Number.isFinite(feeRate) && feeRate >= 0 ? feeRate : HL_TAKER_FEE_RATE;
  return Math.abs(notionalUsd) * rate;
}

/**
 * Whether closing now secures a gain, and not only the fees of the exchange: it must be at least twice what getting in
 * and out costs. On the cheap markets of trade.xyz that is 0.04 % of the price, on Bitcoin 0.18 %.
 */
export function worthSecuring(gainUsd: number | null, notionalUsd: number, symbol: string): boolean {
  return gainUsd !== null && gainUsd > 0 && gainUsd >= 2 * 2 * calculateTakerFee(notionalUsd, takerFeeRate(symbol));
}

/** One execution as the exchange reports it. */
export interface ExchangeFill {
  price: number;
  size?: number;
  /** In dollars. */
  fee?: number;
}

/** The fee an execution really cost, as a share of its value. Undefined when the exchange did not say. */
export function feeRateOf(fill: ExchangeFill | undefined): number | undefined {
  if (fill?.fee === undefined || !fill.size) return undefined;
  const rate = fill.fee / (fill.price * fill.size);
  return Number.isFinite(rate) && Math.abs(rate) < 0.01 ? Math.max(0, rate) : undefined;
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