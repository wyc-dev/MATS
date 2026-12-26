// ─── Trades with real money ───
// Everything between a decision and the exchange. Four rules hold here whatever
// anybody decides:
//   - a trade without a stop on the exchange is closed again at once;
//   - trades the owner opened by hand are never touched;
//   - in doubt no order is sent: no balance, no answer, an old trade still open;
//   - after a loss limit nothing new is opened, closing is always possible.

import { candleCache } from '../data/candle-cache.ts';
import { splitBetween } from '../data/splits.ts';
import { normalizeSymbol } from '../data/symbols.ts';
import type { Choices } from '../config/settings.ts';
import { createLogger } from '../observability/logger.ts';
import { AsyncMutex } from '../utils/concurrency.ts';
import { depositOf, orderSize } from './amounts.ts';
import { reached, type Books } from './books.ts';
import { firstStops } from './first-stops.ts';
import { HyperliquidEngine, type JustOpened } from './hyperliquid-engine.ts';
import { type AccountBalance, type CloseReason, type Entry, type ExchangeClosing, type Opened, type OrderSide, type Position, type TradeRecord } from './types.ts';

const log = createLogger({ phase: 'real-trades' });

/** A trade that is gone without a word in the account's history is booked after this time. */
const NO_HISTORY_MS = 3_600_000;
/** After a refused stop MATS stays out of the market for a day. When a second one does the same, the fault is not the market's: then out of all. */
const NO_STOP_PAUSE_MS = 24 * 3_600_000;
/** The stop waits on the exchange. If the trade is still open this long after its price, MATS closes it itself. */
const BEYOND_MS = 15_000;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const say = (err: unknown) => (err instanceof Error ? err.message : String(err));
const differs = (a: number, b: number) => Math.abs(a - b) > Math.abs(b) * 1e-6;

export interface Account {
  walletAddress: string;
  privateKey: string;
}

/** Null when a new trade may be opened; see real-money-guard.ts. */
export interface Guard {
  check(account: string, equity: number): Promise<string | null>;
}

type Stops = { sl?: number; tp?: number };

export class RealTrades {
  /** Null without a connected account. */
  engine: HyperliquidEngine | null;
  /** What Hyperliquid said last about the account; null as long as it has said nothing. */
  lastBalance: AccountBalance | null = null;
  private readonly books: Books;
  private readonly choices: () => Pick<Choices, 'tradeMode' | 'maxPortionPct'>;
  private readonly guard: Guard | null;
  private account: Account;
  /** One after the other, so that each order sees what the last one has left of the money. */
  private readonly oneOrder = new AsyncMutex();
  /** The round and the rule that moves a stop never look after the stops at the same time: the older wish could win. */
  private readonly oneCheck = new AsyncMutex();
  /** When the exchange has refused a stop, by market. */
  private readonly refusedAt = new Map<string, number>();
  // What is remembered about an open trade goes with it: the next one in the same market knows nothing of it.
  private readonly goneSince = new WeakMap<Position, number>();
  private readonly beyondSince = new WeakMap<Position, number>();
  /** Stops and targets the exchange has not taken yet. */
  private readonly waiting = new WeakMap<Position, Stops>();
  /** Trades whose stop the owner has set by hand on Hyperliquid's page. */
  private readonly ownersStop = new WeakSet<Position>();
  private usersTrades: ReadonlyArray<{ symbol: string; side: OrderSide }> = [];

  constructor(books: Books, choices: () => Pick<Choices, 'tradeMode' | 'maxPortionPct'>, account: Account, guard: Guard | null = null) {
    this.books = books;
    this.choices = choices;
    this.guard = guard;
    this.account = { walletAddress: '', privateKey: '' };
    this.engine = null;
    this.connect(account);
  }

  // ─── The account ───

  getHyperliquidAccount(): Account {
    return this.account;
  }

  setHyperliquidAccount(walletAddress: string, privateKey: string): void {
    const same = walletAddress.toLowerCase() === this.account.walletAddress.toLowerCase();
    if (this.getTradeMode() === 'real' && !same) throw new Error('Cannot change the account while real trading is on');
    this.connect({ walletAddress, privateKey });
  }

