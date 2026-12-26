// ─── The books ───
// Every trade, open and closed. Practice money has an account of its own here;
// of real money the books keep a copy of the trades MATS opened on Hyperliquid.
// What a trade earned is always counted after everything it cost: both fees, the
// gap between buying and selling, and the hourly payments for holding it.

import { randomUUID } from 'node:crypto';
import { config } from '../config/index.ts';
import { splitBetween } from '../data/splits.ts';
import { normalizeSymbol } from '../data/symbols.ts';
import { createLogger } from '../observability/logger.ts';
import { depositOf, gainOf, safeLeverage } from './amounts.ts';
import { feeRateIn, feeRateOf, type ExchangeFill } from './fees.ts';
import { REAL_MONEY, type CloseReason, type OrderSide, type Position, type TradeRecord } from './types.ts';

const log = createLogger({ phase: 'books' });

/** How the file on the disk looks; the names are older than this module. */
export interface SavedBooks {
  balance: number;
  initialBalance: number;
  totalEquity: number;
  peakEquity?: number;
  dailyPnl?: number;
  dailyPnlResetDate?: string;
  /** Open and closed trades with practice money. */
  positions?: Position[];
  trades?: Array<Omit<TradeRecord, 'status'> & { status?: string }>;
  realPositions?: Position[];
  realTrades?: Array<Omit<TradeRecord, 'status'> & { status?: string }>;
}

export interface NewTrade {
  symbol: string;
  side: OrderSide;
  quantity: number;
  price: number;
  leverage: number;
  stops: { sl: number; tp: number };
  openedAt?: number;
  why?: string;
  wrongIf?: string;
}

/** What a trade costs beside the fees. */
export interface Costs {
  /** Between buying and selling in this market now, as a fraction. */
  gap(symbol: string): number;
  /** Paid for holding the trade until now, in dollars; negative when it was received. */
  held(trade: Position, until: number): number;
}
const NONE: Costs = { gap: () => 0, held: () => 0 };

type LossStop = { stop: 'fall' | 'daily_loss'; reason: string };

const CLOSED_KEPT = 1_000;
/** Two records of one real trade begin within this time of each other. */
const SAME_OPENING_MS = 60_000;

/** A sudden jump of more than this is only believed when it stays. */
const SUDDEN = 0.1;
const SAME_PRICE = 0.03;
const CONFIRM_AFTER_MS = 5_000;
/** One that looks like a split waits longer: the next round asks the exchange's history and puts the trade in today's shares. */
const SPLIT_SEEN_AFTER_MS = 15 * 60_000;

/** One wrong price would throw a trade out of the market: a jump must be seen twice, some seconds apart. */
export class JumpCheck {
  private readonly doubted = new Map<string, { price: number; since: number }>();

  believes(symbol: string, last: number, price: number, now = Date.now()): boolean {
    if (!(last > 0) || Math.abs(price / last - 1) <= SUDDEN) {
      this.doubted.delete(symbol);
      return true;
    }
    const before = this.doubted.get(symbol);
    if (!before || Math.abs(price / before.price - 1) > SAME_PRICE) {
      this.doubted.set(symbol, { price, since: now });
      return false;
    }
    if (now - before.since < (splitBetween(symbol, last, price) === 1 ? CONFIRM_AFTER_MS : SPLIT_SEEN_AFTER_MS)) return false;
    this.doubted.delete(symbol);
    return true;
  }
}

const PRICES = ['averageEntryPrice', 'currentPrice', 'stopLossPrice', 'takeProfitPrice', 'originalStopLossPrice', 'originalTakeProfitPrice', 'bestPrice', 'worstPrice'] as const;

/** The day of the loss limit changes at midnight in Hong Kong, as it always did. */
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Hong_Kong' });
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const better = (t: { side: OrderSide }, a: number, b: number) => (t.side === 'buy' ? Math.max(a, b) : Math.min(a, b));
const worse = (t: { side: OrderSide }, a: number, b: number) => (t.side === 'buy' ? Math.min(a, b) : Math.max(a, b));

