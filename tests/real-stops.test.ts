import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHyperliquid } from './fake-hyperliquid.ts';

// The real limiter waits 0.4 seconds before every question.
vi.mock('../src/utils/hl-global-limiter.ts', () => {
  const ask = (url: string, init?: RequestInit) => fetch(url, init);
  return { hlRateLimitedFetch: ask, hlExchangeFetch: ask };
});

const KEY = `0x${'0'.repeat(63)}1`; // a published test value that belongs to nobody
const ACCOUNT = `0x${'ab'.repeat(20)}`;
const MARKETS = [
  { name: 'BTC', szDecimals: 5, maxLeverage: 40, price: 50_000 },
  { name: 'DOGE', szDecimals: 0, price: 0.1 },
  { name: 'xyz:NVDA', szDecimals: 3, price: 180 },
];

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
  const engine = manager.getEngineForExchange('hyperliquid') as unknown as {
    clearCaches(): void;
    adjustPosition(symbol: string, sl?: number, tp?: number): Promise<boolean>;
  };
  const buy = (symbol: string, price: number, share = 0.2) =>
    manager.executeDecision({ action: 'buy', symbol, positionSizePct: share, leverage: 2, entryPrice: price, stopLossPct: 0.03, takeProfitPct: 0.06, rationale: 't', urgency: 'soon' });
  /** What every round does before the agents think, some time after the last one. */
  const round = async () => {
    vi.setSystemTime(Date.now() + 60_000);
    engine.clearCaches();
    await manager.syncExchangePositions();
    await manager.syncSLTP();
  };
  return { manager, engine, portfolio, buy, round };
}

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
    const { buy, round } = await desk();
    expect(await buy('doge', 0.1)).toMatchObject({ success: true });
    const placed = hl.stops('DOGE').map((o) => o.triggerPx);
    const targets = hl.targets('DOGE').map((o) => o.triggerPx);
    expect(placed).toHaveLength(1);
    for (let i = 0; i < 3; i++) await round();
    expect(hl.stops('DOGE').map((o) => o.triggerPx)).toEqual(placed);
    expect(hl.targets('DOGE').map((o) => o.triggerPx)).toEqual(targets);
  });

  it('refused by the exchange three times: the trade is closed again and not called a success', async () => {
    hl.refuse = (a) => (a.type === 'order' && a.orders[0]!.t.trigger ? 'Invalid TP/SL price.' : null);
    const { buy } = await desk();
    expect((await buy('btc', 50_000)).success).toBe(false);
    expect(hl.positions.size).toBe(0);
  }, 20_000);

  it('is put back in a market whose price is below one dollar', async () => {
    const { buy, round } = await desk();
    await buy('doge', 0.1);
    hl.orders = hl.orders.filter((o) => o.tpsl !== 'sl'); // somebody deleted it on the exchange's page
    await round();
    expect(hl.stops('DOGE')).toHaveLength(1);
  });

  it('is never missing while it is being moved', async () => {
    const { engine, buy } = await desk();
    await buy('btc', 50_000);
    const target = hl.targets('BTC').map((o) => o.oid);
    hl.unprotected.length = 0;
    vi.setSystemTime(Date.now() + 60_000);
    expect(await engine.adjustPosition('btc', 49_300)).toBe(true);
    expect(hl.stops('BTC').map((o) => o.triggerPx)).toEqual(['49300']);
    expect(hl.unprotected).toEqual([]);
    expect(hl.targets('BTC').map((o) => o.oid)).toEqual(target); // nobody asked to move the target
  });

  it('stays as it was when the exchange refuses the new one', async () => {
    const { engine, buy } = await desk();
    await buy('btc', 50_000);
    const before = hl.stops('BTC').map((o) => o.triggerPx);
    hl.refuse = (a) => (a.type === 'order' ? 'refused' : null);
    vi.setSystemTime(Date.now() + 60_000);
    expect(await engine.adjustPosition('btc', 49_300)).toBe(false);
    expect(hl.stops('BTC').map((o) => o.triggerPx)).toEqual(before);
  });

  it('stays when the closing order is refused', async () => {
    const { manager, buy } = await desk();
    await buy('btc', 50_000);
    hl.refuse = (a) => (a.type === 'order' ? 'refused' : null);
    vi.setSystemTime(Date.now() + 60_000);
    expect(await manager.closePosition('btc')).toBe(false);
    expect(hl.positions.has('BTC')).toBe(true);
    expect(hl.stops('BTC')).toHaveLength(1);
  });

  it("leaves the user's own orders alone", async () => {
    const { buy, round } = await desk();
    await buy('btc', 50_000);
    const own = [54_000, 55_000, 56_000].map((px) => hl.ownOrder({ coin: 'BTC', side: 'A', sz: '0.001', triggerPx: String(px), tpsl: 'tp' }));
    await round();
    expect(hl.orders.map((o) => o.oid)).toEqual(expect.arrayContaining(own));
    expect(hl.stops('BTC')).toHaveLength(1);
  });

  it('of a fixed rule keeps its size, its wide stop and its target, whatever the limits for the AI team are', async () => {
    const { manager, buy, round } = await desk();
    manager.setMaxPortionPct(0.05);
    const answer = await manager.executeDecision({
      action: 'sell', symbol: 'btc', positionSizePct: 0.5, leverage: 3, entryPrice: 50_000, stopLossPct: 0.1, takeProfitPct: 0.25, exact: true, rationale: 't', urgency: 'soon',
    });
    expect(answer).toMatchObject({ success: true });
    expect(hl.positions.get('BTC')).toEqual({ size: -0.01, entry: 50_000, leverage: 3 });
    for (let i = 0; i < 2; i++) await round();
    expect(hl.stops('BTC').map((o) => o.triggerPx)).toEqual(['55000']);
    expect(hl.targets('BTC').map((o) => o.triggerPx)).toEqual(['37500']);
    expect((await buy('doge', 0.1)).success).toBe(false); // the AI team's own limit still holds
  });

  it('nothing new is opened after a loss limit, and what is open can still be closed', async () => {
    const { manager, buy } = await desk();
    await buy('btc', 50_000);
    let stop: 'daily_loss' | null = 'daily_loss';
    manager.setRealMoneyGuard({ check: async () => stop } as never);
    expect(await buy('doge', 0.1)).toEqual({ success: false, error: '[loss-limit] daily_loss' });
    expect(hl.positions.has('DOGE')).toBe(false);
    expect(await manager.closePosition('btc')).toBe(true);
    stop = null;
    expect((await buy('doge', 0.1)).success).toBe(true);
  });

  it('is taken over from Hyperliquid for a trade the user opened there', async () => {
    const { portfolio, round } = await desk();
    hl.positions.set('BTC', { size: 0.01, entry: 50_000, leverage: 3 });
    const own = hl.ownOrder({ coin: 'BTC', side: 'A', sz: '0.0', triggerPx: '41000', tpsl: 'sl' });
    await round();
    expect(portfolio.getPosition('btc')!.stopLossPrice).toBe(41_000);
    expect(hl.stops('BTC').map((o) => o.oid)).toEqual([own]);
  });

  it('counts every part of a closing: average price and the whole fee', async () => {
    const { portfolio, buy, round } = await desk();
    await buy('btc', 50_000);
    const { size } = hl.positions.get('BTC')!;
    vi.setSystemTime(Date.now() + 60_000);
    hl.positions.delete('BTC');
    for (const [share, px] of [[0.25, 48_600], [0.75, 48_400]] as const) {
      hl.fills.push({ coin: 'BTC', side: 'A', px: String(px), sz: String(size * share), time: Date.now(), fee: String(size * share * px * 0.00045), closedPnl: '0', dir: 'Close Long' });
    }
    await round();
    const [trade] = portfolio.getClosedRealTrades();
    expect(trade!.exitPrice).toBeCloseTo(48_450, 6);
    expect(trade!.pnl).toBeCloseTo(size * (48_450 - 50_000 - (48_450 + 50_000) * 0.00045), 6);
  });

  it('covers what was really bought when only a part of the order was filled', async () => {
    hl.filled = 0.5;
    const { portfolio, buy } = await desk();
    await buy('btc', 50_000);
    const held = hl.positions.get('BTC')!.size;
    expect(held).toBeCloseTo(0.002, 6);
    expect(portfolio.getPosition('btc')!.quantity).toBeCloseTo(held, 6);
    expect(Number(hl.stops('BTC')[0]!.sz)).toBeCloseTo(held, 6);
  });

  it('a trade closed by its stop leaves the screen, also when it was the only one on its part of the exchange', async () => {
    const { portfolio, buy, round } = await desk();
    await buy('btc', 50_000);
    await buy('xyz:NVDA', 180);
    vi.setSystemTime(Date.now() + 60_000);
    hl.trigger('xyz:NVDA', 174.6);
    await round();
    expect(portfolio.hasPosition('xyz:NVDA')).toBe(false);
    expect(portfolio.getClosedRealTrades()).toHaveLength(1);
    expect(portfolio.hasPosition('btc')).toBe(true);
  });

  it('no answer from the exchange does not mean the trades are gone', async () => {
    const { manager, portfolio, buy, round } = await desk();
    await buy('btc', 50_000);
    await buy('xyz:NVDA', 180);
    hl.silent = (q) => q.type === 'clearinghouseState';
    await round();
    expect(portfolio.getOpenSymbols().sort()).toEqual(['btc', 'xyz:NVDA']);
    await expect(manager.getPositions()).rejects.toThrow();
  });
});
