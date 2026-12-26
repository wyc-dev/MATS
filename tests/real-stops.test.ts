import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHyperliquid } from './fake-hyperliquid.ts';
import { desk } from './real-desk.ts';

// The real limiter waits 0.4 seconds before every question.
vi.mock('../src/utils/hl-global-limiter.ts', () => {
  const ask = (url: string, init?: RequestInit) => fetch(url, init);
  return { hlRateLimitedFetch: ask, hlExchangeFetch: ask };
});

const MARKETS = [
  { name: 'BTC', szDecimals: 5, maxLeverage: 40, price: 50_000 },
  { name: 'DOGE', szDecimals: 0, price: 0.1 },
  { name: 'xyz:NVDA', szDecimals: 3, price: 180 },
];

describe('the stop of a real trade', () => {
  let hl: FakeHyperliquid;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 26) });
    hl = new FakeHyperliquid(MARKETS);
    vi.stubGlobal('fetch', hl.fetch);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('is on the exchange after the opening, and stays the same round after round', async () => {
    const { open, round } = await desk();
    expect(await open('doge', 0.1)).toMatchObject({ success: true });
    const placed = hl.stops('DOGE').map((o) => o.triggerPx);
    const targets = hl.targets('DOGE').map((o) => o.triggerPx);
    expect(placed).toHaveLength(1);
    for (let i = 0; i < 3; i++) await round();
    expect(hl.stops('DOGE').map((o) => o.triggerPx)).toEqual(placed);
    expect(hl.targets('DOGE').map((o) => o.triggerPx)).toEqual(targets);
  });

  it('refused by the exchange three times: the trade is closed again, and not opened anew for a day', async () => {
    hl.refuse = (a) => (a.type === 'order' && a.orders[0]!.t.trigger ? 'Invalid TP/SL price.' : null);
    const { books, held, closed, open } = await desk();
    const refused = { success: false, error: expect.stringMatching(/^\[no-stop\]/) };
    const orders = () => hl.sent.filter((a) => a.type === 'order' && !a.orders[0]!.t.trigger).length;
    expect(await open('btc', 50_000)).toMatchObject(refused);
    expect(hl.positions.size).toBe(0);
    expect(held('btc')).toBeUndefined();
    expect(closed()).toHaveLength(1); // its fees were paid
    expect(closed()[0]!.closeReason).toBe('no_stop');
    expect(orders()).toBe(2);

    hl.refuse = () => null;
    vi.setSystemTime(Date.now() + 23 * 3_600_000);
    expect(await open('btc', 50_000)).toMatchObject(refused);
    // A restart changes nothing about it.
    const again = await desk(null, JSON.parse(JSON.stringify(books.snapshot())) as never);
    expect(again.trades.marketsWithoutStop()).toEqual(['btc']);
    expect(await again.open('btc', 50_000)).toMatchObject(refused);
    expect(orders()).toBe(2);
    vi.setSystemTime(Date.now() + 2 * 3_600_000);
    expect(await open('btc', 50_000)).toMatchObject({ success: true });
  }, 20_000);

  it('refused in two markets: nothing new is opened anywhere, because the fault is not theirs', async () => {
    hl.refuse = (a) => (a.type === 'order' && a.orders[0]!.t.trigger ? 'Trigger orders are switched off' : null);
    const { trades, open } = await desk();
    await open('btc', 50_000);
    expect(trades.marketsWithoutStop()).toEqual(['btc']);
    await open('doge', 0.1);
    const sent = hl.sent.length;
    expect(await open('eth', 3_000)).toMatchObject({ success: false, error: expect.stringMatching(/^\[no-stop\] eth.*btc, doge/) });
    expect(hl.sent).toHaveLength(sent);
    vi.setSystemTime(Date.now() + 25 * 3_600_000);
    expect(trades.marketsWithoutStop()).toEqual([]);
  }, 20_000);

  it('is put back in a market whose price is below one dollar', async () => {
    const { open, round } = await desk();
    await open('doge', 0.1);
    hl.orders = hl.orders.filter((o) => o.tpsl !== 'sl'); // somebody deleted it on the exchange's page
    await round();
    expect(hl.stops('DOGE')).toHaveLength(1);
  });

  it('is never missing while it is being moved', async () => {
    const { engine, open } = await desk();
    await open('btc', 50_000);
    const target = hl.targets('BTC').map((o) => o.oid);
    hl.unprotected.length = 0;
    vi.setSystemTime(Date.now() + 60_000);
    expect(await engine.setStops('btc', { sl: 49_300 })).toBe(true);
    expect(hl.stops('BTC').map((o) => o.triggerPx)).toEqual(['49300']);
    expect(hl.unprotected).toEqual([]);
    expect(hl.targets('BTC').map((o) => o.oid)).toEqual(target); // nobody asked to move the target
  });

  it('that stood at the entry is put back below the price, when it is gone and the price has passed it', async () => {
    const { open, trades, later, round } = await desk();
    await open('btc', 50_000);
    hl.price('BTC', 51_000);
    later();
    expect(await trades.moveStop('btc', 50_100)).toBe(true);
    hl.orders = []; // somebody has cancelled everything
    hl.price('BTC', 50_050);
    await round();
    expect(hl.stops('BTC')).toHaveLength(1);
    expect(Number(hl.stops('BTC')[0]!.triggerPx)).toBeLessThan(50_050);
    hl.price('BTC', 50_900);
    await round();
    expect(hl.stops('BTC').map((o) => Number(o.triggerPx))).toEqual([50_100]);
  });

  it('of a trade that ended while the stops were looked after does not come back with the next one', async () => {
    const { open, trades, later, round } = await desk();
    await open('doge', 0.1);
    await open('btc', 50_000);
    later();
    // While DOGE is looked after, somebody closes Bitcoin.
    let asked = 0;
    hl.during = async ({ type }) => {
      if (type === 'frontendOpenOrders' && ++asked === 3) await trades.close('btc', 'manual');
    };
    await trades.syncStops();
    hl.during = () => undefined;
    expect(hl.positions.has('BTC')).toBe(false);
    later(3 * 3_600);
    hl.price('BTC', 60_000);
    expect(await open('btc', 60_000)).toMatchObject({ success: true });
    const placed = hl.stops('BTC').map((o) => o.triggerPx);
    for (let i = 0; i < 2; i++) await round();
    expect(hl.stops('BTC').map((o) => o.triggerPx)).toEqual(placed);
    expect(Number(placed[0])).toBeGreaterThan(57_000);
  });

  it('is not touched any more once MATS is back to practice money', async () => {
    const { choices, open, round, trades } = await desk();
    await open('btc', 50_000);
    hl.orders = [];
    hl.sent.length = 0;
    choices.tradeMode = 'paper';
    await round();
    expect(await trades.moveStop('btc', 49_900)).toBe(false);
    expect(hl.sent).toEqual([]);
  });

  it('stays as it was when the exchange refuses the new one', async () => {
    const { engine, open } = await desk();
    await open('btc', 50_000);
    const before = hl.stops('BTC').map((o) => o.triggerPx);
    hl.refuse = (a) => (a.type === 'order' ? 'refused' : null);
    vi.setSystemTime(Date.now() + 60_000);
    expect(await engine.setStops('btc', { sl: 49_300 })).toBe(false);
    expect(hl.stops('BTC').map((o) => o.triggerPx)).toEqual(before);
  });

  it('stays when the closing order is refused', async () => {
    const { trades, open } = await desk();
    await open('btc', 50_000);
    hl.refuse = (a) => (a.type === 'order' ? 'refused' : null);
    vi.setSystemTime(Date.now() + 60_000);
    expect(await trades.close('btc', 'manual')).toBe(false);
    expect(hl.positions.has('BTC')).toBe(true);
    expect(hl.stops('BTC')).toHaveLength(1);
  });

  it("leaves the user's own orders alone", async () => {
    const { open, round } = await desk();
    await open('btc', 50_000);
    const own = [54_000, 55_000, 56_000].map((px) => hl.ownOrder({ coin: 'BTC', side: 'A', sz: '0.001', triggerPx: String(px), tpsl: 'tp' }));
    await round();
    expect(hl.orders.map((o) => o.oid)).toEqual(expect.arrayContaining(own));
    expect(hl.stops('BTC')).toHaveLength(1);
  });

  it('nothing new is opened after a loss limit, and what is open can still be closed', async () => {
    let stop: string | null = null;
    const { trades, open } = await desk({ check: async () => stop });
    await open('btc', 50_000);
    stop = 'daily_loss';
    expect(await open('doge', 0.1)).toEqual({ success: false, error: '[loss-limit] daily_loss' });
    expect(hl.positions.has('DOGE')).toBe(false);
    expect(await trades.close('btc', 'manual')).toBe(true);
    stop = null;
    expect((await open('doge', 0.1)).success).toBe(true);
  });

  it('is the one the user has set on Hyperliquid instead', async () => {
    const { held, open, round } = await desk();
    await open('btc', 50_000);
    hl.orders = hl.orders.filter((o) => o.tpsl !== 'sl');
    const own = hl.ownOrder({ coin: 'BTC', side: 'A', sz: '0.0', triggerPx: '41000', tpsl: 'sl' });
    await round();
    expect(held('btc')!.stopLossPrice).toBe(41_000);
    expect(hl.stops('BTC').map((o) => o.oid)).toEqual([own]);
  });

  it('is booked as one trade when it was closed in several parts: average price and the whole fee', async () => {
    const { trades, held, closed, open, round } = await desk();
    const result = (parts: Array<[size: number, price: number]>) =>
      parts.reduce((sum, [size, price]) => sum + size * (price - 50_000 - (price + 50_000) * 0.00045), 0);
    const last = () => closed().at(-1)!;

    // Half of it closed by hand, the rest by the stop.
    await open('btc', 50_000);
    const { size } = hl.positions.get('BTC')!;
    vi.setSystemTime(Date.now() + 60_000);
    hl.price('BTC', 50_400);
    hl.byHand('BTC', false, 0.002);
    await round();
    expect(held('btc')!.quantity).toBeCloseTo(size - 0.002, 8);
    expect(closed()).toHaveLength(0);
    hl.trigger('BTC', 48_400);
    await round();
    expect(last().quantity).toBeCloseTo(size, 8);
    expect(last().pnl).toBeCloseTo(result([[0.002, 50_400], [size - 0.002, 48_400]]), 6);
    expect(last().closeReason).toBe('sl_tp');

    // Half of the next one closed by hand, the rest by MATS.
    hl.price('BTC', 50_000);
    await open('btc', 50_000);
    const next = hl.positions.get('BTC')!.size;
    vi.setSystemTime(Date.now() + 60_000);
    hl.byHand('BTC', false, 0.001);
    hl.price('BTC', 51_000);
    await round();
    expect(await trades.close('btc', 'manual')).toBe(true);
    expect(closed()).toHaveLength(2);
    expect(last().quantity).toBeCloseTo(next, 8);
    expect(last().pnl).toBeCloseTo(result([[0.001, 50_000], [next - 0.001, 51_000]]), 6);
  });

  it('is booked with its own part when the user turned it around with one order', async () => {
    const { closed, open, round } = await desk();
    await open('btc', 50_000);
    const { size } = hl.positions.get('BTC')!;
    vi.setSystemTime(Date.now() + 60_000);
    hl.price('BTC', 49_000);
    hl.byHand('BTC', false, size * 3);
    hl.trigger('BTC', 48_000); // and closed the new one, before MATS looked again
    await round();
    const [trade] = closed();
    expect(trade!.closeReason).toBe('exchange_closed');
    expect(trade!.quantity).toBeCloseTo(size, 8);
    expect(trade!.exitPrice).toBe(49_000);
    expect(trade!.pnl).toBeCloseTo(size * (49_000 - 50_000 - 99_000 * 0.00045), 6);
  });

  it('is booked alone, and at the time it was reached, when MATS was off and the user has traded there since', async () => {
    const { closed, open, round, later } = await desk();
    await open('btc', 50_000);
    const { size } = hl.positions.get('BTC')!;
    later();
    hl.trigger('BTC', 48_500);
    const endedAt = Date.now();
    later(3_600);
    hl.price('BTC', 52_000);
    hl.byHand('BTC', true, 0.5);
    later(3_600);
    hl.price('BTC', 54_000);
    hl.byHand('BTC', false, 0.5);
    later(3_600);
    await round();
    expect(closed()).toMatchObject([{ exitPrice: 48_500, quantity: size, closeReason: 'sl_tp', closedAt: endedAt }]);
    expect(closed()[0]!.pnl).toBeLessThan(0);
  });

  it('covers what was really bought when only a part of the order was filled', async () => {
    hl.filled = 0.5;
    const { held, open } = await desk();
    await open('btc', 50_000);
    const bought = hl.positions.get('BTC')!.size;
    expect(bought).toBeCloseTo(0.002, 6);
    expect(held('btc')!.quantity).toBeCloseTo(bought, 6);
    expect(Number(hl.stops('BTC')[0]!.sz)).toBeCloseTo(bought, 6);
  });

  it('a trade closed by its stop leaves the screen, also when it was the only one on its part of the exchange', async () => {
    const { held, closed, open, round } = await desk();
    await open('btc', 50_000);
    await open('xyz:NVDA', 180);
    vi.setSystemTime(Date.now() + 60_000);
    hl.trigger('xyz:NVDA', 174.6);
    await round();
    expect(held('xyz:NVDA')).toBeUndefined();
    expect(closed()).toMatchObject([{ closeReason: 'sl_tp' }]);
    expect(held('btc')).toBeDefined();
    hl.trigger('BTC', 52_999, 'tp');
    await round();
    expect(closed().at(-1)).toMatchObject({ exitPrice: 52_999, closeReason: 'tp_hit' });
  });

  it('a trade that is gone without a word in the history ends after an hour', async () => {
    const { held, closed, open, round } = await desk();
    await open('btc', 50_000);
    hl.positions.delete('BTC');
    await round();
    expect(held('btc')).toBeDefined();
    vi.setSystemTime(Date.now() + 3_600_000);
    await round();
    expect(held('btc')).toBeUndefined();
    expect(closed()).toHaveLength(1);
  });

  it('a trade whose shares the exchange has split gets its stop and its target in the new shares', async () => {
    const { held, closed, open, round, trades, books, later } = await desk();
    await open('xyz:NVDA', 180);
    const { size, entry, leverage } = hl.positions.get('xyz:NVDA')!;
    const [stop, target] = [held('xyz:NVDA')!.stopLossPrice!, held('xyz:NVDA')!.takeProfitPrice!];
    // Ten new shares for an old one; what waited at the old prices is cancelled.
    hl.positions.set('xyz:NVDA', { size: size * 10, entry: entry / 10, leverage });
    hl.price('xyz:NVDA', 18.05);
    hl.orders = [];
    // Until the next round the new price means nothing for the old stop.
    expect(books.fits('xyz:NVDA', 18.05)).toBe(false);
    books.price('xyz:NVDA', 18.05);
    later(20);
    books.price('xyz:NVDA', 18.05);
    expect(held('xyz:NVDA')).toMatchObject({ currentPrice: 180 });
    await round();
    expect(held('xyz:NVDA')).toMatchObject({ currentPrice: 18.05, quantity: size * 10 });
    expect(held('xyz:NVDA')!.averageEntryPrice).toBeCloseTo(entry / 10);
    expect(Number(hl.stops('xyz:NVDA')[0]!.triggerPx)).toBeCloseTo(stop / 10, 1);
    expect(Number(hl.targets('xyz:NVDA')[0]!.triggerPx)).toBeCloseTo(target / 10, 1);
    expect(books.fits('xyz:NVDA', 18.05)).toBe(true);
    await trades.watch('xyz:NVDA', 18.05);
    expect(closed()).toEqual([]);
  });

  it('a trade that is closed right after its shares were split is booked in the new ones', async () => {
    const { closed, open, trades } = await desk();
    await open('xyz:NVDA', 180);
    const { size, entry, leverage } = hl.positions.get('xyz:NVDA')!;
    hl.positions.set('xyz:NVDA', { size: size * 10, entry: entry / 10, leverage });
    hl.price('xyz:NVDA', 18.05);
    hl.orders = [];
    await trades.close('xyz:NVDA', 'manual');
    expect(closed()).toMatchObject([{ quantity: size * 10, closeReason: 'manual' }]);
    expect(closed()[0]!.entryPrice).toBeCloseTo(entry / 10);
    expect(Math.abs(closed()[0]!.pnl)).toBeLessThan(2);
  });

  it('a share that has really lost a third of its value is booked with that loss', async () => {
    const { closed, open, trades } = await desk();
    await open('xyz:NVDA', 180);
    const { size, entry } = hl.positions.get('xyz:NVDA')!;
    hl.price('xyz:NVDA', 118);
    await trades.close('xyz:NVDA', 'manual');
    expect(closed()).toMatchObject([{ quantity: size, entryPrice: entry }]);
    expect(closed()[0]!.pnl).toBeLessThan(size * -60);
  });

  it('no answer from the exchange does not mean the trades are gone', async () => {
    const { trades, books, open, round } = await desk();
    await open('btc', 50_000);
    await open('xyz:NVDA', 180);
    hl.silent = (q) => q.type === 'clearinghouseState';
    await round();
    expect(books.openTrades('real').map((t) => t.symbol).sort()).toEqual(['btc', 'xyz:NVDA']);
    await expect(trades.getPositions()).rejects.toThrow();
  });
});
