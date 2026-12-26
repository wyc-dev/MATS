// Real orders when something goes wrong on the way: a lost answer, a late list, a limit that is nearly used up.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHyperliquid } from './fake-hyperliquid.ts';
import { desk } from './real-desk.ts';

// The real limiter waits 0.4 seconds before every question.
vi.mock('../src/utils/hl-global-limiter.ts', () => {
  const ask = (url: string, init?: RequestInit) => fetch(url, init);
  return { hlRateLimitedFetch: ask, hlExchangeFetch: ask };
});

const isOpening = (a: { type: string; orders?: Array<{ r: boolean; t: { trigger?: unknown } }> }) =>
  a.type === 'order' && !a.orders![0]!.t.trigger && !a.orders![0]!.r;

describe('a real order', () => {
  let hl: FakeHyperliquid;
  const deposit = () => [...hl.positions.values()].reduce((sum, p) => sum + (Math.abs(p.size) * p.entry) / p.leverage, 0);

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 26) });
    hl = new FakeHyperliquid([
      { name: 'BTC', szDecimals: 5, maxLeverage: 40, price: 50_000 },
      { name: 'ETH', szDecimals: 4, maxLeverage: 25, price: 1_800 },
      { name: 'LOW', szDecimals: 2, maxLeverage: 3, price: 10 },
      { name: 'xyz:NVDA', szDecimals: 3, maxLeverage: 10, price: 180 },
    ]);
    vi.stubGlobal('fetch', hl.fetch);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('whose answer was lost is looked up: the trade gets its stop at once', async () => {
    const { held, open } = await desk();
    hl.lost = isOpening as never;
    expect(await open('btc', 50_000)).toMatchObject({ success: true });
    expect(hl.stops('BTC')).toHaveLength(1);
    expect(held('btc')).toMatchObject({ averageEntryPrice: 50_000, quantity: hl.positions.get('BTC')!.size });
  }, 20_000);

  it('that never arrived is a failure, and leaves nothing behind', async () => {
    const { held, open } = await desk();
    hl.refuse = (a) => (isOpening(a as never) ? 'network' : null);
    expect((await open('btc', 50_000)).success).toBe(false);
    expect(hl.positions.size).toBe(0);
    expect(held('btc')).toBeUndefined();
  }, 20_000);

  it.each([['buy'], ['sell']] as const)('is never added to a trade of MATS that this program has lost sight of (%s)', async (side) => {
    await (await desk()).open('btc', 50_000);
    const before = hl.positions.get('BTC')!.size;
    vi.resetModules();
    const { held, open } = await desk();
    expect(await open('btc', 50_000, { side })).toMatchObject({ success: false, error: expect.stringMatching(/open/) });
    expect(hl.positions.get('BTC')!.size).toBe(before);
    expect(held('btc')).toBeUndefined();
  }, 20_000);

  it('whose stop is refused is closed again, also while the list of open trades is late', async () => {
    const { open } = await desk();
    hl.refuse = (a) => (a.type === 'order' && a.orders[0]!.t.trigger ? 'Invalid TP/SL price.' : null);
    hl.late = true;
    expect((await open('btc', 50_000)).success).toBe(false);
    expect(hl.positions.size).toBe(0);
  }, 20_000);

  it('takes no more deposit than the limit, when the market allows less leverage than asked for', async () => {
    const { choices, open } = await desk();
    choices.maxPortionPct = 0.1;
    await open('low', 10, { share: 0.6, leverage: 10 });
    expect(hl.positions.get('LOW')!.leverage).toBeLessThanOrEqual(3);
    expect(deposit()).toBeLessThanOrEqual(100.01);
  });

  // Otherwise the trade would run with the account's old setting: up to 40x, with the whole account as its deposit.
  it.each(['Invalid leverage', 'network'])('is not sent when the exchange does not take the leverage (%s)', async (answer) => {
    const { open } = await desk();
    hl.refuse = (a) => (a.type === 'updateLeverage' ? answer : null);
    expect(await open('btc', 50_000)).toMatchObject({ success: false, error: expect.stringContaining('did not accept') });
    expect(hl.sent.filter((a) => a.type === 'order')).toEqual([]);
    expect(hl.positions.size).toBe(0);
  });

  it('is not sent when only half of the balance is known', async () => {
    const { engine, open } = await desk();
    hl.silent = (q) => q.type === 'clearinghouseState' && q.dex === 'xyz';
    await expect(engine.getBalance()).rejects.toThrow();
    expect((await open('btc', 50_000)).success).toBe(false);
    expect(hl.positions.size).toBe(0);
    hl.silent = () => false;
    engine.clearCaches();
    expect((await engine.getBalance()).total).toBe(1_000);
  });

  it('shares the limit with another one that is sent at the same moment', async () => {
    const { choices, open } = await desk();
    choices.maxPortionPct = 0.1;
    await Promise.all([open('btc', 50_000, { share: 0.16 }), open('eth', 1_800, { share: 0.16 })]);
    expect(deposit()).toBeLessThanOrEqual(100.01);
  });

  // Pause is pressed while MATS still asks its questions: about the account, or as the last one about the price.
  it.each(['clearinghouseState', 'l2Book'])('is not sent when MATS was paused while it was being prepared (%s)', async (question) => {
    const { open } = await desk();
    let wanted = true;
    hl.silent = (q) => {
      if (q.type === question) wanted = false;
      return false;
    };
    expect(await open('btc', 50_000, {}, () => wanted)).toMatchObject({ success: false, error: expect.stringMatching(/^Paused/) });
    expect(hl.sent).toEqual([]);
  });

  // The computer slept while the team was thinking, or the shares were put together. With the old price the trade would be twice as large as allowed.
  it.each([['twice as high', 100_000], ['half as high', 25_000], ['not known', null]])('is not sent when the price is %s by now', async (_, now) => {
    const { open } = await desk();
    if (now) hl.price('BTC', now);
    else hl.silent = (q) => q.type === 'l2Book';
    for (const side of ['buy', 'sell'] as const) {
      expect(await open('btc', 50_000, { side })).toMatchObject({ success: false, error: expect.stringMatching(/the offers did not come, or are too far/) });
    }
    expect(hl.sent).toEqual([]);
  });

  it('is not sent before the exchange has said how much may be borrowed', async () => {
    const { choices, open } = await desk();
    choices.maxPortionPct = 0.1;
    let asked = 0;
    hl.silent = (q) => q.type === 'meta' && asked++ < 2; // the first time neither part of the exchange answers
    expect((await open('low', 10, { share: 0.6, leverage: 10 })).success).toBe(false);
    expect(hl.positions.size).toBe(0);
    await open('low', 10, { share: 0.6, leverage: 10 });
    expect(hl.positions.get('LOW')).toBeDefined();
    expect(deposit()).toBeLessThanOrEqual(100.01);
  });

  it('counts the deposit of one before it whose answer was lost', async () => {
    const { choices, open } = await desk();
    choices.maxPortionPct = 0.1;
    hl.lost = isOpening as never;
    hl.silent = (q) => q.type === 'userFills';
    expect((await open('btc', 50_000, { share: 0.16 })).success).toBe(false);
    expect(deposit()).toBeCloseTo(80, 0);
    hl.lost = () => false;
    hl.silent = () => false;
    await open('eth', 1_800, { share: 0.16 });
    expect(hl.positions.has('ETH')).toBe(true);
    expect(deposit()).toBeLessThanOrEqual(100.01);
  }, 20_000);

  it('whose stop is refused and which finds few takers is not lost sight of while some of it is left', async () => {
    const { held, open, trades } = await desk();
    hl.late = true;
    hl.refuse = (a) => {
      if (a.type !== 'order' || !a.orders[0]!.t.trigger) return null;
      hl.filled = 0.4;
      return 'Invalid TP/SL price.';
    };
    await open('btc', 50_000);
    expect(hl.positions.has('BTC')).toBe(true);
    expect(held('btc')).toBeDefined();
    // The stop was refused all the same: MATS stays out of this market afterwards.
    expect(trades.marketsWithoutStop()).toEqual(['btc']);
  }, 20_000);

  it('keeps its reason when the round has seen the trade before the answer to the order came', async () => {
    const { held, open, engine, trades } = await desk();
    hl.during = async ({ action }) => {
      if (action?.type !== 'order' || !isOpening(action as never)) return;
      engine.clearCaches();
      await trades.sync();
      expect(held('btc')).toMatchObject({ side: 'buy' });
      expect(held('btc')!.entryThesis).toBeUndefined();
    };
    expect(await open('btc', 50_000)).toMatchObject({ success: true });
    expect(held('btc')).toMatchObject({ entryThesis: 't' });
    expect(hl.stops('BTC')).toHaveLength(1);
  });

  it('gets its own stop, also right after another trade at the same prices has ended', async () => {
    const { trades, open, later } = await desk();
    await open('btc', 50_000);
    later(3);
    expect(await trades.close('btc', 'manual')).toBe(true);
    later(3);
    expect(await open('btc', 50_000, { share: 0.4 })).toMatchObject({ success: true });
    expect(hl.stops('BTC').map((o) => Number(o.sz))).toEqual([hl.positions.get('BTC')!.size]);
  });
});

