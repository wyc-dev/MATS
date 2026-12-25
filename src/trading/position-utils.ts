// ─── Position Utilities ───
// Shared helpers extracted from portfolio.ts + trading-manager.ts to eliminate
// duplication: SL/TP computation, PnL recompute, MAE/MFE tracking, and
// cumulative margin sizing.

import type { Position } from '../types/index.ts';
import { config } from '../config/index.ts';

/** What an order says that the user no longer wanted when it was ready to be sent. */
export const PAUSED_BEFORE_ORDER = 'Paused or changed by the user before the order was sent';

/**
 * v2.0.854-ATTACK: Sanitize a leverage value before using it as a divisor.
 * `leverage = 0` or `NaN` would turn `notional / leverage` into `Infinity` /
 * `NaN`, corrupting balance, margin, and pnlPct. Hyperliquid supports 1–50x.
 * The safe floor is 1 (no leverage) — never 0 (an invalid order that must not
 * be silently accepted as "free money").
 */
export function safeLeverage(leverage: number | undefined | null): number {
  if (typeof leverage !== 'number' || !Number.isFinite(leverage)) return 1;
  // Clamp to Hyperliquid's supported [1, 50] range. Reject <= 0 (invalid order)
  // and > 50 (unrealistic / unsupported) → fall back to 1 (conservative).
  if (leverage < 1 || leverage > 50) return 1;
  return leverage;
}

/**
 * v2.0.854-ATTACK2: Sanitize a price before using it in any arithmetic.
 * NaN/Infinity/0/negative prices corrupt balance, PnL, MAE/MFE, and every
 * learning system. A corrupt price must degrade to 0 (no position value) so
 * the portfolio stays finite — never NaN/Infinity which permanently poisons
 * every downstream calculation.
 */
export function safePrice(price: number | undefined | null): number {
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return 0;
  return price;
}

/**
 * v2.0.854-ATTACK2: Sanitize a quantity before using it in any arithmetic.
 * NaN/Infinity/0/negative quantities corrupt notional, margin, PnL. A corrupt
 * quantity must degrade to 0 so the position has zero value — never NaN.
 */
export function safeQuantity(qty: number | undefined | null): number {
  if (typeof qty !== 'number' || !Number.isFinite(qty) || qty <= 0) return 0;
  return qty;
}

/**
 * Compute SL/TP from entry price + side + percentages.
 * LONG: SL = entry × (1 - slPct), TP = entry × (1 + tpPct)
 * SHORT: SL = entry × (1 + slPct), TP = entry × (1 - tpPct)
 *
 * Uses config.risk defaults when slPct/tpPct are not provided.
 * Replaces 5 duplicated sites that used either config.risk.* or hardcoded 0.02/0.05.
 */
export function computeSLTP(
  entry: number,
  side: 'buy' | 'sell',
  slPct?: number,
  tpPct?: number,
): { sl: number; tp: number } {
  // v2.0.854-ATTACK3: Guard against NaN/Infinity/0/negative entry — without
  // this, SL/TP become NaN → trading engine receives NaN stop = no stop.
  const safeEntry = safePrice(entry);
  const sl = slPct ?? config.risk.stopLossPct;
  const tp = tpPct ?? config.risk.takeProfitPct;
  return side === 'buy'
    ? { sl: safeEntry * (1 - sl), tp: safeEntry * (1 + tp) }
    : { sl: safeEntry * (1 + sl), tp: safeEntry * (1 - tp) };
}

/** A price further than this from the last one is doubted first. */
const SUDDEN = 0.1;
/** Two doubted prices this close together say the same. */
const SAME = 0.03;
const CONFIRM_AFTER_MS = 5_000;

/**
 * One wrong price from a data feed must not close a trade or spoil its record.
 * But a real jump must be believed, or the trade stays open past its stop for
 * ever: the market moved while the computer was asleep, or it crashed. So a
 * sudden price counts once a second one, a few seconds later, says the same.
 */
export class JumpCheck {
  private readonly doubted = new Map<string, { price: number; since: number }>();

  believes(symbol: string, last: number, price: number, now = Date.now()): boolean {
    if (!(last > 0) || Math.abs(price - last) / last <= SUDDEN) {
      this.doubted.delete(symbol);
      return true;
    }
    const before = this.doubted.get(symbol);
    if (!before || Math.abs(price - before.price) / before.price > SAME) {
      this.doubted.set(symbol, { price, since: now });
      return false;
    }
    if (now - before.since < CONFIRM_AFTER_MS) return false;
    this.doubted.delete(symbol);
    return true;
  }
}