  private connect({ walletAddress, privateKey }: Account): void {
    this.account = { walletAddress: walletAddress.trim(), privateKey: privateKey.trim() };
    const complete = this.account.walletAddress && this.account.privateKey;
    this.engine = complete ? new HyperliquidEngine(this.account.walletAddress, this.account.privateKey) : null;
    this.lastBalance = null;
  }

  getTradeMode(): Choices['tradeMode'] {
    return this.choices().tradeMode;
  }

  private get active(): HyperliquidEngine | null {
    return this.getTradeMode() === 'real' ? this.engine : null;
  }

  /** Real money may not be put to work, or taken off it, while an order is on its way. */
  betweenOrders<T>(work: () => T): Promise<T> {
    return this.oneOrder.runExclusive(async () => work());
  }

  hasRealTrades(): boolean {
    return this.books.openTrades('real').length > 0;
  }

  async getBalance(): Promise<AccountBalance> {
    const balance = await this.engine?.getBalance();
    if (!balance || !Number.isFinite(balance.total)) throw new Error('The real account balance could not be read');
    return (this.lastBalance = balance);
  }

  // ─── What is open ───

  /** The owner's own trades, as last seen. */
  getUsersTrades(): ReadonlyArray<{ symbol: string; side: OrderSide }> {
    return this.usersTrades;
  }

  /** Where the exchange has refused a stop within the last day. After a restart the books still know it. */
  marketsWithoutStop(now = Date.now()): string[] {
    const booked = this.books.closedTrades('real').flatMap((t) => (t.closeReason === 'no_stop' ? [[t.symbol, t.closedAt] as const] : []));
    return [...new Set([...booked, ...this.refusedAt].flatMap(([symbol, at]) => (now - at < NO_STOP_PAUSE_MS ? [symbol] : [])))];
  }

  /** The trades of MATS that are open on Hyperliquid now. Throws when it does not answer. */
  async getPositions(): Promise<Position[]> {
    return this.engine ? this.openTrades(this.engine) : [];
  }

  /**
   * The mark on the order that began it tells. Without one, as in trades of version 2, or when the account's history
   * does not answer, it must be the very trade that is in the books: the owner may have opened one of their own where
   * the one of MATS has just ended.
   */
  private isOurs({ symbol, side, averageEntryPrice, openedByMats }: Position): boolean {
    if (openedByMats) return true;
    const copy = this.books.tradeIn(symbol, 'real');
    if (copy?.side !== side) return false;
    return !differs(copy.averageEntryPrice, averageEntryPrice) || (openedByMats === undefined && splitBetween(symbol, copy.averageEntryPrice, averageEntryPrice) !== 1);
  }

  private async openTrades(engine: HyperliquidEngine): Promise<Position[]> {
    const all = await engine.getPositions();
    const ours = all.filter((p) => this.isOurs(p));
    this.usersTrades = all.filter((p) => !ours.includes(p)).map(({ symbol, side }) => ({ symbol: normalizeSymbol(symbol), side }));
    return ours;
  }

  /** The exchange's list can still show a trade that has just ended: looked at three times, a second apart. */
  private async stillOpenIn(engine: HyperliquidEngine, symbol: string): Promise<Position | null> {
    let open = await engine.positionIn(symbol);
    for (let i = 0; open && i < 2; i++) {
      await wait(1_000);
      open = await engine.positionIn(symbol);
    }
    return open;
  }

  // ─── Opening ───

  /** `stillWanted` is asked again as the last thing before the order leaves. */
  open(entry: Entry, stillWanted: () => boolean = () => true): Promise<Opened> {
    return this.oneOrder.runExclusive(async () => {
      const answer = await this.openAlone(entry, stillWanted).catch((err: unknown): Opened => ({ success: false, error: say(err) }));
      if (!answer.success) log.warn(`${entry.side} ${entry.symbol} was not opened: ${answer.error}`);
      return answer;
    });
  }