/** Did the price reach the stop or the target? */
export function reached(t: Pick<Position, 'side' | 'stopLossPrice' | 'takeProfitPrice'>, price: number): 'sl_tp' | 'tp_hit' | null {
  const way = t.side === 'buy' ? 1 : -1;
  if (t.stopLossPrice && way * (price - t.stopLossPrice) <= 0) return 'sl_tp';
  if (t.takeProfitPrice && way * (price - t.takeProfitPrice) >= 0) return 'tp_hit';
  return null;
}

/** A trade from the disk, whatever version wrote it. Null when it says nothing usable. */
function readOpen(saved: Position & { maxValueReached?: number }, real: boolean): Position | null {
  if (!saved?.symbol || !(saved.quantity > 0) || !(saved.averageEntryPrice > 0) || (saved.side !== 'buy' && saved.side !== 'sell')) return null;
  const trade: Position = { ...saved, symbol: normalizeSymbol(saved.symbol), leverage: safeLeverage(saved.leverage), agentId: real ? REAL_MONEY : (saved.agentId ?? '') };
  const entry = trade.averageEntryPrice;
  if (!real) trade.entryFee ??= entry * trade.quantity * feeRateIn(trade.symbol);
  // Earlier versions kept the deposit plus the best gain instead of the best price.
  const gain = finite(saved.maxValueReached) ? Math.max(0, saved.maxValueReached - depositOf(trade)) / trade.quantity : 0;
  trade.bestPrice ??= better(trade, entry + (trade.side === 'buy' ? gain : -gain), trade.currentPrice || entry);
  trade.worstPrice ??= worse(trade, entry, trade.currentPrice || entry);
  return trade;
}

const readClosed = (saved: SavedBooks['trades']): TradeRecord[] =>
  (saved ?? []).filter((t) => t?.status !== 'open' && t?.symbol && finite(t.closedAt)).map((t) => ({ ...t, status: 'closed' as const }));

export class Books {
  private readonly start: number;
  private balance: number;
  /** The most the practice account was worth since the limit was last cleared. */
  private best: number;
  private day: { date: string; result: number };
  private readonly practice = new Map<string, Position>();
  private readonly real = new Map<string, Position>();
  private readonly practiceClosed: TradeRecord[];
  private readonly realClosed: TradeRecord[];
  private readonly jumps = { paper: new JumpCheck(), real: new JumpCheck() };
  private readonly costs: Costs;
  private tellClosed: (trade: TradeRecord) => void = () => undefined;

  constructor(saved: SavedBooks | null = null, costs: Costs = NONE) {
    this.costs = costs;
    this.start = saved?.initialBalance ?? config.paper.initialBalance;
    this.balance = saved?.balance ?? this.start;
    for (const [list, book, real] of [
      [saved?.positions, this.practice, false],
      [saved?.realPositions, this.real, true],
    ] as const) {
      for (const one of list ?? []) {
        // Earlier versions wrote real trades into both lists.
        const isReal = real || one?.agentId === REAL_MONEY;
        const trade = readOpen(one, isReal);
        if (trade) (isReal ? this.real : book).set(trade.symbol, trade);
      }
    }
    this.practiceClosed = readClosed(saved?.trades);
    this.realClosed = readClosed(saved?.realTrades);
    this.best = Math.max(saved?.peakEquity ?? 0, this.equity());
    this.day = { date: saved?.dailyPnlResetDate ?? today(), result: saved?.dailyPnl ?? 0 };
  }

  /** Called after every closing, whatever the reason. */
  onClosed(tell: (trade: TradeRecord) => void): void {
    this.tellClosed = tell;
  }

  // ─── Practice money ───

  /** What the practice account is worth: free money, deposits, and what the open trades have won or lost. */
  equity(): number {
    let sum = this.balance;
    for (const t of this.practice.values()) sum += depositOf(t) + gainOf(t, t.currentPrice);
    return sum;
  }

