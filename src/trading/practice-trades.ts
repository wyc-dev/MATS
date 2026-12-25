// ─── Trades with practice money ───
// The same amounts, stops, fees and limits as with real money, so that practice
// shows what real money would have done. Stops and targets work with every new
// price: see Books.price.

import { candleCache } from '../data/candle-cache.ts';
import type { Choices } from '../config/settings.ts';
import { createLogger } from '../observability/logger.ts';
import { depositOf, leverageWithin, orderSize } from './amounts.ts';
import type { Books } from './books.ts';
import { feeRateIn } from './fees.ts';
import { firstStops, FURTHEST } from './first-stops.ts';
import { PAUSED_BEFORE_ORDER, type CloseReason, type Entry, type Opened } from './types.ts';

const log = createLogger({ phase: 'practice' });

/** The most Hyperliquid lends in any market. */
const MOST = 40;

export class PracticeTrades {
  private readonly books: Books;
  private readonly choices: () => Pick<Choices, 'maxPortionPct'>;

  constructor(books: Books, choices: () => Pick<Choices, 'maxPortionPct'>) {
    this.books = books;
    this.choices = choices;
  }

  async open(entry: Entry, stillWanted: () => boolean = () => true): Promise<Opened> {
    const hours = await candleCache.getCandles(entry.symbol, '1h', 100);
    const refused = stillWanted() ? this.openNow(entry, hours) : PAUSED_BEFORE_ORDER;
    if (refused === null) return { success: true };
    log.warn(`${entry.side} ${entry.symbol} was not opened: ${refused}`);
    return { success: false, error: refused };
  }

  private openNow(entry: Entry, hours: Parameters<typeof firstStops>[2]): string | null {
    const { symbol, side, price, sizePct, why, wrongIf } = entry;
    if (this.books.tradeIn(symbol, 'paper')) return `MATS already has a trade in ${symbol}`;
    const limit = this.books.lossStop();
    if (limit) return `[loss-limit] ${limit.stop}`;
    const leverage = leverageWithin(entry.leverage, { most: MOST, feeRate: feeRateIn(symbol) }, FURTHEST) ?? 1;
    const { equity, balance } = this.books.account();
    const deposits = this.books.openTrades('paper').reduce((sum, t) => sum + depositOf(t), 0);
    const size = orderSize({ equity, sizePct, price, leverage, deposits, maxPortionPct: this.choices().maxPortionPct });
    if ('error' in size) return size.error;
    if ((size.quantity * price) / leverage > balance) return `Insufficient balance: $${balance.toFixed(2)} are left`;
    this.books.open({ symbol, side, price, leverage, quantity: size.quantity, stops: firstStops(side, price, hours), why, wrongIf });
    return null;
  }

  close(symbol: string, price: number, reason: CloseReason): boolean {
    return this.books.close(symbol, price, reason) !== null;
  }

  /** Towards the price only. */
  moveStop(symbol: string, to: number): boolean {
    const trade = this.books.tradeIn(symbol, 'paper');
    if (!trade || !(to > 0)) return false;
    if (trade.stopLossPrice && (trade.side === 'buy' ? to <= trade.stopLossPrice : to >= trade.stopLossPrice)) return false;
    trade.stopLossPrice = to;
    return true;
  }
}
