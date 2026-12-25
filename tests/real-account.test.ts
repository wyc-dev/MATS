import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addressOfPrivateKey,
  lookUpHyperliquidKey,
  normalizePrivateKey,
} from '../src/trading/hyperliquid-account.ts';
import { TradingManager } from '../src/trading/trading-manager.ts';
import { PortfolioTracker } from '../src/trading/portfolio.ts';
import { PaperTradingEngine } from '../src/trading/paper-engine.ts';
import { RiskEngine } from '../src/risk/engine.ts';
import { HyperliquidEngine } from '../src/trading/hyperliquid-engine.ts';
import { APIServer, isLocalHostHeader } from '../src/api-server.ts';
import type { Order } from '../src/types/index.ts';

// Key number 1: a published test value that belongs to nobody.
const KEY = `0x${'0'.repeat(63)}1`;
const ADDRESS = '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf';
const MAIN = `0x${'ab'.repeat(20)}`;

describe('whose key is this?', () => {
  const answering = (body: unknown, httpStatus = 200) => {
    const sent: string[] = [];
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      sent.push(String(init?.body));
      return new Response(JSON.stringify(body), { status: httpStatus });
    }) as typeof fetch;
    return { sent, fetchImpl };
  };

  it('derives the public address and accepts only a real key', () => {
    expect(addressOfPrivateKey(KEY)).toBe(ADDRESS);
    expect(normalizePrivateKey(KEY.slice(2).toUpperCase())).toBe(KEY);
    for (const bad of ['', '0x123', ADDRESS, `0x${'0'.repeat(64)}`, `0x${'f'.repeat(64)}`, 'word '.repeat(12)]) {
      expect(normalizePrivateKey(bad)).toBeNull();
    }
  });

  it('finds the account behind an API wallet, and sends the address only', async () => {
    const { sent, fetchImpl } = answering({ role: 'agent', data: { user: MAIN } });
    expect(await lookUpHyperliquidKey(KEY, fetchImpl)).toEqual({ kind: 'api_wallet', account: MAIN });
    expect(sent).toEqual([JSON.stringify({ type: 'userRole', user: ADDRESS })]);
    expect(sent.join()).not.toContain(KEY.slice(2));
  });

  it('tells the main wallet, an unknown key and no answer apart', async () => {
    expect(await lookUpHyperliquidKey(KEY, answering({ role: 'user' }).fetchImpl)).toEqual({ kind: 'main_wallet', account: ADDRESS });
    expect(await lookUpHyperliquidKey(KEY, answering({ role: 'missing' }).fetchImpl)).toEqual({ kind: 'unknown_key' });
    expect(await lookUpHyperliquidKey(KEY, answering({}, 500).fetchImpl)).toEqual({ kind: 'unreachable' });
    expect(await lookUpHyperliquidKey('hello', answering({ role: 'user' }).fetchImpl)).toEqual({ kind: 'not_a_key' });
  });
});

