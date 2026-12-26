// What a trade earned, counted the same way for practice and for real money.
import { describe, expect, it } from 'vitest';
import { Books, JumpCheck, type Costs, type NewTrade } from '../src/trading/books.ts';
import { REAL_MONEY } from '../src/trading/types.ts';

const FEE = 0.00045;
const trade = (more: Partial<NewTrade> = {}): NewTrade => ({ symbol: 'BTC', side: 'buy', quantity: 1, price: 100, leverage: 5, stops: { sl: 50, tp: 200 }, ...more });

describe('the practice account', () => {
  it.each([
    ['a long trade that wins', { side: 'buy', quantity: 10, leverage: 1 }, 110, 100],
    ['a long trade that loses', { side: 'buy', quantity: 10, leverage: 1 }, 95, -50],
    ['a short trade that wins', { side: 'sell', quantity: 10, leverage: 1 }, 90, 100],
    ['a trade with borrowed money', { side: 'buy', quantity: 10, leverage: 10 }, 105, 50],
  ] as const)('holds what it held before and the result of %s', (_, more, exit, raw) => {
    const books = new Books();
    const { start } = books.account();
    books.open(trade(more));
    expect(books.account().balance).toBeCloseTo(start - (100 * more.quantity) / more.leverage - FEE * 100 * more.quantity, 9);
    const closed = books.close('btc', exit, 'manual')!;
    expect(closed.pnl).toBeCloseTo(raw - FEE * (100 + exit) * more.quantity, 9);
    expect(closed.fees).toBeCloseTo(FEE * (100 + exit) * more.quantity, 9);
    expect(closed.pnlPct).toBeCloseTo(closed.pnl / ((100 * more.quantity) / more.leverage), 9);
    expect(books.account().balance).toBeCloseTo(start + closed.pnl, 9);
    expect(books.account().equity).toBeCloseTo(start + closed.pnl, 9);
  });

  it('adds up over several trades', () => {
    const books = new Books();
    const results = ([['btc', 'buy', 100, 110, 5, 1], ['eth', 'buy', 50, 48, 20, 2], ['sol', 'sell', 200, 190, 3, 1], ['btc', 'buy', 105, 95, 8, 5]] as const).map(
      ([symbol, side, price, exit, quantity, leverage]) => {
        books.open(trade({ symbol, side, price, quantity, leverage, stops: { sl: side === 'buy' ? 1 : 999, tp: side === 'buy' ? 999 : 1 } }));
        return books.close(symbol, exit, 'manual')!.pnl;
      },
    );
    expect(books.account().balance).toBeCloseTo(1000 + results.reduce((sum, x) => sum + x, 0), 9);
  });

  it('is worth what is left when everything is closed now, the opening fee taken off once', () => {
    const books = new Books();
    books.open(trade());
    expect(books.account().equity).toBeCloseTo(1000 - 100 * FEE, 9);
    expect(books.tradeIn('btc', 'paper')!.unrealizedPnl).toBeCloseTo(-100 * FEE, 9);
    books.price('BTC', 105);
    expect(books.account().equity).toBeCloseTo(1005 - 100 * FEE, 9);
  });

  it('pays the gap between buying and selling and the hourly payments, as real money does', () => {
    const costs: Costs = { gap: () => 0.002, held: (t, until) => (until > t.openedAt - 1 ? 0.5 : 0) };
    const books = new Books(null, costs);
    expect(books.open(trade()).averageEntryPrice).toBeCloseTo(100.1, 9);
    const closed = books.close('btc', 100, 'manual')!;
    expect(closed.exitPrice).toBeCloseTo(99.9, 9);
    expect(closed.held).toBe(0.5);
    expect(closed.pnl).toBeCloseTo(-0.2 - 200 * FEE - 0.5, 9);
    expect(books.account().balance).toBeCloseTo(1000 + closed.pnl, 9);
  });

  it('ends a trade at its stop and at its target, in both directions', () => {
    const ends = (side: 'buy' | 'sell', stops: NewTrade['stops'], price: number) => {
      const books = new Books();
      books.open(trade({ side, stops }));
      books.price('BTC', price);
      return books.closedTrades('paper')[0]?.closeReason;
    };
    expect(ends('buy', { sl: 98, tp: 104 }, 98)).toBe('sl_tp');
    expect(ends('buy', { sl: 98, tp: 104 }, 98.1)).toBeUndefined();
    expect(ends('buy', { sl: 98, tp: 104 }, 104.5)).toBe('tp_hit');
    expect(ends('sell', { sl: 102, tp: 96 }, 102.5)).toBe('sl_tp');
    expect(ends('sell', { sl: 102, tp: 96 }, 96)).toBe('tp_hit');
  });

  it('opens nothing new after a loss limit until the owner goes on', () => {
    const books = new Books();
    expect(books.lossStop()).toBeNull();
    books.open(trade({ quantity: 10 }));
    books.close('btc', 94, 'manual');
    expect(books.lossStop()).toMatchObject({ stop: 'daily_loss' });
    books.open(trade({ quantity: 10 }));
    books.close('btc', 80, 'manual');
    expect(books.lossStop()).toMatchObject({ stop: 'fall' });
    books.clearLosses();
    expect(books.lossStop()).toBeNull();
  });

  it('refuses what is no trade', () => {
    const books = new Books();
    for (const wrong of [{ price: NaN }, { price: 0 }, { price: -1 }, { quantity: 0 }, { quantity: Infinity }]) expect(() => books.open(trade(wrong))).toThrow(/Not a trade/);
    expect(books.account()).toEqual({ start: 1000, balance: 1000, equity: 1000 });
  });
});

