// ─── Looking back ───
// The Assistant reviews every closed trade once. What it finds stands in the
// questions of the next looks, on the page and in the report of the day.

import { createLogger } from '../observability/logger.ts';
import type { Books } from '../trading/books.ts';
import type { TradeRecord } from '../trading/types.ts';
import { reviewTrade, type AskAssistant } from './assistant.ts';

const log = createLogger({ phase: 'reviews' });

const LOOKED_BACK_MS = 24 * 3_600_000;
/** In one go: a long pause may have left many. */
const MOST = 3;

/** A trade that was closed only because the exchange refused its stop says nothing about the market or the team. */
export const teaches = ({ closeReason }: Pick<TradeRecord, 'closeReason'>): boolean => closeReason !== 'no_stop';

export class Reviews {
  private readonly books: Books;
  private readonly ask: AskAssistant;
  private readonly language: () => string;
  private readonly written: () => void;
  private readonly running = new Map<string, Promise<string | null>>();

  constructor(books: Books, ask: AskAssistant, language: () => string, written: () => void) {
    this.books = books;
    this.ask = ask;
    this.language = language;
    this.written = written;
  }

  /** The review of this trade; null when the AI gave none. */
  of(trade: TradeRecord): Promise<string | null> {
    if (trade.postReview) return Promise.resolve(trade.postReview);
    if (!teaches(trade)) return Promise.resolve(null);
    const known = this.running.get(trade.id);
    if (known) return known;
    const review = this.write(trade).finally(() => this.running.delete(trade.id));
    this.running.set(trade.id, review);
    return review;
  }

  private async write(trade: TradeRecord): Promise<string | null> {
    try {
      const text = await reviewTrade(trade, this.language(), this.ask);
      this.books.review(trade.id, text);
      this.written();
      return text;
    } catch (err) {
      log.warn(`${trade.symbol}: the closed trade was not reviewed: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** Trades that ended while MATS was paused, or while the AI could not be reached. */
  async catchUp(kind: 'paper' | 'real', now = Date.now()): Promise<void> {
    const missing = this.books.closedTrades(kind).filter((t) => !t.postReview && teaches(t) && now - t.closedAt < LOOKED_BACK_MS);
    for (const trade of missing.slice(-MOST)) if ((await this.of(trade)) === null) return;
  }
}