describe('closing a real trade', () => {
  let hl: FakeHyperliquid;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 26) });
    hl = new FakeHyperliquid([
      { name: 'BTC', szDecimals: 5, maxLeverage: 40, price: 50_000 },
      { name: 'xyz:NVDA', szDecimals: 3, maxLeverage: 10, price: 180 },
    ]);
    vi.stubGlobal('fetch', hl.fetch);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('closes all of it, also what was added a moment ago', async () => {
    const { trades, open, later } = await desk();
    await open('btc', 50_000);
    await trades.getPositions(); // remembered for ten seconds
    later(3);
    hl.byHand('BTC', true, 0.002);
    expect(await trades.close('btc', 'manual')).toBe(true);
    expect(hl.positions.size).toBe(0);
  });

  it('that its stop has closed already is booked at the price of the stop', async () => {
    const { trades, closed, open, later } = await desk();
    await open('btc', 50_000);
    later();
    hl.trigger('BTC', 48_500);
    hl.price('BTC', 47_000);
    later(30);
    expect(await trades.close('btc', 'manual')).toBe(true);
    expect(closed().at(-1)).toMatchObject({ exitPrice: 48_500, closeReason: 'sl_tp' });
    expect(hl.sent.filter((a) => a.type === 'order' && a.orders[0]!.r && !a.orders[0]!.t.trigger)).toEqual([]);
  });

  it('works while another part of the exchange gives no answer', async () => {
    const { trades, open, later } = await desk();
    await open('btc', 50_000);
    later();
    hl.silent = (q) => q.dex === 'xyz';
    expect(await trades.close('btc', 'manual')).toBe(true);
    expect(hl.positions.size).toBe(0);
  });

  it('is reported as done when only the answer was lost', async () => {
    const { trades, held, open, later } = await desk();
    await open('btc', 50_000);
    later();
    hl.lost = (a) => a.type === 'order';
    expect(await trades.close('btc', 'manual')).toBe(true);
    expect(held('btc')).toBeUndefined();
  }, 20_000);
});