describe('a price', () => {
  it('that is no price changes nothing', () => {
    const books = new Books();
    books.open(trade());
    books.price('BTC', 101);
    for (const wrong of [NaN, Infinity, 0, -5, 'abc' as never, null as never]) books.price('BTC', wrong);
    expect(books.tradeIn('btc', 'paper')).toMatchObject({ currentPrice: 101 });
    expect(books.closedTrades('paper')).toEqual([]);
  });

  it('that jumps must be seen twice, some seconds apart', () => {
    const check = new JumpCheck();
    expect(check.believes('btc', 100, 109, 0)).toBe(true);
    expect(check.believes('btc', 100, 80, 0)).toBe(false);
    expect(check.believes('btc', 100, 81, 4_000)).toBe(false);
    expect(check.believes('btc', 100, 81, 5_000)).toBe(true);
    // Another wrong price begins anew, a normal one forgets the doubt.
    expect(check.believes('btc', 100, 80, 10_000)).toBe(false);
    expect(check.believes('btc', 100, 140, 16_000)).toBe(false);
    expect(check.believes('btc', 100, 100, 17_000)).toBe(true);
    expect(check.believes('btc', 100, 140, 23_000)).toBe(false);
  });

  it('is remembered as the best and the worst one, and these never go back', () => {
    const books = new Books();
    books.open(trade({ side: 'sell', stops: { sl: 200, tp: 50 } }));
    for (const price of [103, 97, 101, 99]) books.price('btc', price);
    expect(books.tradeIn('btc', 'paper')).toMatchObject({ bestPrice: 97, worstPrice: 103 });
    expect(books.close('btc', 100, 'manual')).toMatchObject({ bestPrice: 97, worstPrice: 103 });
  });
});

describe('the reason of a trade', () => {
  it('stays the one it was opened for, and a new trade has its own', () => {
    const books = new Books();
    books.open(trade({ why: 'break of 61k', wrongIf: 'back below 60k' }));
    books.say('BTC', 'paper', { holdReason: 'still rising' });
    expect(books.tradeIn('btc', 'paper')).toMatchObject({ entryThesis: 'break of 61k', wrongIf: 'back below 60k', holdReason: 'still rising' });
    books.say('BTC', 'paper', { exitThesis: 'fell back' });
    expect(books.close('btc', 101, 'consensus')).toMatchObject({ entryThesis: 'break of 61k', exitThesis: 'fell back', closeReason: 'consensus' });
    books.open(trade({ why: 'second' }));
    expect(books.tradeIn('btc', 'paper')!.entryThesis).toBe('second');
  });

  it('and the review afterwards are found by the number of the trade', () => {
    const books = new Books();
    books.open(trade());
    const { id } = books.close('btc', 101, 'manual')!;
    expect(books.review(id, 'taken too early')).toBe(true);
    expect(books.closedTrades('paper')[0]).toMatchObject({ postReview: 'taken too early' });
    expect(books.review('nobody', 'x')).toBe(false);
    expect(books.forget(id)).toBe(true);
    expect(books.closedTrades('paper')).toEqual([]);
  });
});

