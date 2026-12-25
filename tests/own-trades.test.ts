// What the user opened on Hyperliquid's own page, or with another program, belongs to the user.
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
  const { runLocalSltpWatchTask } = await import('../src/runtime/sltp-watcher.ts');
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
  const later = () => {
    vi.setSystemTime(Date.now() + 60_000);
    engine.clearCaches();
  };
  /** What every round does before the agents think: look what is open, close what has passed its stop, put missing stops back. */
  const round = async (price: number) => {
    later();
    await manager.syncExchangePositions();
    await runLocalSltpWatchTask({
      engine: engine as never,
      portfolio,
      unprotectedWarnMap: new Map(),
      totalCycles: 1,
      gateOutcomeTracker: { record: () => undefined } as never,
      getMarkPriceStrict: () => price,
      closeTrade: (symbol: string) => manager.closePosition(symbol),
    });
    await manager.syncSLTP();
  };
  const buy = (price: number) =>
    manager.executeDecision({ action: 'buy', symbol: 'btc', positionSizePct: 0.2, leverage: 2, entryPrice: price, stopLossPct: 0.03, takeProfitPct: 0.06, rationale: 't', urgency: 'soon' });
  return { manager, portfolio, buy, round, later };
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
    const { manager, portfolio, round } = await desk();
    hl.byHand('BTC', true, 0.01);
    hl.price('BTC', now);
    for (let i = 0; i < 3; i++) await round(now);
    expect(hl.positions.get('BTC')?.size).toBe(0.01);
    expect(hl.sent).toEqual([]);
    expect(portfolio.hasPosition('btc')).toBe(false);
    expect(await manager.getPositions()).toEqual([]);
    expect(manager.getUsersTrades()).toEqual([{ symbol: 'btc', side: 'buy' }]);
  });

  it('keep MATS out of the same market, and only out of that one', async () => {
    const { manager, portfolio, buy, round } = await desk();
    hl.byHand('ETH', false, 0.1);
    expect(await buy(50_000)).toMatchObject({ success: true });
    vi.setSystemTime(Date.now() + 60_000);
    hl.byHand('BTC', false, hl.positions.get('BTC')!.size); // the user closes the trade of MATS …
    hl.byHand('BTC', false, 0.02); // … and goes the other way
    await round(50_000);
    expect(portfolio.getClosedRealTrades()).toHaveLength(1);
    const answer = await buy(50_000);
    expect(answer.success).toBe(false);
    expect(answer.error).toMatch(/^\[own-trade\]/);
    expect(hl.positions.get('BTC')?.size).toBe(-0.02);
    expect(manager.getUsersTrades()).toEqual(expect.arrayContaining([{ symbol: 'eth', side: 'sell' }, { symbol: 'btc', side: 'sell' }]));
  });

  it('are not closed in place of a trade of MATS that has just ended', async () => {
    const { manager, portfolio, buy, round, later } = await desk();
    await buy(50_000);
    vi.setSystemTime(Date.now() + 60_000);
    hl.trigger('BTC', 48_500); // the stop of MATS
    hl.price('BTC', 48_400);
    hl.byHand('BTC', true, 0.03); // the user opens an own trade there before MATS looks again
    later();
    expect(await manager.closePosition('btc')).toBe(false);
    await manager.adjustPosition('btc', 48_000, 60_000);
    expect(hl.positions.get('BTC')).toMatchObject({ size: 0.03, entry: 48_400 });
    expect(hl.stops('BTC')).toEqual([]);
    await round(48_400);
    expect(portfolio.hasPosition('btc')).toBe(false);
    expect(portfolio.getClosedRealTrades().at(-1)).toMatchObject({ exitPrice: 48_500 });
    expect(hl.positions.get('BTC')?.size).toBe(0.03);
  });

  it('are told apart from a trade of MATS whose answer was lost', async () => {
    const { portfolio, buy, round } = await desk();
    hl.lost = (a) => a.type === 'order' && !a.orders[0]!.t.trigger;
    hl.silent = (q) => q.type === 'userFills'; // and nobody tells what became of it
    expect((await buy(50_000)).success).toBe(false);
    expect(hl.positions.has('BTC')).toBe(true); // it was carried out all the same
    hl.lost = () => false;
    hl.silent = () => false;
    await round(50_000);
    expect(portfolio.hasPosition('btc')).toBe(true);
    expect(hl.stops('BTC')).toHaveLength(1);
  }, 20_000);

  it('are told apart by a new installation, which also keeps the stop that is already there', async () => {
    const first = await desk();
    await first.manager.executeDecision({ action: 'buy', symbol: 'btc', positionSizePct: 0.3, leverage: 3, entryPrice: 50_000, stopLossPct: 0.05, takeProfitPct: 0.1, rationale: 't', urgency: 'soon' });
    const placed = () => [...hl.stops('BTC'), ...hl.targets('BTC')].map((o) => o.triggerPx);
    const before = placed();
    expect(before).toHaveLength(2);
    hl.byHand('ETH', true, 0.1);
    vi.resetModules();
    const second = await desk(); // the data folder is gone
    hl.price('BTC', 49_000);
    await second.round(49_000);
    expect(second.portfolio.hasPosition('btc')).toBe(true);
    expect(second.portfolio.hasPosition('eth')).toBe(false);
    expect(placed()).toEqual(before);
    expect(hl.positions.size).toBe(2);
  });

  it('are not guessed at when Hyperliquid gives no history: nothing is touched', async () => {
    const { portfolio, round } = await desk();
    hl.byHand('BTC', true, 0.01);
    hl.price('BTC', 40_000);
    hl.silent = (q) => q.type === 'userFills';
    await round(40_000);
    expect(hl.positions.get('BTC')?.size).toBe(0.01);
    expect(hl.sent).toEqual([]);
    expect(portfolio.hasPosition('btc')).toBe(false);
  });

  it('added to a trade of MATS leave it a trade of MATS', async () => {
    const { portfolio, buy, round } = await desk();
    await buy(50_000);
    vi.setSystemTime(Date.now() + 60_000);
    hl.price('BTC', 50_500);
    hl.byHand('BTC', true, 0.002);
    await round(50_500);
    expect(portfolio.getPosition('btc')?.quantity).toBe(hl.positions.get('BTC')?.size);
    expect(hl.stops('BTC')).toHaveLength(1);
  });
});