  account(): { start: number; balance: number; equity: number } {
    return { start: this.start, balance: this.balance, equity: this.equity() };
  }

  /** Why no new practice trade may be opened now; null when it may. */
  lossStop(): LossStop | null {
    const equity = this.equity();
    const fall = this.best > 0 ? 1 - equity / this.best : 0;
    if (fall >= config.limits.fallPct) return { stop: 'fall', reason: `fell ${(100 * fall).toFixed(1)}% from the best moment` };
    const lost = this.day.date === today() ? -this.day.result / equity : 0;
    return lost >= config.limits.dailyLossPct ? { stop: 'daily_loss', reason: `lost ${(100 * lost).toFixed(1)}% today` } : null;
  }

  /** The owner goes on after a loss limit: what was lost before no longer counts. */
  clearLosses(): void {
    this.best = this.equity();
    this.day = { date: today(), result: 0 };
  }

  open(trade: NewTrade): Position {
    if (!(trade.price > 0) || !(trade.quantity > 0) || !finite(trade.price * trade.quantity)) throw new Error(`Not a trade: ${trade.quantity} ${trade.symbol} at ${trade.price}`);
    const position = this.begin({ ...trade, price: this.dealt(trade.symbol, trade.side, trade.price) }, '');
    position.entryFee = position.averageEntryPrice * position.quantity * feeRateIn(position.symbol);
    this.balance -= depositOf(position) + position.entryFee;
    this.practice.set(position.symbol, position);
    this.value(position, position.currentPrice);
    log.info(`Practice trade opened: ${position.side} ${position.quantity.toFixed(6)} ${position.symbol} @ ${position.averageEntryPrice}`);
    return position;
  }

  /** Whoever buys pays a little more than the price, whoever sells gets a little less. */
  private dealt(symbol: string, side: OrderSide, price: number): number {
    return price * (1 + ((side === 'buy' ? 1 : -1) * this.costs.gap(symbol)) / 2);
  }

  /** Closes a practice trade at this price. */
  close(symbol: string, price: number, reason: CloseReason): TradeRecord | null {
    const trade = this.practice.get(normalizeSymbol(symbol));
    if (!trade || !(price > 0) || !finite(price)) return null;
    const at = this.dealt(trade.symbol, trade.side === 'buy' ? 'sell' : 'buy', price);
    const exitFee = at * trade.quantity * feeRateIn(trade.symbol);
    const held = this.costs.held(trade, Date.now());
    this.balance += depositOf(trade) + gainOf(trade, at) - exitFee - held;
    this.practice.delete(trade.symbol);
    const record = this.record(trade, at, (trade.entryFee ?? 0) + exitFee, held, reason);
    if (this.day.date !== today()) this.day = { date: today(), result: 0 };
    this.day.result += record.pnl;
    this.best = Math.max(this.best, this.equity());
    this.keep(this.practiceClosed, record);
    return record;
  }

  // ─── Real money ───

  /** A trade that is open on Hyperliquid. One in the same market must have been closed before. */
  addReal(trade: NewTrade): Position {
    const known = this.real.get(normalizeSymbol(trade.symbol));
    // The round has seen it on the exchange before the answer to its order was read: then it does not know yet why it was opened.
    if (known) return Object.assign(known, trade.why && { entryThesis: trade.why }, trade.wrongIf && { wrongIf: trade.wrongIf });
    const position = this.begin(trade, REAL_MONEY);
    this.real.set(position.symbol, position);
    return position;
  }