  private async openAlone(entry: Entry, stillWanted: () => boolean): Promise<Opened> {
    const { symbol, side, price } = entry;
    const no = (error: string): Opened => ({ success: false, error });
    const engine = this.active;
    if (!engine) return no('Real trading is off');
    if (this.books.tradeIn(symbol, 'real')) return no(`MATS already has a trade in ${symbol}`);
    if (!(price > 0) || !Number.isFinite(price)) return no('No price is known');
    const balance = await this.getBalance().catch(() => null);
    if (!balance) return no('Could not read the real account balance — no order was sent');
    let open: Position | null;
    let running: Position[];
    try {
      open = await this.stillOpenIn(engine, symbol);
      running = await this.openTrades(engine);
    } catch (err) {
      return no(`Could not read the open trades — no order was sent (${say(err)})`);
    }
    if (open) {
      return this.isOurs(open)
        ? no(`${symbol} is still open on Hyperliquid — no second order was sent`)
        : no(`[own-trade] ${symbol}: you have a trade of your own here, MATS leaves this market alone`);
    }
    const key = normalizeSymbol(symbol);
    const without = this.marketsWithoutStop();
    if (without.includes(key) || without.length > 1) return no(`[no-stop] ${symbol}: the exchange has refused the stop-loss of ${without.join(', ')}, so MATS stays out for a day`);
    const stop = await this.guard?.check(this.account.walletAddress, balance.total);
    if (stop) return no(`[loss-limit] ${stop}`);

    const leverage = await engine.leverageFor(symbol, entry.leverage).catch(() => null);
    if (leverage === null) return no(`${symbol}: the exchange did not say how much may be borrowed here, or would close the trade before its stop — no order was sent`);
    // As the exchange counts them: a trade whose answer was lost is not in the books yet.
    const deposits = new Map([...this.books.openTrades('real'), ...running].map((t) => [normalizeSymbol(t.symbol), depositOf(t)]));
    const size = orderSize({ equity: balance.total, sizePct: entry.sizePct, price, leverage, deposits: [...deposits.values()].reduce((sum, d) => sum + d, 0), maxPortionPct: this.choices().maxPortionPct });
    if ('error' in size) return no(size.error);
    const answer = await engine.placeOrder({ symbol, side, quantity: size.quantity, price, leverage }, stillWanted);
    if (!answer.success) return no(answer.error ?? 'Hyperliquid gave no reason');

    // From here on there is a trade, and it must have its stop.
    const filled = answer.filled ?? { size: size.quantity, price };
    const seen = await engine.getPositions().then((all) => all.find((p) => normalizeSymbol(p.symbol) === key)).catch(() => undefined);
    const at = seen?.averageEntryPrice ?? filled.price;
    const stops = firstStops(side, at, entry.hours);
    const trade = this.books.addReal({
      symbol, side, stops,
      quantity: filled.size,
      price: at,
      leverage: seen?.leverage ?? leverage,
      openedAt: seen?.openedAt ?? Date.now(),
      why: entry.why,
      wrongIf: entry.wrongIf,
    });
    const justOpened: JustOpened = { side, quantity: filled.size, averageEntryPrice: at };
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await wait(1_000);
      if (await engine.setStops(symbol, stops, justOpened)) return { success: true };
    }
    this.waiting.set(trade, stops);
    this.refusedAt.set(key, Date.now());
    if (!(await engine.closePosition(symbol, justOpened))) {
      log.error(`${symbol} IS OPEN ON HYPERLIQUID WITHOUT A STOP, and could not be closed. MATS watches the price and tries again.`);
      return { success: true };
    }
    await this.bookEnded(engine, trade, 'no_stop');
    return no(`[no-stop] ${symbol}: the exchange refused the stop-loss, so the trade was closed again`);
  }

  // ─── Closing ───

  /** False when it is still open afterwards, or when it is not a trade of MATS. */
  async close(symbol: string, reason: CloseReason): Promise<boolean> {
    const engine = this.active;
    if (!engine) return false;
    try {
      const open = await engine.positionIn(symbol);
      if (open && !this.isOurs(open)) {
        log.warn(`${symbol}: the open trade belongs to the owner, it is not closed`);
        return false;
      }
    } catch (err) {
      log.warn(`${symbol} is not closed yet: ${say(err)}`);
      return false;
    }
    if (!(await engine.closePosition(symbol))) return false;
    const trade = this.books.tradeIn(symbol, 'real');
    if (!trade) return true;
    const sentAt = Date.now() - 10_000; // for a clock that is not exact
    const justSold = (c: ExchangeClosing | undefined) => c !== undefined && c.endedAt >= sentAt;
    let closing = await engine.closingOf(trade, trade.openedAt);
    for (let i = 0; i < 2 && !justSold(closing); i++) {
      await wait(500);
      closing = await engine.closingOf(trade, trade.openedAt);
    }
    engine.clearCaches();
    // Its stop may have been faster.
    const why = closing && !justSold(closing) ? ((await engine.whyClosed(closing)) ?? 'exchange_closed') : reason;
    this.book(trade, closing, why);
    return true;
  }

  private book(trade: Position, closing: ExchangeClosing | undefined, reason: CloseReason): TradeRecord | null {
    if (closing) this.splitBefore(trade, closing);
    return this.books.closeReal(trade.symbol, closing?.price ?? trade.currentPrice, closing, reason);
  }

  /** The shares were split after the last round: the closing is told in new ones. Then the price and the number of shares show the same factor. */
  private splitBefore({ symbol, currentPrice, quantity }: Position, closing: ExchangeClosing): void {
    const factor = splitBetween(symbol, currentPrice, closing.price);
    if (factor !== 1 && Math.abs((closing.size / quantity) * factor - 1) < 0.1) this.books.split(symbol, 'real', factor);
  }

  /** The trade is no longer among the open ones. Without a word in the history it is looked for again for an hour. */
  private async bookEnded(engine: HyperliquidEngine, trade: Position, reason?: CloseReason): Promise<void> {
    const closing = await engine.closingOf(trade, trade.openedAt);
    const since = this.goneSince.get(trade) ?? Date.now();
    if (!closing && Date.now() - since < NO_HISTORY_MS) {
      this.goneSince.set(trade, since);
      log.warn(`${trade.symbol} is no longer open, but the history does not tell how it ended; MATS looks again`);
      return;
    }
    this.book(trade, closing, reason ?? (closing && (await engine.whyClosed(closing))) ?? 'exchange_closed');
  }

  // ─── Every round ───

  /** Brings the books in agreement with the exchange. */
  async sync(): Promise<void> {
    const engine = this.active;
    if (!engine) return;
    try {
      const open = new Map((await this.openTrades(engine)).map((p) => [normalizeSymbol(p.symbol), p]));
      // The owner may have gone back to practice money in the meantime.
      if (this.active !== engine) return;
      // One in the other direction is another trade: the first has ended.
      for (const trade of this.books.openTrades('real')) if (open.get(trade.symbol)?.side !== trade.side) await this.bookEnded(engine, trade);
      for (const [key, now] of open) {
        const trade = this.books.tradeIn(key, 'real') ?? (await this.found(engine, now));
        if (trade.side !== now.side) continue; // until it is known how that one ended
        this.goneSince.delete(trade);
        const { quantity, averageEntryPrice, leverage } = now;
        // Its stops are only known here: after a split they follow the entry.
        const factor = splitBetween(key, trade.averageEntryPrice, averageEntryPrice);
        if (factor !== 1) this.waiting.delete(trade);
        this.books.split(key, 'real', factor);
        Object.assign(trade, { quantity, averageEntryPrice, leverage });
        this.books.price(key, now.currentPrice);
      }
    } catch (err) {
      log.warn(`The open trades could not be compared with Hyperliquid: ${say(err)}`);
    }
  }

  /** A trade of MATS that is not in the books: the answer to its order was lost, or this is a new installation. */
  private async found(engine: HyperliquidEngine, { symbol, side, quantity, averageEntryPrice: price, leverage, openedAt }: Position): Promise<Position> {
    const first = firstStops(side, price, await candleCache.getCandles(symbol, '1h', 100));
    const orders = await engine.getOpenOrders(symbol).catch(() => []);
    const placed = (kind: 'sl' | 'tp') => Number(orders.find((o) => normalizeSymbol(o.coin) === normalizeSymbol(symbol) && o.side === (side === 'buy' ? 'A' : 'B') && o.tpsl === kind)?.triggerPx) || undefined;
    log.info(`Found an open trade of MATS on Hyperliquid: ${side} ${quantity} ${symbol} @ ${price}`);
    return this.books.addReal({ symbol, side, quantity, price, leverage, openedAt, stops: { sl: placed('sl') ?? first.sl, tp: placed('tp') ?? first.tp } });
  }

  /** Every open trade of MATS has its stop and its target on the exchange. What the owner set there counts. */
  syncStops(): Promise<void> {
    return this.oneCheck.runExclusive(async () => {
      const engine = this.active;
      if (!engine || !this.hasRealTrades()) return;
      try {
        const orders = await engine.getOpenOrders();
        const open = new Map((await this.openTrades(engine)).map((p) => [normalizeSymbol(p.symbol), p]));
        for (const trade of this.books.openTrades('real')) {
          const now = open.get(trade.symbol);
          if (!now || now.side !== trade.side) continue; // the next comparison tells
          // While the others were looked after it may have ended.
          if (this.books.tradeIn(trade.symbol, 'real') !== trade) continue;
          const owners = engine.ownersStops(orders, now);
          if (owners.sl) this.ownersStop.add(trade);
          else this.ownersStop.delete(trade);
          const later = this.waiting.get(trade);
          const sl = owners.sl ?? later?.sl ?? trade.stopLossPrice;
          const tp = owners.tp ?? later?.tp ?? trade.takeProfitPrice;
          if (!sl && !tp) continue;
          if (!(await engine.setStops(trade.symbol, { sl, tp }))) {
            this.waiting.set(trade, { sl, tp });
            continue;
          }
          this.waiting.delete(trade);
          if (sl) trade.stopLossPrice = sl;
          if (tp) trade.takeProfitPrice = tp;
        }
      } catch (err) {
        log.warn(`The stops could not be compared with Hyperliquid: ${say(err)}`);
      }
    });
  }

  /** Moves the stop of a trade of MATS towards the price. Away from it, to a larger risk, is not possible. */
  async moveStop(symbol: string, to: number): Promise<boolean> {
    const engine = this.active;
    const trade = this.books.tradeIn(symbol, 'real');
    if (!engine || !trade || !(to > 0)) return false;
    const now = this.waiting.get(trade)?.sl ?? trade.stopLossPrice;
    if (now && (trade.side === 'buy' ? to <= now : to >= now)) return false;
    // The owner's own stop stays where the owner has put it.
    if (this.ownersStop.has(trade)) return false;
    this.waiting.set(trade, { sl: to, tp: trade.takeProfitPrice });
    // The price has just run. With the one remembered from some seconds ago the new stop would seem to lie beyond it.
    engine.clearCaches();
    await this.syncStops();
    return trade.stopLossPrice === to;
  }

  /** With every new price: the second net under the stop, should the exchange not have it or not act on it. */
  async watch(symbol: string, price: number): Promise<void> {
    const trade = this.books.tradeIn(symbol, 'real');
    if (!trade) return;
    const end = reached(trade, price);
    if (!end) {
      this.beyondSince.delete(trade);
      return;
    }
    const since = this.beyondSince.get(trade) ?? Date.now();
    this.beyondSince.set(trade, since);
    if (Date.now() - since < BEYOND_MS) return;
    this.beyondSince.set(trade, Date.now());
    log.warn(`${trade.symbol}: the price has passed the ${end === 'sl_tp' ? 'stop' : 'target'}, but the trade is still open; MATS closes it`);
    await this.close(trade.symbol, end);
  }
}
