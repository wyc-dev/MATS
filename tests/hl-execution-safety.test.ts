import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { priceText, sizeText, worstPriceText } from '../src/trading/hl-numbers.ts';
import { MonotonicNonceStore } from '../src/trading/hl-nonce.ts';
import { signAction } from '../src/trading/hl-signing.ts';
import { hlExchangeFetch } from '../src/utils/hl-global-limiter.ts';
import { HyperliquidEngine } from '../src/trading/hyperliquid-engine.ts';

describe('talking to Hyperliquid', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('writes prices and sizes the way Hyperliquid does', () => {
    // Five figures, whole numbers always, no zeros at the end.
    expect(priceText(123456.78, 5, 'down')).toBe('123456');
    expect(priceText(65432.9, 5, 'down')).toBe('65432');
    expect(priceText(65432.9, 5, 'up')).toBe('65433');
    expect(priceText(0.0733367, 0, 'down')).toBe('0.073336');
    expect(priceText(100.5, 2, 'up')).toBe('100.5');
    // Six decimals less those of the size.
    expect(priceText(1.234567, 4, 'down')).toBe('1.23');
    expect(priceText(0.0000012, 0, 'up')).toBe('0.000002');
    expect(() => priceText(0.0000001, 0, 'down')).toThrow(/smallest/);
    // A size is never more than asked for.
    expect(sizeText(1.2399, 2)).toBe('1.23');
    expect(sizeText(0.1 + 0.2, 5)).toBe('0.3');
    expect(sizeText(1e-7, 7)).toBe('0.0000001');
    expect(sizeText(1_234_567, 0)).toBe('1234567');
    expect(() => sizeText(0.001, 2)).toThrow(/smallest/);
    expect(() => sizeText(NaN, 2)).toThrow(/Not an amount/);
    // A stop that was reached is filled up to 10 % beyond it.
    expect(worstPriceText('100', 'sell', 2)).toBe('90');
    expect(worstPriceText('100', 'buy', 2)).toBe('110');
  });

  it('signs an order the way the official program does', () => {
    // From the tests of hyperliquid-python-sdk (test_l1_action_signing_matches, mainnet).
    const key = '0x0123456789012345678901234567890123456789012345678901234567890123';
    expect(signAction(key, { type: 'dummy', num: 100000000000 }, 0)).toEqual({
      r: '0x53749d5b30552aeb2fca34b530185976545bb22d0b3ce6f62e31be961a59298',
      s: '0x755c40ba9bf05223521753995abb2f73ab3229be8ec921f350cb447e384d8ed8',
      v: 27,
    });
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
    expect(store2.next(1_700_000_000_000)).toBe(1_700_000_000_003);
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

  it('reads the waiting orders, and takes back only those of MATS', async () => {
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

    const open = await hl.getOpenOrders();
    expect(open[0]).toMatchObject({ coin: 'BTC', oid: 101, triggerPx: '60000', tpsl: 'sl', cloid: matsCloid, reduceOnly: true });
    expect(open[1]).toMatchObject({ oid: 202, limitPx: '50000', reduceOnly: false });
    expect(open[1]!.triggerPx).toBeUndefined();

    expect(await hl.cancelOurOrders('btc')).toBe(1);
    const exchangeCall = calls.find((c) => c.url.includes('/exchange'));
    expect(exchangeCall).toBeDefined();
    expect((exchangeCall!.body['action'] as { cancels: Array<{ a: number; o: number }> }).cancels).toEqual([
      { a: 0, o: 101 },
    ]);
  }, 15_000);

  it('adds the account up as Hyperliquid itself does, and never from half an answer', async () => {
    const part = (value: number, used: number, withdrawable: number) => ({ marginSummary: { accountValue: String(value), totalMarginUsed: String(used) }, withdrawable: String(withdrawable), assetPositions: [] });
    const read = (main: object, xyz: object | null, total: number, hold: number) => {
      vi.stubGlobal('fetch', async (_: unknown, init: RequestInit) => {
        const { type, dex } = JSON.parse(String(init.body)) as { type: string; dex?: string };
        const answer = type === 'spotClearinghouseState' ? { balances: [{ coin: 'USDC', total: String(total), hold: String(hold) }] } : dex ? xyz : main;
        return new Response(JSON.stringify(answer), { status: answer ? 200 : 500 });
      });
      return new HyperliquidEngine('0x0', '').getBalance();
    };
    // Each part with money of its own, beside the cash; 10 of that wait in an order.
    expect(await read(part(500, 50, 430), part(100, 20, 75), 40, 10)).toMatchObject({ total: 630, free: 535, marginUsed: 70 });
    // One balance for everything: what stands in a trade is a part of it, and is held there.
    expect(await read(part(0, 0, 0), part(120, 118, 0), 1000, 120)).toMatchObject({ total: 1000, free: 880, marginUsed: 118 });
    await expect(read(part(500, 50, 430), null, 40, 0)).rejects.toThrow(/500/);
  }, 20_000);
});