describe('moving the stop of a real trade', () => {
  let hl: FakeHyperliquid;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 26) });
    hl = new FakeHyperliquid([{ name: 'BTC', szDecimals: 5, maxLeverage: 40, price: 50_000 }]);
    vi.stubGlobal('fetch', hl.fetch);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reaches the exchange at once', async () => {
    const { trades, held, open, later } = await desk();
    await open('btc', 50_000);
    const { stopLossPrice, takeProfitPrice } = held('btc')!;
    later();
    expect(await trades.moveStop('btc', stopLossPrice! + 100)).toBe(true);
    expect(hl.stops('BTC').map((o) => Number(o.triggerPx))).toEqual([stopLossPrice! + 100]);
    expect(hl.targets('BTC').map((o) => Number(o.triggerPx))).toEqual([takeProfitPrice]);
    expect(held('btc')!.stopLossPrice).toBe(stopLossPrice! + 100);
  });

  it('counts with the price of now, not with the one it has just heard', async () => {
    const { trades, held, open, engine, later } = await desk();
    await open('btc', 50_000);
    later();
    await engine.getPositions();
    hl.price('BTC', 51_000);
    expect(await trades.moveStop('btc', 50_100)).toBe(true);
    expect(hl.stops('BTC').map((o) => Number(o.triggerPx))).toEqual([50_100]);
    expect(held('btc')!.stopLossPrice).toBe(50_100);
  });

  it('leaves the stop the owner has set by hand where it is', async () => {
    const { trades, held, open, round } = await desk();
    await open('btc', 50_000);
    hl.orders = hl.orders.filter((o) => o.tpsl !== 'sl');
    hl.ownOrder({ coin: 'BTC', side: 'A', sz: String(held('btc')!.quantity), triggerPx: '49500', tpsl: 'sl' });
    await round();
    hl.price('BTC', 51_000);
    expect(await trades.moveStop('btc', 50_100)).toBe(false);
    expect(hl.stops('BTC').map((o) => Number(o.triggerPx))).toEqual([49_500]);
    expect(held('btc')!.stopLossPrice).toBe(49_500);
  });

  it('never makes the risk larger, on the screen or on the exchange', async () => {
    const { trades, held, open, later } = await desk();
    await open('btc', 50_000);
    const { stopLossPrice } = held('btc')!;
    later();
    expect(await trades.moveStop('btc', stopLossPrice! - 1_000)).toBe(false);
    expect(held('btc')!.stopLossPrice).toBe(stopLossPrice);
    expect(hl.stops('BTC').map((o) => Number(o.triggerPx))).toEqual([stopLossPrice]);
  });

  it('is tried again in the next round when the exchange did not take it, and the old stop stays until then', async () => {
    const { trades, held, open, later, round } = await desk();
    await open('btc', 50_000);
    const { stopLossPrice } = held('btc')!;
    later();
    hl.refuse = (a) => (a.type === 'order' ? 'refused' : null);
    expect(await trades.moveStop('btc', stopLossPrice! + 100)).toBe(false);
    expect(hl.stops('BTC').map((o) => Number(o.triggerPx))).toEqual([stopLossPrice]);
    hl.refuse = () => null;
    await round();
    expect(hl.stops('BTC').map((o) => Number(o.triggerPx))).toEqual([stopLossPrice! + 100]);
  });
});

describe('the second net under the stop', () => {
  let hl: FakeHyperliquid;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 26) });
    hl = new FakeHyperliquid([{ name: 'BTC', szDecimals: 5, maxLeverage: 40, price: 50_000 }]);
    vi.stubGlobal('fetch', hl.fetch);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('closes a trade that is still open some time after its price has passed the stop', async () => {
    const { trades, closed, open, later } = await desk();
    await open('btc', 50_000);
    later();
    hl.price('BTC', 47_000); // and the stop on the exchange does nothing
    await trades.watch('BTC', 47_000);
    expect(hl.positions.size).toBe(1);
    later(5);
    await trades.watch('BTC', 47_100);
    expect(hl.positions.size).toBe(1);
    later(11);
    await trades.watch('BTC', 46_900);
    expect(hl.positions.size).toBe(0);
    expect(closed().at(-1)).toMatchObject({ exitPrice: 47_000, closeReason: 'sl_tp' });
  });

  it('does nothing about a single wrong price', async () => {
    const { trades, open, later } = await desk();
    await open('btc', 50_000);
    for (const price of [40_000, 50_000, 40_000]) {
      later(20);
      await trades.watch('BTC', price);
    }
    expect(hl.positions.size).toBe(1);
  });
});
