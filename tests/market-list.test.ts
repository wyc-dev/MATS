import { describe, expect, it } from 'vitest';
import { listTradableMarkets } from '../src/market-agent/index.ts';
import { serializePortfolioView, type SerializePortfolioContext } from '../src/runtime/portfolio-presenter.ts';

describe('the markets a user can pick', () => {
  const ctx = (markPx: string | null, dayNtlVlm: string, prevDayPx = '100') => ({ markPx, dayNtlVlm, prevDayPx });

  it('lists open markets only, busiest first, with price and change', () => {
    const list = listTradableMarkets(
      [
        [{ universe: [{ name: 'BTC' }, { name: 'MATIC', isDelisted: true }, { name: 'ETH' }] }, [ctx('110', '50'), ctx('1', '99'), ctx('90', '70')]],
        [{ universe: [{ name: 'xyz:NVDA' }, { name: 'xyz:VIX', isDelisted: true }, { name: 'xyz:EUR' }, { name: 'xyz:NEW' }] }, [ctx('120', '60'), ctx('5', '5'), ctx('1.1', '1'), ctx(null, '0')]],
      ],
      [
        ['xyz:NVDA', { category: 'stocks', keywords: ['nvidia'] }],
        ['xyz:EUR', { category: 'FX' }],
      ],
    );
    expect(list.map((m) => [m.symbol, m.name, m.category])).toEqual([
      ['ETH', 'ETH', 'crypto'],
      ['xyz:NVDA', 'NVDA', 'stocks'],
      ['BTC', 'BTC', 'crypto'],
      ['xyz:EUR', 'EUR', 'fx'],
    ]);
    expect(list[0]!.priceChangePercent).toBeCloseTo(-10);
    expect(list[1]!.keywords).toEqual(['nvidia']);
  });
});

describe('open trades on the screen', () => {
  const trade = (symbol: string, more = {}) => ({ id: symbol, symbol, side: 'buy', quantity: 1, averageEntryPrice: 100, currentPrice: 101, leverage: 2, ...more });
  const shown = (isRealMode: boolean) =>
    serializePortfolioView({
      portfolio: { positions: new Map([['eth', trade('eth', { stopLossPrice: 95 })]]) },
      portfolioTracker: { getRealPositions: () => [trade('BTC')] },
      paperEngine: { getRecentWinLoss: () => ({ winRate: 0, total: 0 }) },
      isRealMode,
      cachedExchangeBalance: null,
      expMemory: undefined,
    } as unknown as SerializePortfolioContext)['positions'] as Record<string, { stopLossPrice?: number }>;

  it('are those of the money in use, never both', () => {
    expect(Object.keys(shown(true))).toEqual(['btc']);
    expect(Object.keys(shown(false))).toEqual(['eth']);
  });

  it('show no stop-loss when it is not known', () => {
    expect(shown(true)['btc']!.stopLossPrice).toBeUndefined();
    expect(shown(false)['eth']!.stopLossPrice).toBe(95);
  });
});