  /** Hyperliquid has closed it, by an order of MATS or without one. `fill` tells the price, the fee and the time of it: MATS may have been off. */
  closeReal(symbol: string, price: number, fill: ExchangeFill | undefined, reason: CloseReason): TradeRecord | null {
    const trade = this.real.get(normalizeSymbol(symbol));
    if (!trade) return null;
    this.real.delete(trade.symbol);
    // A part was closed before: the trade counts whole.
    if (fill?.size && fill.size > trade.quantity) trade.quantity = fill.size;
    const at = price > 0 && finite(price) ? price : trade.currentPrice;
    const fees = (trade.averageEntryPrice + at) * trade.quantity * (feeRateOf(fill) ?? feeRateIn(trade.symbol));
    const endedAt = fill?.endedAt ?? Date.now();
    const record = this.record(trade, at, fees, this.costs.held(trade, endedAt), reason, endedAt);
    // The exchange's list can be late: then the same trade is seen, and closed, a second time.
    const twice = this.realClosed.some((t) => t.symbol === record.symbol && t.side === record.side && Math.abs(t.openedAt - record.openedAt) < SAME_OPENING_MS);
    if (twice) return null;
    this.keep(this.realClosed, record);
    return record;
  }

  // ─── Both ───

  /** A new price. A practice trade that has reached its stop or its target ends; a real one is ended by the exchange. */
  price(symbol: string, price: number): void {
    const key = normalizeSymbol(symbol);
    if (!(price > 0) || !finite(price)) return;
    const real = this.real.get(key);
    if (real && this.jumps.real.believes(key, real.currentPrice, price)) this.value(real, price);
    const trade = this.practice.get(key);
    if (!trade || !this.jumps.paper.believes(key, trade.currentPrice, price)) return;
    this.value(trade, price);
    const end = reached(trade, price);
    if (end) this.close(key, price, end);
    else this.best = Math.max(this.best, this.equity());
  }

  /** False while a price and the trades in its market count in different shares. */
  fits(symbol: string, price: number): boolean {
    const key = normalizeSymbol(symbol);
    return [this.practice.get(key), this.real.get(key)].every((t) => !t || splitBetween(key, t.currentPrice, price) === 1);
  }

  /** A company has split its shares: the trade is worth as much as before, in other shares. `factor` is the new price of what cost 1. */
  split(symbol: string, kind: 'paper' | 'real', factor: number): void {
    const trade = this.tradeIn(symbol, kind);
    if (!trade || factor === 1) return;
    trade.quantity /= factor;
    for (const price of PRICES) if (trade[price] !== undefined) trade[price] *= factor;
    log.warn(`${trade.symbol}: its company has split the shares; the trade now counts ${trade.quantity.toFixed(6)} at ${trade.averageEntryPrice}`);
  }

  openTrades(kind: 'paper' | 'real'): Position[] {
    return [...(kind === 'real' ? this.real : this.practice).values()];
  }

  closedTrades(kind: 'paper' | 'real'): readonly TradeRecord[] {
    return kind === 'real' ? this.realClosed : this.practiceClosed;
  }

  tradeIn(symbol: string, kind: 'paper' | 'real'): Position | undefined {
    return (kind === 'real' ? this.real : this.practice).get(normalizeSymbol(symbol));
  }

  /** What the leader said about an open trade. The reason it was opened for is never written over. */
  say(symbol: string, kind: 'paper' | 'real', words: Pick<Position, 'holdReason' | 'exitThesis'>): void {
    const trade = this.tradeIn(symbol, kind);
    if (trade) Object.assign(trade, words);
  }

  review(id: string, text: string): boolean {
    const trade = [...this.realClosed, ...this.practiceClosed].find((t) => t.id === id);
    if (trade) trade.postReview = text;
    return trade !== undefined;
  }

  /** Takes a closed trade off the list. */
  forget(id: string): boolean {
    for (const list of [this.practiceClosed, this.realClosed]) {
      const at = list.findIndex((t) => t.id === id);
      if (at >= 0) return list.splice(at, 1).length > 0;
    }
    return false;
  }

  /** The practice account begins anew: its first money, no trades. */
  startOver(): void {
    this.practice.clear();
    this.practiceClosed.length = 0;
    this.balance = this.start;
    this.clearLosses();
  }

