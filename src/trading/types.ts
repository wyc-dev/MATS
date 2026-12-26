// ─── Words the order code shares ───

import type { Candle } from '../data/candle-cache.ts';
import type { ExitRule } from './exits.ts';

export type OrderSide = 'buy' | 'sell';

/** An open trade: with practice money, or one on Hyperliquid. */
export interface Position {
  id: string;
  symbol: string;
  side: OrderSide;
  quantity: number;
  averageEntryPrice: number;
  currentPrice: number;
  /** In dollars, at the current price. With practice money the opening fee is already taken off. */
  unrealizedPnl: number;
  /** The same as a fraction of the deposit. */
  unrealizedPnlPct: number;
  stopLossPrice?: number;
  takeProfitPrice?: number;
  /** The stop it was opened with: how much was risked. */
  originalStopLossPrice?: number;
  originalTakeProfitPrice?: number;
  leverage: number;
  openedAt: number;
  updatedAt: number;
  /** `REAL_MONEY`, or empty for practice money. */
  agentId: string;
  /** Did an order of MATS open it? Undefined when the account's history does not tell. */
  openedByMats?: boolean;
  entryFee?: number;
  /** The best and the worst price since it was opened, seen from this trade. */
  bestPrice?: number;
  worstPrice?: number;
  /** Why it was opened, and what would prove that wrong. */
  entryThesis?: string;
  wrongIf?: string;
  /** Why it is still kept, from the last look. */
  holdReason?: string;
  exitThesis?: string;
}

/** Marks the trades on Hyperliquid, also in files of earlier versions. */
export const REAL_MONEY = 'hyperliquid-real';

/** The last line are words of earlier versions, which old records still hold. */
export type CloseReason =
  | 'sl_tp'
  | 'tp_hit'
  | ExitRule
  | 'consensus'
  | 'manual'
  | 'exchange_closed'
  | 'no_stop'
  | 'reconciliation'
  | 'consensus_reversal' | 'thesis_invalidation' | 'exit_price_lock' | 'regime_reversal_lock' | 'reversal_point' | 'reversal_point_exit' | 'profit_lock';

/** A closed trade. */
export interface TradeRecord {
  id: string;
  symbol: string;
  side: OrderSide;
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  leverage: number;
  /** The deposit. */
  investment: number;
  /** In dollars, after everything it cost. */
  pnl: number;
  /** The same as a fraction of the deposit. */
  pnlPct: number;
  /** In dollars: what the exchange took, and what was paid for holding it (negative: received). */
  fees?: number;
  held?: number;
  openedAt: number;
  closedAt: number;
  agentId: string;
  status: 'closed';
  closeReason?: CloseReason;
  entryThesis?: string;
  wrongIf?: string;
  exitThesis?: string;
  /** What the review afterwards said. */
  postReview?: string;
  bestPrice?: number;
  worstPrice?: number;
  originalStopLossPrice?: number;
  finalStopLossPrice?: number;
  finalTakeProfitPrice?: number;
}

/** What MATS wants to open; the same for real and for practice money. */
export interface Entry {
  symbol: string;
  side: OrderSide;
  /** The last known price. */
  price: number;
  /** The value of the trade as a share of the account. */
  sizePct: number;
  leverage: number;
  /** The hours the team has judged: from their swings follows how far away the stop is. */
  hours: readonly Candle[];
  why?: string;
  wrongIf?: string;
}

export type Opened = { success: true } | { success: false; error: string };

export interface Order {
  symbol: string;
  side: OrderSide;
  quantity: number;
  /** The last known price; the order itself is sent at the price of the moment. */
  price: number;
  /** For an opening order. */
  leverage?: number;
  /** Only makes an open trade smaller. */
  reduceOnly?: boolean;
}

export interface OrderAnswer {
  success: boolean;
  orderId?: string;
  error?: string;
  /** What was really bought or sold, and at which average price. */
  filled?: { size: number; price: number };
}

/** The end of a real trade, all its parts as one. */
export interface ExchangeClosing {
  price: number;
  size: number;
  /** In dollars. */
  fee: number;
  endedAt: number;
  /** The order that closed the last part. */
  order: number;
}

export interface AccountBalance {
  free: number;
  /** Deposits behind open trades. */
  marginUsed: number;
  total: number;
  unrealizedPnl: number;
}

export const PAUSED_BEFORE_ORDER = 'Paused or changed by the user before the order was sent';
