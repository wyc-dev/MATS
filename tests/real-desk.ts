// Real trading of MATS in front of the small Hyperliquid of these tests. Load it after `vi.resetModules()`.
import { vi } from 'vitest';
import type { SavedBooks } from '../src/trading/books.ts';
import type { Guard } from '../src/trading/real-trades.ts';

export const KEY = `0x${'0'.repeat(63)}1`; // a published test value that belongs to nobody
export const ACCOUNT = `0x${'ab'.repeat(20)}`;

export async function desk(guard: Guard | null = null, saved: SavedBooks | null = null) {
  const { Books } = await import('../src/trading/books.ts');
  const { RealTrades } = await import('../src/trading/real-trades.ts');
  const books = new Books(saved);
  const choices = { tradeMode: 'real' as 'real' | 'paper', maxPortionPct: 0.5 };
  const trades = new RealTrades(books, () => choices, { walletAddress: ACCOUNT, privateKey: KEY }, guard);
  const engine = trades.engine!;
  const open = (symbol: string, price: number, more: { share?: number; leverage?: number; side?: 'buy' | 'sell' } = {}, stillWanted?: () => boolean) =>
    trades.open({ symbol, side: more.side ?? 'buy', price, sizePct: more.share ?? 0.2, leverage: more.leverage ?? 2, hours: [], why: 't' }, stillWanted);
  const later = (seconds = 60) => {
    vi.setSystemTime(Date.now() + seconds * 1_000);
    if (seconds > 10) engine.clearCaches();
  };
  /** What every round does before the team thinks: look what is open, put missing stops back. */
  const round = async () => {
    later();
    await trades.sync();
    await trades.syncStops();
  };
  const held = (symbol: string) => books.tradeIn(symbol, 'real');
  const closed = () => books.closedTrades('real');
  return { books, choices, trades, engine, open, later, round, held, closed };
}
