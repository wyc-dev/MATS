// What the user opened on Hyperliquid's own page, or with another program, belongs to the user.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHyperliquid } from './fake-hyperliquid.ts';
import { desk as realDesk } from './real-desk.ts';

// The real limiter waits 0.4 seconds before every question.
vi.mock('../src/utils/hl-global-limiter.ts', () => {
  const ask = (url: string, init?: RequestInit) => fetch(url, init);
  return { hlRateLimitedFetch: ask, hlExchangeFetch: ask };
});

async function desk() {
  const real = await realDesk();
  /** A round, and the price that comes in between is watched long enough to be believed. */
  const round = async (price: number) => {
    real.later();
    await real.trades.sync();
    await real.trades.watch('BTC', price);
    real.later(20);
    await real.trades.watch('BTC', price);
    await real.trades.syncStops();
  };
  return { ...real, round, buy: (price: number) => real.open('btc', price) };
}

describe("the user's own trades", () => {
  let hl: FakeHyperliquid;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 26) });
    hl = new FakeHyperliquid([
      { name: 'BTC', szDecimals: 5, maxLeverage: 40, price: 50_000 },
      { name: 'ETH', szDecimals: 4, maxLeverage: 25, price: 1_800 },
    ]);
    vi.stubGlobal('fetch', hl.fetch);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    ['far below its price', 45_000],
    ['far above its price', 55_000],
  ])('are not closed and get no stop, %s', async (_, now) => {
    const { trades, held, round } = await desk();
    hl.byHand('BTC', true, 0.01);
    hl.price('BTC', now);
    for (let i = 0; i < 3; i++) await round(now);
    expect(hl.positions.get('BTC')?.size).toBe(0.01);
    expect(hl.sent).toEqual([]);
    expect(held('btc')).toBeUndefined();
    expect(await trades.getPositions()).toEqual([]);
    expect(trades.getUsersTrades()).toEqual([{ symbol: 'btc', side: 'buy' }]);
  });

  it('keep MATS out of the same market, and only out of that one', async () => {
    const { trades, closed, buy, round } = await desk();
    hl.byHand('ETH', false, 0.1);
    expect(await buy(50_000)).toMatchObject({ success: true });
    vi.setSystemTime(Date.now() + 60_000);
    hl.byHand('BTC', false, hl.positions.get('BTC')!.size); // the user closes the trade of MATS …
    hl.byHand('BTC', false, 0.02); // … and goes the other way
    await round(50_000);
    expect(closed()).toHaveLength(1);
    expect(await buy(50_000)).toMatchObject({ success: false, error: expect.stringMatching(/^\[own-trade\]/) });
    expect(hl.positions.get('BTC')?.size).toBe(-0.02);
    expect(trades.getUsersTrades()).toEqual(expect.arrayContaining([{ symbol: 'eth', side: 'sell' }, { symbol: 'btc', side: 'sell' }]));
  });

  it('are not closed in place of a trade of MATS that has just ended', async () => {
    const { trades, held, closed, buy, round, later } = await desk();
    await buy(50_000);
    vi.setSystemTime(Date.now() + 60_000);
    hl.trigger('BTC', 48_500); // the stop of MATS
    hl.price('BTC', 48_400);
    hl.byHand('BTC', true, 0.03); // the user opens an own trade there before MATS looks again
    later();
    expect(await trades.close('btc', 'manual')).toBe(false);
    expect(await trades.moveStop('btc', 48_900)).toBe(false);
    expect(hl.positions.get('BTC')).toMatchObject({ size: 0.03, entry: 48_400 });
    expect(hl.stops('BTC')).toEqual([]);
    await round(48_400);
    expect(held('btc')).toBeUndefined();
    expect(closed().at(-1)).toMatchObject({ exitPrice: 48_500 });
    expect(hl.positions.get('BTC')?.size).toBe(0.03);
  });

  // The history of the account does not answer just then: only the trade in the books and the one on the exchange can be compared.
  it.each([['the same way', true], ['the other way', false]])('are not taken for the trade of MATS that has just ended, when nobody tells whose they are (%s)', async (_, buys) => {
    const { trades, held, closed, buy, round, later } = await desk();
    await buy(50_000);
    vi.setSystemTime(Date.now() + 60_000);
    hl.trigger('BTC', 48_500);
    hl.price('BTC', 48_400);
    hl.byHand('BTC', buys, 0.03);
    hl.silent = (q) => q.type === 'userFills';
    later();
    expect(await trades.close('btc', 'manual')).toBe(false);
    await round(48_400);
    expect(hl.positions.get('BTC')).toMatchObject({ size: buys ? 0.03 : -0.03, entry: 48_400 });
    expect(hl.stops('BTC')).toEqual([]);
    hl.silent = () => false;
    await round(48_400);
    expect(held('btc')).toBeUndefined();
    expect(closed()).toMatchObject([{ exitPrice: 48_500, closeReason: 'sl_tp' }]);
    expect(trades.getUsersTrades()).toEqual([{ symbol: 'btc', side: buys ? 'buy' : 'sell' }]);
  });

  it('are not meant when MATS on another computer has turned the other way: the first trade has ended, the second is a new one', async () => {
    const first = await desk();
    await first.buy(50_000);
    vi.setSystemTime(Date.now() + 60_000);
    hl.trigger('BTC', 48_500);
    hl.price('BTC', 48_400);
    vi.resetModules();
    const second = await desk();
    expect(await second.open('btc', 48_400, { side: 'sell' })).toMatchObject({ success: true });
    await first.round(48_400);
    expect(first.closed()).toMatchObject([{ side: 'buy', exitPrice: 48_500 }]);
    expect(first.held('btc')).toMatchObject({ side: 'sell', averageEntryPrice: 48_400 });
    expect(first.held('btc')!.stopLossPrice).toBeGreaterThan(48_400);
    expect(hl.stops('BTC')).toHaveLength(1);
  });

  it('are told apart from a trade of MATS whose answer was lost', async () => {
    const { held, buy, round } = await desk();
    hl.lost = (a) => a.type === 'order' && !a.orders[0]!.t.trigger;
    hl.silent = (q) => q.type === 'userFills'; // and nobody tells what became of it
    expect((await buy(50_000)).success).toBe(false);
    expect(hl.positions.has('BTC')).toBe(true); // it was carried out all the same
    hl.lost = () => false;
    hl.silent = () => false;
    await round(50_000);
    expect(held('btc')).toBeDefined();
    expect(hl.stops('BTC')).toHaveLength(1);
  }, 20_000);

  it('are told apart by a new installation, which also keeps the stop that is already there', async () => {
    const first = await desk();
    await first.open('btc', 50_000, { share: 0.3, leverage: 3 });
    first.later();
    await first.trades.moveStop('btc', 48_800);
    const placed = () => [...hl.stops('BTC'), ...hl.targets('BTC')].map((o) => o.triggerPx);
    const before = placed();
    expect(before).toHaveLength(2);
    hl.byHand('ETH', true, 0.1);
    vi.resetModules();
    const second = await desk(); // the data folder is gone
    hl.price('BTC', 49_000);
    await second.round(49_000);
    expect(second.held('btc')).toMatchObject({ stopLossPrice: 48_800 });
    expect(second.held('eth')).toBeUndefined();
    expect(placed()).toEqual(before);
    expect(hl.positions.size).toBe(2);
  });

  it('are not guessed at when Hyperliquid gives no history: nothing is touched', async () => {
    const { held, round } = await desk();
    hl.byHand('BTC', true, 0.01);
    hl.price('BTC', 40_000);
    hl.silent = (q) => q.type === 'userFills';
    await round(40_000);
    expect(hl.positions.get('BTC')?.size).toBe(0.01);
    expect(hl.sent).toEqual([]);
    expect(held('btc')).toBeUndefined();
  });

  it('added to a trade of MATS leave it a trade of MATS', async () => {
    const { held, buy, round } = await desk();
    await buy(50_000);
    vi.setSystemTime(Date.now() + 60_000);
    hl.price('BTC', 50_500);
    hl.byHand('BTC', true, 0.002);
    await round(50_500);
    expect(held('btc')?.quantity).toBe(hl.positions.get('BTC')?.size);
    expect(hl.stops('BTC')).toHaveLength(1);
  });
});
