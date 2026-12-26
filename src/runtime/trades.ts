// ─── One door for every trade ───
// Whether practice or real money: whoever opens, closes or moves a stop comes
// through here, and in each market only one at a time.

import type { TradeMode } from '../config/settings.ts';
import { normalizeSymbol } from '../data/symbols.ts';
import type { Books } from '../trading/books.ts';
import type { PracticeTrades } from '../trading/practice-trades.ts';
import type { RealTrades } from '../trading/real-trades.ts';
import type { CloseReason, Entry, Opened, Position } from '../trading/types.ts';
import { AsyncKeyedLock } from '../utils/concurrency.ts';

export class Trades {
  readonly books: Books;
  readonly real: RealTrades;
  readonly practice: PracticeTrades;
  /** The price of now; null when none has come for a while. */
  readonly livePrice: (symbol: string) => number | null;
  private readonly doors = new AsyncKeyedLock();

  constructor(books: Books, real: RealTrades, practice: PracticeTrades, livePrice: (symbol: string) => number | null) {
    this.books = books;
    this.real = real;
    this.practice = practice;
    this.livePrice = livePrice;
  }

  /** Which money is at work now. */
  get kind(): TradeMode {
    return this.real.getTradeMode();
  }

  running(): Position[] {
    return this.books.openTrades(this.kind);
  }

  /** `stillWanted` is asked again just before the order leaves. */
  open(entry: Entry, stillWanted: () => boolean): Promise<Opened> {
    return this.doors.run(normalizeSymbol(entry.symbol), async () => (this.kind === 'real' ? this.real.open(entry, stillWanted) : this.practice.open(entry, stillWanted)));
  }

  /** False when it is still open afterwards. */
  close(symbol: string, reason: CloseReason): Promise<boolean> {
    return this.doors.run(normalizeSymbol(symbol), async () => {
      if (this.kind === 'real') return this.real.close(symbol, reason);
      const trade = this.books.tradeIn(symbol, 'paper');
      return trade !== undefined && this.practice.close(symbol, this.livePrice(symbol) ?? trade.currentPrice, reason);
    });
  }

  /** Towards the price only. */
  moveStop(symbol: string, to: number): Promise<boolean> {
    return this.doors.run(normalizeSymbol(symbol), async () => (this.kind === 'real' ? this.real.moveStop(symbol, to) : this.practice.moveStop(symbol, to)));
  }
}