describe('real money is counted from the real account', () => {
  afterEach(() => vi.restoreAllMocks());

  const realManager = () => {
    const portfolio = new PortfolioTracker();
    const risk = new RiskEngine();
    const manager = new TradingManager(
      { tradeMode: 'real', exchange: 'hyperliquid', hyperliquidWalletAddress: MAIN, hyperliquidPrivateKey: KEY },
      portfolio,
      risk,
      new PaperTradingEngine(portfolio, risk),
    );
    manager.setMaxPortionPct(0.5);
    return manager;
  };
  const balance = (total: number) => ({ free: total, locked: 0, total, unrealizedPnl: 0, marginUsed: 0 });
  const buy = { action: 'buy' as const, symbol: 'btc', positionSizePct: 0.1, leverage: 5, entryPrice: 100, rationale: 't', urgency: 'soon' as const };

  it.each([
    [200, 0.2], // 10 % of 200 dollars, not of the 1,000 practice dollars
    [5_000, 5],
  ])('10 %% of a %d dollar account', async (total, quantity) => {
    vi.spyOn(HyperliquidEngine.prototype, 'getBalance').mockResolvedValue(balance(total));
    const sent: Order[] = [];
    vi.spyOn(HyperliquidEngine.prototype, 'placeOrder').mockImplementation(async (order: Order) => {
      sent.push(order);
      return { success: false, error: 'stop here' } as never;
    });
    await realManager().executeDecision(buy);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.quantity).toBeCloseTo(quantity, 10);
  });

  it('practice counts the deposits like real trading: 10 % of 1,000 dollars at 10x is a 10 dollar deposit', async () => {
    const portfolio = new PortfolioTracker();
    const paper = new PaperTradingEngine(portfolio, new RiskEngine());
    paper.setMaxPortionPct(0.1);
    const opened: number[] = [];
    for (const [i, symbol] of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'].entries()) {
      paper.updatePrice(symbol, 100);
      const [report] = await paper.executeDecision({ ...buy, symbol, leverage: 10 });
      if (!report!.error) opened.push(i);
    }
    // 100 dollars of deposits allowed = ten trades of 100 dollars each, not one.
    expect(opened.length).toBeGreaterThanOrEqual(10);
    expect(portfolio.getPosition('a')!.quantity * 100).toBeCloseTo(100, 0);
  });

  it('sends no order when Hyperliquid refuses the leverage: the old setting could be 40x on the whole account', async () => {
    const sent: string[] = [];
    let accept = false;
    vi.stubGlobal('fetch', vi.fn(async (url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { type?: string; dex?: string; action?: { type: string } };
      const answer = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
      if (String(url).endsWith('/exchange')) {
        sent.push(body.action!.type);
        if (body.action!.type === 'updateLeverage') return answer(accept ? { status: 'ok', response: { type: 'default' } } : { status: 'err', response: 'refused' });
        return answer({ status: 'ok', response: { type: 'order', data: { statuses: [{ filled: { oid: 1, totalSz: '0.001', avgPx: '100' } }] } } });
      }
      if (body.type === 'meta') return answer({ universe: body.dex === 'xyz' ? [] : [{ name: 'BTC', szDecimals: 5, pxDecimals: 1, maxLeverage: 40 }] });
      if (body.type === 'l2Book') return answer({ levels: [[{ px: '99', sz: '1', n: 1 }], [{ px: '101', sz: '1', n: 1 }]] });
      return answer({});
    }));
    const engine = new HyperliquidEngine(MAIN, KEY);
    const order = { id: 'o1', symbol: 'btc', side: 'buy', type: 'market', quantity: 1, price: 100, metadata: { leverage: 5 } } as unknown as Order;
    const refused = await engine.placeOrder(order);
    expect(refused.success).toBe(false);
    expect(sent).toEqual(['updateLeverage']);
    accept = true;
    expect((await engine.placeOrder(order)).success).toBe(true);
    expect(sent).toEqual(['updateLeverage', 'updateLeverage', 'order']);
    vi.unstubAllGlobals();
  });

  it('sends no order, and shows no amount, when the balance is not known', async () => {
    vi.spyOn(HyperliquidEngine.prototype, 'getBalance').mockRejectedValue(new Error('no answer'));
    const place = vi.spyOn(HyperliquidEngine.prototype, 'placeOrder');
    const manager = realManager();
    expect(await manager.executeDecision(buy)).toMatchObject({ success: false, error: expect.stringContaining('balance') });
    expect(place).not.toHaveBeenCalled();
    await expect(manager.getBalance()).rejects.toThrow('could not be read');
  });

  it('a part of the account that does not answer makes the whole balance unknown', async () => {
    vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { type: string; dex?: string };
      if (body.dex === 'xyz') return new Response('bad', { status: 400 });
      return new Response(
        JSON.stringify(
          body.type === 'spotClearinghouseState'
            ? { balances: [] }
            : { marginSummary: { accountValue: '100', totalMarginUsed: '0' }, withdrawable: '100', assetPositions: [] },
        ),
      );
    });
    try {
      await expect(new HyperliquidEngine(MAIN, KEY).getBalance()).rejects.toThrow('xyz');
    } finally {
      vi.unstubAllGlobals();
    }
  }, 30_000);

  it('the account cannot be changed while real trading is on', () => {
    const manager = realManager();
    expect(() => manager.setHyperliquidAccount('', '')).toThrow();
    manager.setTradeMode('paper');
    manager.setHyperliquidAccount('', '');
    expect(manager.getHyperliquidAccount()).toEqual({ walletAddress: '', privateKey: '' });
    expect(manager.ensureHyperliquidEngine()).toBe(false);
  });
});

describe('only this computer may talk to the local server', () => {
  it('knows its own names', () => {
    for (const own of ['localhost:3456', '127.0.0.1:3456', '[::1]:3456', 'localhost', undefined]) expect(isLocalHostHeader(own)).toBe(true);
    for (const other of ['evil.example:3456', '127.0.0.1.evil.example', 'localhost.evil.example:80']) expect(isLocalHostHeader(other)).toBe(false);
  });

  it('refuses a web page that points its own name at this computer', async () => {
    const http = await import('node:http');
    const api = new APIServer(0, '127.0.0.1');
    api.start();
    const server = (api as unknown as { server: import('node:http').Server }).server;
    await new Promise<void>((r) => (server.listening ? r() : server.once('listening', () => r())));
    const port = (server.address() as { port: number }).port;
    const ask = (host: string) =>
      new Promise<number>((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path: '/api/status', headers: { Host: host } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }).on('error', reject);
      });
    try {
      expect(await ask(`evil.example:${port}`)).toBe(403);
      expect(await ask(`localhost:${port}`)).toBe(200);
    } finally {
      await api.stop();
    }
  });
});