/** The stop and target a trade starts with, instead of the usual ones. */
export function setFirstStops(pos: Position, { sl, tp }: { sl: number; tp: number }): void {
  pos.stopLossPrice = pos.originalStopLossPrice = sl;
  pos.takeProfitPrice = pos.originalTakeProfitPrice = tp;
}

/**
 * Recompute unrealized PnL + PnL% for a position at a given price.
 * PnL = priceDelta × quantity (NOT × leverage). PnL% = PnL / margin.
 * Updates pos.unrealizedPnl + pos.unrealizedPnlPct in-place.
 */
export function recomputePnL(pos: Position, currentPrice: number): void {
  const entryFee = pos.entryFee ?? 0;
  // v2.0.854-ATTACK: safeLeverage guards leverage=0/NaN (Infinity margin).
  const margin = (pos.averageEntryPrice * pos.quantity) / safeLeverage(pos.leverage);
  // v2.0.868-attack8:margin<=0(qty=0/entry=0 異常 position)→ 唔更新——
  // 否則 posValue=0 記錄 minValueReached=0 → close 時 MAE% = (0-margin)/margin = -100% 污染
  if (!Number.isFinite(margin) || margin <= 0) return;
  // v2.0.854-ATTACK3: Sanitize currentPrice — NaN/Infinity/0/negative corrupts
  // unrealizedPnl → recalculateEquity sums NaN → totalEquity = NaN → entire
  // portfolio poisoned. Degrade to 0 (no price change = zero unrealized PnL).
  const safeCurrent = safePrice(currentPrice);
  if (pos.side === 'buy') {
    pos.unrealizedPnl = (safeCurrent - pos.averageEntryPrice) * pos.quantity - entryFee;
    pos.unrealizedPnlPct = margin > 0 ? pos.unrealizedPnl / margin : 0;
  } else {
    pos.unrealizedPnl = (pos.averageEntryPrice - safeCurrent) * pos.quantity - entryFee;
    pos.unrealizedPnlPct = margin > 0 ? pos.unrealizedPnl / margin : 0;
  }
}

/**
 * Track MAE (min) and MFE (max) of position VALUE over the position's lifetime.
 * Position value = margin + unrealized PnL.
 * Updates pos.minValueReached + pos.maxValueReached in-place.
 */
export function trackMAEMFE(pos: Position): void {
  // v2.0.854-ATTACK: safeLeverage guards leverage=0/NaN (Infinity margin).
  const margin = (pos.averageEntryPrice * pos.quantity) / safeLeverage(pos.leverage);
  // v2.0.868-attack8:margin<=0(qty=0/entry=0 異常 position)→ 唔更新——
  // 否則 posValue=0 記錄 minValueReached=0 → close 時 MAE% = (0-margin)/margin = -100% 污染
  if (!Number.isFinite(margin) || margin <= 0) return;
  // v2.0.854-ATTACK3: Guard against NaN/Infinity unrealizedPnl (e.g. from a
  // corrupted persistence restore). A NaN posValue would permanently poison
  // minValueReached/maxValueReached → TradeRecord.MAE/MFE → learning systems.
  const pnl = Number.isFinite(pos.unrealizedPnl) ? pos.unrealizedPnl : 0;
  const posValue = margin + pnl;
  if (!Number.isFinite(posValue)) return; // skip update if posValue is NaN/Infinity
  // v2.0.868-fix(主神 MAE -50% 調查):position value sanity range——
  // unrealizedPnl 唔應該 < -margin(清算線)或者 > 3×margin(價格 3 倍——正常唔可能)。
  // 一時錯價(WS spike/API 錯)會令 posValue 跳出合理範圍——唔更新 min/max——
  // 防「永久污染」trade record 嘅 MAE/MFE(之前 SKHX -50% MAE 就係咁嚟)。
  if (posValue < 0 || posValue > margin * 3) return;
  if (pos.minValueReached === undefined || posValue < pos.minValueReached) {
    pos.minValueReached = posValue;
  }
  if (pos.maxValueReached === undefined || posValue > pos.maxValueReached) {
    pos.maxValueReached = posValue;
  }
}

/**
 * Compute the margin (capital at risk) for a position.
 * margin = notional / leverage = (entryPrice × quantity) / leverage
 */
/**
 * Scale down a new position's quantity to fit within the remaining margin budget.
 * Returns the scaled quantity, or 0 if no budget remains.
 */