describe('a real trade', () => {
  const real = (more: Partial<NewTrade> = {}) => {
    const books = new Books();
    books.addReal(trade({ quantity: 2, openedAt: Date.now() - 3_600_000, ...more }));
    return books;
  };

  it('counts whole, less both fees at the rate Hyperliquid charged', () => {
    // The exchange filled the closing in parts: this is one of them, at a tenth of the usual fee.
    const closed = real().closeReal('btc', 101, { price: 101, size: 0.5, fee: 101 * 0.5 * 0.000045 }, 'sl_tp')!;
    expect(closed.pnl).toBeCloseTo(2 - (200 + 202) * 0.000045, 10);
    // A part of it was closed before: all of it counts.
    expect(real().closeReal('btc', 101, { price: 101, size: 3, fee: 0 }, 'sl_tp')).toMatchObject({ quantity: 3, pnl: 3 });
  });

  it('has ended when the exchange says so, not when MATS hears of it, and is paid for until then', () => {
    const [openedAt, endedAt] = [Date.now() - 9 * 3_600_000, Date.now() - 5 * 3_600_000];
    const books = new Books(null, { gap: () => 0, held: (t, until) => (until - t.openedAt) / 3_600_000 });
    books.addReal(trade({ quantity: 2, openedAt }));
    expect(books.closeReal('btc', 101, { price: 101, size: 2, fee: 0, endedAt }, 'sl_tp')).toMatchObject({ closedAt: endedAt, held: 4, pnl: 2 - 4 });
  });

  it('is counted with the usual fee when the exchange tells none', () => {
    expect(real().closeReal('btc', 100, undefined, 'manual')!.pnl).toBeCloseTo(-0.18, 10);
    // A trade that wins less than its fees is a loss.
    expect(real().closeReal('btc', 100.05, undefined, 'manual')!.pnl).toBeLessThan(0);
  });

  it('never touches the practice account, and practice money never closes it', () => {
    const books = real({ stops: { sl: 90, tp: 110 } });
    books.open(trade({ stops: { sl: 90, tp: 110 } }));
    books.price('BTC', 91);
    books.price('BTC', 89);
    expect(books.closedTrades('paper')).toHaveLength(1);
    expect(books.tradeIn('btc', 'real')).toMatchObject({ currentPrice: 89, agentId: REAL_MONEY });
    const { balance } = books.account();
    books.closeReal('btc', 89, undefined, 'sl_tp');
    expect(books.account().balance).toBe(balance);
  });

  it('that is seen a second time after its end is not booked twice', () => {
    const openedAt = Date.now() - 3_600_000;
    const books = real({ openedAt });
    expect(books.closeReal('btc', 101, undefined, 'manual')).not.toBeNull();
    books.addReal(trade({ quantity: 2, openedAt: openedAt + 30_000 }));
    expect(books.closeReal('btc', 101, undefined, 'manual')).toBeNull();
    expect(books.closedTrades('real')).toHaveLength(1);
  });
});

describe('books from the disk', () => {
  it('hold everything, the opening fee included', () => {
    const before = new Books();
    before.open(trade({ why: 'w' }));
    before.addReal(trade({ symbol: 'xyz:GOLD' }));
    before.price('btc', 103);
    for (const saved of [
      before.snapshot(),
      // Files of earlier versions do not hold the fee, and write real trades into both lists.
      { ...before.snapshot(), positions: [...before.snapshot().positions!.map(({ entryFee: _, ...p }) => p), ...before.snapshot().realPositions!] },
    ]) {
      const after = new Books(structuredClone(saved) as never);
      expect(after.openTrades('real').map((t) => t.symbol)).toEqual(['xyz:GOLD']);
      expect(after.tradeIn('BTC', 'paper')).toMatchObject({ entryThesis: 'w', bestPrice: 103 });
      expect(after.account().equity).toBeCloseTo(before.account().equity, 9);
      // Same price in and out: the result is the two fees and nothing else.
      expect(after.close('btc', 100, 'manual')!.pnl).toBeCloseTo(-0.09, 10);
      expect(after.account().balance).toBeCloseTo(1000 - 0.09, 10);
    }
  });

  it('of an earlier version give the best price back, and useless entries are left out', () => {
    const old = { id: 'a', symbol: 'ETH', side: 'sell', quantity: 2, averageEntryPrice: 50, currentPrice: 49, leverage: 4, openedAt: 1, agentId: 'meta', entryFee: 0.045, maxValueReached: 25 + 6 };
    const books = new Books({ balance: 900, initialBalance: 1000, totalEquity: 925, positions: [old, { symbol: 'BAD' }, null], trades: [{ symbol: 'btc', status: 'open' }] } as never);
    expect(books.openTrades('paper')).toHaveLength(1);
    expect(books.tradeIn('eth', 'paper')!.bestPrice).toBeCloseTo(47, 9);
    expect(books.closedTrades('paper')).toEqual([]);
  });
});