  /** Older versions can read this too. */
  snapshot(): SavedBooks & Record<string, unknown> {
    const { start, balance, equity } = this.account();
    const won = this.practiceClosed.filter((t) => t.pnl >= 0).length;
    return {
      version: 1,
      balance,
      initialBalance: start,
      totalEquity: equity,
      totalPnl: equity - start,
      totalPnlPct: equity / start - 1,
      peakEquity: this.best,
      currentDrawdownPct: this.best > 0 ? 1 - equity / this.best : 0,
      dailyPnl: this.day.result,
      dailyPnlResetDate: this.day.date,
      tradeCount: this.practiceClosed.length,
      winCount: won,
      lossCount: this.practiceClosed.length - won,
      lastUpdated: Date.now(),
      positions: this.openTrades('paper'),
      trades: this.practiceClosed,
      realPositions: this.openTrades('real'),
      realTrades: this.realClosed,
    };
  }

  private begin({ symbol, side, quantity, price, leverage, stops, openedAt = Date.now(), why, wrongIf }: NewTrade, agentId: string): Position {
    return {
      id: randomUUID(),
      symbol: normalizeSymbol(symbol),
      side,
      quantity,
      averageEntryPrice: price,
      currentPrice: price,
      unrealizedPnl: 0,
      unrealizedPnlPct: 0,
      stopLossPrice: stops.sl,
      takeProfitPrice: stops.tp,
      originalStopLossPrice: stops.sl,
      originalTakeProfitPrice: stops.tp,
      leverage: safeLeverage(leverage),
      openedAt,
      updatedAt: Date.now(),
      agentId,
      bestPrice: price,
      worstPrice: price,
      ...(why && { entryThesis: why }),
      ...(wrongIf && { wrongIf }),
    };
  }

  private value(trade: Position, price: number): void {
    trade.currentPrice = price;
    trade.unrealizedPnl = gainOf(trade, price) - (trade.entryFee ?? 0);
    trade.unrealizedPnlPct = trade.unrealizedPnl / depositOf(trade);
    trade.bestPrice = better(trade, trade.bestPrice ?? trade.averageEntryPrice, price);
    trade.worstPrice = worse(trade, trade.worstPrice ?? trade.averageEntryPrice, price);
    trade.updatedAt = Date.now();
  }

  private record(t: Position, exitPrice: number, fees: number, held: number, closeReason: CloseReason, closedAt = Date.now()): TradeRecord {
    const pnl = gainOf(t, exitPrice) - fees - held;
    log.info(`Trade closed (${closeReason}): ${t.side} ${t.symbol} @ ${exitPrice}, ${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} dollars after all costs`);
    return {
      id: randomUUID(),
      symbol: t.symbol,
      side: t.side,
      entryPrice: t.averageEntryPrice,
      exitPrice,
      quantity: t.quantity,
      leverage: t.leverage,
      investment: depositOf(t),
      pnl,
      pnlPct: pnl / depositOf(t),
      fees,
      held,
      openedAt: t.openedAt,
      closedAt,
      agentId: t.agentId,
      status: 'closed',
      closeReason,
      ...(t.entryThesis && { entryThesis: t.entryThesis }),
      ...(t.wrongIf && { wrongIf: t.wrongIf }),
      ...(t.exitThesis && { exitThesis: t.exitThesis }),
      bestPrice: better(t, t.bestPrice ?? t.averageEntryPrice, exitPrice),
      worstPrice: worse(t, t.worstPrice ?? t.averageEntryPrice, exitPrice),
      originalStopLossPrice: t.originalStopLossPrice,
      finalStopLossPrice: t.stopLossPrice,
      finalTakeProfitPrice: t.takeProfitPrice,
    };
  }

  private keep(list: TradeRecord[], record: TradeRecord): void {
    list.push(record);
    if (list.length > CLOSED_KEPT) list.splice(0, list.length - CLOSED_KEPT);
    this.tellClosed(record);
  }
}
