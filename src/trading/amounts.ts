// ─── How much ───
// One calculation for real and for practice money, so that practice shows what
// real money would do.

import type { OrderSide } from './types.ts';

/** Hyperliquid takes no smaller order. */
export const LEAST_ORDER_USD = 10;

/** What a wrong figure in a file or an answer becomes: no borrowed money. */
export function safeLeverage(leverage: number | undefined | null): number {
  return typeof leverage === 'number' && leverage >= 1 && leverage <= 50 ? leverage : 1;
}

/** The money that stands behind a trade. */
export const depositOf = (t: { averageEntryPrice: number; quantity: number; leverage: number }): number =>
  (t.averageEntryPrice * t.quantity) / safeLeverage(t.leverage);

/** Won or lost between two prices, before fees. */
export const gainOf = (t: { side: OrderSide; averageEntryPrice: number; quantity: number }, price: number): number =>
  (t.side === 'buy' ? 1 : -1) * (price - t.averageEntryPrice) * t.quantity;

export interface Wanted {
  equity: number;
  /** The value of the trade as a share of the account. */
  sizePct: number;
  price: number;
  leverage: number;
  /** Behind the trades that are open now. */
  deposits: number;
  /** All deposits together, as a share of the account. */
  maxPortionPct: number;
}

/** How much to buy or sell. The owner's limit for all deposits together always holds. */
export function orderSize({ equity, sizePct, price, leverage, deposits, maxPortionPct }: Wanted): { quantity: number } | { error: string } {
  if (!(price > 0) || !Number.isFinite(price)) return { error: 'No price is known' };
  if (!(equity >= LEAST_ORDER_USD)) return { error: `Insufficient balance: $${(equity || 0).toFixed(2)}, the smallest order is $${LEAST_ORDER_USD}` };
  const wanted = Math.max(LEAST_ORDER_USD, sizePct * equity);
  const room = (maxPortionPct * equity - deposits) * leverage;
  const value = Math.min(wanted, room);
  if (!(value >= LEAST_ORDER_USD)) return { error: `The cumulative margin of all trades would exceed ${(100 * maxPortionPct).toFixed(0)}% of the account` };
  return { quantity: value / price };
}

/** MATS borrows no more than this, whatever a market allows. */
export const MOST_LEVERAGE = 10;
/** The forced closing must lie at least this much further away than the stop. */
const BEYOND_STOP = 1.1;

/**
 * The most that may be borrowed so that the stop comes before the exchange closes the trade by force. That happens
 * when what is left of the deposit falls below half of the smallest deposit the market asks for; what counts here is
 * the side on which it comes first, the short one. Null when even without borrowed money it would come too early.
 */
export function leverageWithin(asked: number, market: { most: number; feeRate: number }, stop: number): number | null {
  const least = 1 / (2 * market.most);
  for (let leverage = Math.min(Math.max(1, Math.trunc(asked)), Math.trunc(market.most), MOST_LEVERAGE); leverage >= 1; leverage--) {
    const room = (1 / leverage - market.feeRate - least) / (1 + least);
    if (room > BEYOND_STOP * stop) return leverage;
  }
  return null;
}
