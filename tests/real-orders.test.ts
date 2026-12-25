// Real orders when something goes wrong on the way: a lost answer, a late list, a limit that is nearly used up.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHyperliquid } from './fake-hyperliquid.ts';

// The real limiter waits 0.4 seconds before every question.
vi.mock('../src/utils/hl-global-limiter.ts', () => {
  const ask = (url: string, init?: RequestInit) => fetch(url, init);
  return { hlRateLimitedFetch: ask, hlExchangeFetch: ask };
});

const KEY = `0x${'0'.repeat(63)}1`; // a published test value that belongs to nobody
const ACCOUNT = `0x${'ab'.repeat(20)}`;

async function desk() {
  const { TradingManager } = await import('../src/trading/trading-manager.ts');
  const { PortfolioTracker } = await import('../src/trading/portfolio.ts');
  const { PaperTradingEngine } = await import('../src/trading/paper-engine.ts');
  const { RiskEngine } = await import('../src/risk/engine.ts');
  const portfolio = new PortfolioTracker();
  const risk = new RiskEngine();
  const manager = new TradingManager(
    { tradeMode: 'real', exchange: 'hyperliquid', hyperliquidWalletAddress: ACCOUNT, hyperliquidPrivateKey: KEY },
    portfolio,
    risk,
    new PaperTradingEngine(portfolio, risk),
  );
  manager.setMaxPortionPct(0.5);
  const engine = manager.getEngineForExchange('hyperliquid') as unknown as { clearCaches(): void };
  const open = (symbol: string, price: number, more: { share?: number; leverage?: number; action?: 'buy' | 'sell' } = {}) =>
    manager.executeDecision({
      action: more.action ?? 'buy', symbol, positionSizePct: more.share ?? 0.2, leverage: more.leverage ?? 2, entryPrice: price,
      stopLossPct: 0.03, takeProfitPct: 0.06, exact: undefined, rationale: 't', urgency: 'soon',
    });
  const later = (seconds = 60) => {
    vi.setSystemTime(Date.now() + seconds * 1_000);
    if (seconds > 10) engine.clearCaches();
  };
  const round = async () => {
    later();
    await manager.syncExchangePositions();
    await manager.syncSLTP();
  };
  return { manager, portfolio, open, later, round };
}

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
    const { portfolio, open } = await desk();
    hl.lost = isOpening as never;
    expect(await open('btc', 50_000)).toMatchObject({ success: true });
    expect(hl.stops('BTC')).toHaveLength(1);
    expect(portfolio.getPosition('btc')).toMatchObject({ averageEntryPrice: 50_000, quantity: hl.positions.get('BTC')!.size });
  }, 20_000);

  it('that never arrived is a failure, and leaves nothing behind', async () => {
    const { portfolio, open } = await desk();
    hl.refuse = (a) => (isOpening(a as never) ? 'network' : null);
    expect((await open('btc', 50_000)).success).toBe(false);
    expect(hl.positions.size).toBe(0);
    expect(portfolio.hasPosition('btc')).toBe(false);
  }, 20_000);

  it.each([['buy'], ['sell']] as const)('is never added to a trade of MATS that this program has lost sight of (%s)', async (action) => {
    await (await desk()).open('btc', 50_000);
    const held = hl.positions.get('BTC')!.size;
    vi.resetModules();
    const { portfolio, open } = await desk();
    const answer = await open('btc', 50_000, { action });
    expect(answer.success).toBe(false);
    expect(answer.error).toMatch(/open/);
    expect(hl.positions.get('BTC')!.size).toBe(held);
    expect(portfolio.hasPosition('btc')).toBe(false);
  }, 20_000);

  it('whose stop is refused is closed again, also while the list of open trades is late', async () => {
    const { open } = await desk();
    hl.refuse = (a) => (a.type === 'order' && a.orders[0]!.t.trigger ? 'Invalid TP/SL price.' : null);
    hl.late = true;
    expect((await open('btc', 50_000)).success).toBe(false);
    expect(hl.positions.size).toBe(0);
  }, 20_000);

  it('takes no more deposit than the limit, when the market allows less leverage than asked for', async () => {
    const { manager, open } = await desk();
    manager.setMaxPortionPct(0.1);
    await open('low', 10, { share: 0.6, leverage: 10 });
    expect(hl.positions.get('LOW')!.leverage).toBeLessThanOrEqual(3);
    expect(deposit()).toBeLessThanOrEqual(100.01);
  });

  it('shares the limit with another one that is sent at the same moment', async () => {
    const { manager, open } = await desk();
    manager.setMaxPortionPct(0.1);
    await Promise.all([open('btc', 50_000, { share: 0.16 }), open('eth', 1_800, { share: 0.16 })]);
    expect(deposit()).toBeLessThanOrEqual(100.01);
  });

  // Pause is pressed while MATS still asks its questions: about the account, or as the last one about the price.
  it.each(['clearinghouseState', 'l2Book'])('is not sent when MATS was paused while it was being prepared (%s)', async (question) => {
    const { manager } = await desk();
    let wanted = true;
    hl.silent = (q) => {
      if (q.type === question) wanted = false;
      return false;
    };
    const answer = await manager.executeDecision(
      { action: 'buy', symbol: 'btc', positionSizePct: 0.2, leverage: 2, entryPrice: 50_000, stopLossPct: 0.03, takeProfitPct: 0.06, rationale: 't', urgency: 'soon' },
      undefined,
      () => wanted,
    );
    expect(answer).toMatchObject({ success: false, error: expect.stringMatching(/^Paused/) });
    expect(hl.sent.filter((action) => action.type === 'order')).toEqual([]);
    expect(hl.positions.size).toBe(0);
  });

  it('gets its own stop, also right after another trade at the same prices has ended', async () => {
    const { manager, open, later } = await desk();
    await open('btc', 50_000);
    later(3);
    expect(await manager.closePosition('btc')).toBe(true);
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
    const { manager, open, later } = await desk();
    await open('btc', 50_000);
    await manager.getPositions(); // remembered for ten seconds
    later(3);
    hl.byHand('BTC', true, 0.002);
    expect(await manager.closePosition('btc')).toBe(true);
    expect(hl.positions.size).toBe(0);
  });

  it('that its stop has closed already is booked at the price of the stop', async () => {
    const { manager, portfolio, open, later } = await desk();
    await open('btc', 50_000);
    later();
    hl.trigger('BTC', 48_500);
    hl.price('BTC', 47_000);
    later(30);
    expect(await manager.closePosition('btc', 'manual')).toBe(true);
    expect(portfolio.getClosedRealTrades().at(-1)).toMatchObject({ exitPrice: 48_500, closeReason: 'sl_tp' });
    expect(hl.sent.filter((a) => a.type === 'order' && a.orders[0]!.r && !a.orders[0]!.t.trigger)).toEqual([]);
  });

  it('works while another part of the exchange gives no answer', async () => {
    const { manager, open, later } = await desk();
    await open('btc', 50_000);
    later();
    hl.silent = (q) => q.dex === 'xyz';
    expect(await manager.closePosition('btc')).toBe(true);
    expect(hl.positions.size).toBe(0);
  });

  it('is reported as done when only the answer was lost', async () => {
    const { manager, portfolio, open, later } = await desk();
    await open('btc', 50_000);
    later();
    hl.lost = (a) => a.type === 'order';
    expect(await manager.closePosition('btc')).toBe(true);
    expect(portfolio.hasPosition('btc')).toBe(false);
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

  it("reaches the exchange at once, by the trade's own number as well as by its market", async () => {
    const { manager, portfolio, open, later } = await desk();
    await open('btc', 50_000);
    const { id, stopLossPrice } = portfolio.getPosition('btc')!;
    later();
    await manager.adjustPosition(id, stopLossPrice! + 100);
    expect(hl.stops('BTC').map((o) => Number(o.triggerPx))).toEqual([stopLossPrice! + 100]);
    later();
    await manager.adjustPosition('btc', stopLossPrice! + 200);
    expect(hl.stops('BTC').map((o) => Number(o.triggerPx))).toEqual([stopLossPrice! + 200]);
  });

  it('never makes the risk larger, on the screen or on the exchange', async () => {
    const { manager, portfolio, open, later } = await desk();
    await open('btc', 50_000);
    const { id, stopLossPrice, takeProfitPrice } = portfolio.getPosition('btc')!;
    later();
    await manager.adjustPosition(id, stopLossPrice! - 1_000, takeProfitPrice! - 100);
    expect(portfolio.getPosition('btc')!.stopLossPrice).toBe(stopLossPrice);
    expect(hl.stops('BTC').map((o) => Number(o.triggerPx))).toEqual([stopLossPrice]);
    expect(hl.targets('BTC').map((o) => Number(o.triggerPx))).toEqual([takeProfitPrice! - 100]);
  });
});
