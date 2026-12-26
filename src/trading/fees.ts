// ─── What a trade costs ───
// Hyperliquid takes a share of every order, at the opening and at the closing.
// https://hyperliquid.gitbook.io/hyperliquid-docs/trading/fees

/** For an order that is filled at once, without a discount: 0.045 %. */
const USUAL_FEE = 0.00045;

const known = new Map<string, number>();

/** 0.045 % on Hyperliquid's own markets, twice that on the markets of trade.xyz, and a tenth of it where these are in "growth mode". */
export function feeRateOfMarket(market: { deployerFeeScale?: string; growthMode?: string }): number {
  const scale = Number(market.deployerFeeScale ?? 0) || 0;
  return USUAL_FEE * (scale < 1 ? 1 + scale : 2 * scale) * (market.growthMode === 'enabled' ? 0.1 : 1);
}

export function rememberFeeRates(markets: Iterable<{ symbol: string; feeRate: number }>): void {
  for (const { symbol, feeRate } of markets) known.set(symbol.toLowerCase(), feeRate);
}

/** The share of one order in this market; the usual one as long as the list of markets has not been read. */
export const feeRateIn = (symbol: string): number => known.get(symbol.toLowerCase()) ?? USUAL_FEE;

/** One execution as the exchange reports it. */
export interface ExchangeFill {
  price: number;
  size?: number;
  /** In dollars. */
  fee?: number;
  endedAt?: number;
}

/** What an execution really cost, as a share of its value. Undefined when the exchange did not say. */
export function feeRateOf(fill: ExchangeFill | undefined): number | undefined {
  if (fill?.fee === undefined || !fill.size) return undefined;
  const rate = fill.fee / (fill.price * fill.size);
  return Number.isFinite(rate) && Math.abs(rate) < 0.01 ? Math.max(0, rate) : undefined;
}
