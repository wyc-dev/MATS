// Practice money follows the same rules as real money.
import { describe, expect, it } from 'vitest';
import { Books } from '../src/trading/books.ts';
import { PracticeTrades } from '../src/trading/practice-trades.ts';

const desk = () => {
  const books = new Books();
  const choices = { maxPortionPct: 0.3 };
  const trades = new PracticeTrades(books, () => choices);
  const open = (symbol: string, more: { sizePct?: number; leverage?: number; side?: 'buy' | 'sell' } = {}, stillWanted?: () => boolean) =>
    trades.open({ symbol, side: more.side ?? 'buy', price: 100, sizePct: more.sizePct ?? 0.1, leverage: more.leverage ?? 2, hours: [], why: 'w', wrongIf: 'x' }, stillWanted);
  return { books, choices, trades, open };
};

describe('a practice trade', () => {
  it('has the size the owner chose, a stop and a target', () => {
    const { books, open } = desk();
    expect(open('BTC')).toEqual({ success: true });
    expect(books.tradeIn('btc', 'paper')).toMatchObject({ quantity: 1, leverage: 2, stopLossPrice: 97.5, takeProfitPrice: 105, entryThesis: 'w', wrongIf: 'x' });
  });

  it('is not opened twice in the same market, and not when MATS was paused meanwhile', () => {
    const { books, open } = desk();
    open('btc');
    expect(open('BTC', { side: 'sell' })).toMatchObject({ success: false, error: expect.stringMatching(/already/) });
    expect(open('eth', {}, () => false)).toMatchObject({ success: false, error: expect.stringMatching(/^Paused/) });
    expect(books.openTrades('paper')).toHaveLength(1);
  });

  it('keeps all deposits together under the limit', () => {
    const { books, open } = desk();
    for (const symbol of ['a', 'b', 'c', 'd', 'e']) open(symbol, { sizePct: 0.2 });
    const deposits = books.openTrades('paper').reduce((sum, t) => sum + (t.quantity * t.averageEntryPrice) / t.leverage, 0);
    expect(deposits).toBeLessThanOrEqual(300.0001);
    expect(open('f', { sizePct: 0.2 })).toMatchObject({ success: false });
  });

  it('is not opened after a loss limit', () => {
    const { books, trades, open } = desk();
    open('btc', { sizePct: 0.6, leverage: 3 });
    trades.close('btc', 90, 'manual');
    expect(open('eth')).toEqual({ success: false, error: '[loss-limit] daily_loss' });
    books.clearLosses();
    expect(open('eth')).toEqual({ success: true });
  });

  it('moves its stop only towards the price', () => {
    const { books, trades, open } = desk();
    open('btc');
    expect(trades.moveStop('btc', 97)).toBe(false);
    expect(trades.moveStop('btc', 100.1)).toBe(true);
    expect(books.tradeIn('btc', 'paper')!.stopLossPrice).toBe(100.1);
    open('eth', { side: 'sell' });
    expect(trades.moveStop('eth', 103)).toBe(false);
    expect(trades.moveStop('eth', 99.9)).toBe(true);
  });
});
