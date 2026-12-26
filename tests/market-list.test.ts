import { describe, expect, it } from 'vitest';
import { Markets, listTradableMarkets } from '../src/data/markets.ts';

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

  it('are found however they are spelled, and written as the exchange writes them', async () => {
    const asked: unknown[] = [];
    const markets = new Markets(async (body) => {
      asked.push(body);
      const { type, dex } = body as { type: string; dex?: string };
      if (type === 'perpConciseAnnotations') throw new Error('no answer');
      return dex ? [{ universe: [{ name: 'xyz:GOLD' }] }, [ctx('4100', '9')]] : [{ universe: [{ name: 'BTC' }, { name: 'kPEPE' }] }, [ctx('50000', '99'), ctx('0.01', '5')]];
    });
    // Without the notes about categories and search words the markets can still be chosen.
    expect((await markets.all()).map((m) => m.symbol)).toEqual(['BTC', 'xyz:GOLD', 'kPEPE']);
    for (const spelled of ['xyz:GOLD', 'GOLD', 'gold', 'XYZ:gold']) expect(markets.find(spelled)?.symbol).toBe('xyz:GOLD');
    expect(['btc', 'kpepe', 'nothing', 'xyz:NEW'].map((s) => markets.officialName(s))).toEqual(['BTC', 'kPEPE', 'NOTHING', 'xyz:NEW']);
    // Two questions at once are one, and the list is good for ten seconds.
    const before = asked.length;
    await Promise.all([markets.all(), markets.all()]);
    expect(asked).toHaveLength(before);
  });
});
