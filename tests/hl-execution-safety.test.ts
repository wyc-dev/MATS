import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  roundPrice,
  roundSize,
  triggerMarketLimitPrice,
  slippagePrice,
  numberToPlainDecimal,
  HyperliquidRoundingError,
} from '../src/trading/hl-rounding.ts';
import { MonotonicNonceStore } from '../src/trading/hl-nonce.ts';
import { volatilityProtection } from '../src/risk/volatility-protection.ts';
import {
  halfInitialMarginBps,
  estimateIsolatedLiquidationPrice,
  safePerpLeverage,
} from '../src/risk/perp-leverage-safety.ts';
import { RiskEngine } from '../src/risk/engine.ts';
import { hlExchangeFetch } from '../src/utils/hl-global-limiter.ts';
import { HyperliquidEngine } from '../src/trading/hyperliquid-engine.ts';
import type { Portfolio } from '../src/types/index.ts';

describe('Hyperliquid execution safety and risk guards', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('rounds perp prices, sizes, trigger limits, and slippage bounds with exact decimals', () => {
    // 5 sig figs + integer exception + trailing zeros stripped
    expect(roundPrice('123456.78', { kind: 'perp', szDecimals: 5, direction: 'down' })).toBe('123456');
    expect(roundPrice('65432.9', { kind: 'perp', szDecimals: 5, direction: 'down' })).toBe('65432');
    expect(roundPrice('0.0733367', { kind: 'perp', szDecimals: 0, direction: 'down' })).toBe('0.073336');
    expect(roundPrice('100.5000', { kind: 'perp', szDecimals: 2, direction: 'up' })).toBe('100.5');

    // szDecimals cap: perp max decimals = 6 - szDecimals
    expect(roundPrice('1.234567', { kind: 'perp', szDecimals: 4, direction: 'down' })).toBe('1.23');

    // Sizes always snap down and reject zero result
    expect(roundSize('1.2399', 2)).toBe('1.23');
    expect(() => roundSize('0.001', 2)).toThrowError(HyperliquidRoundingError);

    // Market trigger limit = trigger * (1 +/- 10%) rounded outward
    expect(triggerMarketLimitPrice('100', 'sell', { kind: 'perp', szDecimals: 2 })).toBe('90');
    expect(triggerMarketLimitPrice('100', 'buy', { kind: 'perp', szDecimals: 2 })).toBe('110');

    // IOC slippage bound rounds inward and rejects collapsing onto reference
    expect(slippagePrice('100', 'buy', 50, { kind: 'perp', szDecimals: 2 })).toBe('100.5');
    expect(() => slippagePrice('0.00013', 'buy', 50, { kind: 'perp', szDecimals: 0 })).toThrowError(
      /rounds onto or past the reference/,
    );

    // Plain decimal avoids scientific notation
    expect(numberToPlainDecimal(1e-7)).toBe('0.0000001');
  });

  it('persists strictly monotonic nonces across bursts, backward clocks, and restarts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mats-nonce-'));
    tempDirs.push(dir);
    const file = join(dir, 'hl-nonce.json');

    const store1 = new MonotonicNonceStore(file);
    const n1 = store1.next(1_700_000_000_000);
    const n2 = store1.next(1_700_000_000_000);
    const n3 = store1.next(1_600_000_000_000); // clock jumped backward
    expect(n1).toBe(1_700_000_000_000);
    expect(n2).toBe(1_700_000_000_001);
    expect(n3).toBe(1_700_000_000_002);

    const store2 = new MonotonicNonceStore(file);
    expect(store2.current()).toBe(1_700_000_000_002);
    expect(store2.next(1_700_000_000_000)).toBe(1_700_000_000_003);
  });

  it('sizes volatility protection with fixed loss budget and 2.5:1 reward ratio', () => {
    expect(volatilityProtection(null)).toBeNull();
    expect(volatilityProtection(0)).toBeNull();
    expect(volatilityProtection(-10)).toBeNull();
    expect(volatilityProtection(30)).toEqual({ stopLossBps: 200, takeProfitBps: 500, sizeBps: 10_000 });
    expect(volatilityProtection(100)).toEqual({ stopLossBps: 400, takeProfitBps: 1_000, sizeBps: 5_000 });
    expect(volatilityProtection(500)).toEqual({ stopLossBps: 1_000, takeProfitBps: 2_500, sizeBps: 2_000 });
  });

  it('computes isolated liquidation prices and caps leverage safely', () => {
    expect(halfInitialMarginBps(40)).toBe(125);
    expect(halfInitialMarginBps(10)).toBe(500);

    const longLiq = estimateIsolatedLiquidationPrice({
      entryPrice: 100,
      side: 'long',
      leverage: 10,
      maintenanceMarginBps: 125,
      takerFeeBps: 5,
    });
    const shortLiq = estimateIsolatedLiquidationPrice({
      entryPrice: 100,
      side: 'short',
      leverage: 10,
      maintenanceMarginBps: 125,
      takerFeeBps: 5,
    });
    expect(longLiq).not.toBeNull();
    expect(shortLiq).not.toBeNull();
    expect(longLiq!).toBeLessThan(100);
    expect(shortLiq!).toBeGreaterThan(100);

    // Lowered by venue maxLeverage when requested > maxLeverage
    expect(
      safePerpLeverage({ requested: 10, maxLeverage: 5, maintenanceMarginBps: 1000, takerFeeBps: 5 }),
    ).toEqual({ leverage: 5, lowered: 'venue_maximum' });

    // Lowered because liquidation would sit inside stop + buffer
    const tight = safePerpLeverage({
      requested: 10,
      maxLeverage: 40,
      maintenanceMarginBps: 125,
      takerFeeBps: 5,
      stopLossBps: 1000,
    });
    expect(tight).not.toBeNull();
    expect(tight!.leverage).toBeLessThan(10);
    expect(tight!.lowered).toBe('liquidation_inside_stop');

    // Refused when even 1x cannot clear the stop buffer
    expect(
      safePerpLeverage({
        requested: 5,
        maxLeverage: 10,
        maintenanceMarginBps: 500,
        takerFeeBps: 5,
        stopLossBps: 9500,
      }),
    ).toBeNull();
  });

  it('fails closed on zero equity, clamps size, and caps notional by maxLeverage in RiskEngine', () => {
    const engine = new RiskEngine({ maxPositionSizePct: 0.2, maxLeverage: 2, dailyLossLimitPct: 0.05 });

    const zeroEquityPortfolio = {
      balance: 0,
      totalEquity: 0,
      dailyPnl: -10,
      maxDrawdownPct: 0,
      positions: new Map(),
    } as unknown as Portfolio;
    const refused = engine.assessTrade(zeroEquityPortfolio, 'buy', 0.1, 100, 0.01);
    expect(refused.allowed).toBe(false);
    expect(refused.vetoed).toBe(true);
    expect(refused.concerns.some((c) => c.type === 'daily_loss_exceeded' && c.severity === 'critical')).toBe(true);

    const healthyPortfolio = {
      balance: 10_000,
      totalEquity: 10_000,
      dailyPnl: 0,
      maxDrawdownPct: 0,
      positions: new Map(),
    } as unknown as Portfolio;
    const oversized = engine.assessTrade(healthyPortfolio, 'buy', 0.5, 100, 0.01);
    expect(oversized.adjustedPositionSize).toBe(0.2);
    expect(oversized.concerns.some((c) => c.type === 'position_size_too_large' && c.severity === 'high')).toBe(true);

    // Tight stop would ask for huge notional; capped at equity * maxLeverage = 20_000 -> qty 200 @ $100
    const sized = engine.calculatePositionSize(10_000, 100, 99.9, 0.01, 1.0);
    expect(sized.quantity).toBeCloseTo(200, 6);
  });

  it('never blind-retries hlExchangeFetch on rejection or 500', async () => {
    const rejectFetch = vi.fn().mockRejectedValue(new Error('AbortError'));
    vi.stubGlobal('fetch', rejectFetch);
    await expect(hlExchangeFetch('https://api.hyperliquid.xyz/exchange', { method: 'POST' }, 500)).rejects.toThrow(
      'AbortError',
    );
    expect(rejectFetch).toHaveBeenCalledTimes(1);

    const err500Fetch = vi.fn().mockResolvedValue(new Response('fail', { status: 500 }));
    vi.stubGlobal('fetch', err500Fetch);
    const res = await hlExchangeFetch('https://api.hyperliquid.xyz/exchange', { method: 'POST' }, 500);
    expect(res.status).toBe(500);
    expect(err500Fetch).toHaveBeenCalledTimes(1);
  });

  it('uses frontendOpenOrders, refuses symbol-less cancelOrder, and only cancels MATS-cloid orders', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const matsCloid = '0x6d617473000000000000000000000001';
    const manualCloid = '0xdeadbeef000000000000000000000002';

    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      calls.push({ url: String(url), body });

      if (body['type'] === 'meta') {
        if (body['dex'] === 'xyz') return new Response(JSON.stringify({ universe: [] }), { status: 200 });
        return new Response(
          JSON.stringify({
            universe: [{ name: 'BTC', szDecimals: 5, pxDecimals: 1, maxLeverage: 40 }],
          }),
          { status: 200 },
        );
      }
      if (body['type'] === 'frontendOpenOrders') {
        if (body['dex'] === 'xyz') return new Response(JSON.stringify([]), { status: 200 });
        return new Response(
          JSON.stringify([
            {
              coin: 'BTC',
              side: 'A',
              sz: '0.01',
              oid: 101,
              limitPx: '54000',
              cloid: matsCloid,
              reduceOnly: true,
              isTrigger: true,
              triggerPx: '60000',
              orderType: 'Stop Market',
            },
            {
              coin: 'BTC',
              side: 'B',
              sz: '0.02',
              oid: 202,
              limitPx: '50000',
              cloid: manualCloid,
              reduceOnly: false,
              isTrigger: false,
              triggerPx: '0.0',
              orderType: 'Limit',
            },
          ]),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ status: 'ok', response: { data: { statuses: ['success'] } } }),
        { status: 200 },
      );
    });
    vi.stubGlobal('fetch', mockFetch);

    const hl = new HyperliquidEngine('0x0000000000000000000000000000000000000001', '0x' + '11'.repeat(32));

    // Refuses cancelOrder without symbol (never touches /exchange)
    expect(await hl.cancelOrder('101')).toBe(false);
    expect(calls.some((c) => c.url.includes('/exchange'))).toBe(false);

    // Parses frontendOpenOrders fields accurately (triggerPx != limitPx, tpsl === 'sl', cloid preserved)
    const open = await hl.getOpenOrders();
    expect(calls.some((c) => c.body['type'] === 'frontendOpenOrders')).toBe(true);
    expect(open[0]).toMatchObject({
      coin: 'BTC',
      oid: 101,
      orderType: 'trigger',
      triggerPx: '60000',
      tpsl: 'sl',
      cloid: matsCloid,
      reduceOnly: true,
    });

    // cancelAllOrdersForSymbol cancels only oid 101 (MATS cloid), skipping manual oid 202
    const cancelled = await hl.cancelAllOrdersForSymbol('BTC');
    expect(cancelled).toBe(1);
    const exchangeCall = calls.find((c) => c.url.includes('/exchange'));
    expect(exchangeCall).toBeDefined();
    expect((exchangeCall!.body['action'] as { cancels: Array<{ a: number; o: number }> }).cancels).toEqual([
      { a: 0, o: 101 },
    ]);
  }, 15_000);
});
