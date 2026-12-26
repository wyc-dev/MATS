// What Hyperliquid allows in a minute, and who may go first.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const INFO = 'https://api.hyperliquid.xyz/info';
const HOUR = 3_600_000;

describe('questions to Hyperliquid', () => {
  let fetched: Array<{ type: string; at: number }>;
  let answer: (type: string) => Response;
  let ask: (body: Record<string, unknown>) => Promise<Response>;
  let order: () => Promise<Response>;
  const began = Date.UTC(2026, 11, 26);

  beforeEach(async () => {
    vi.useFakeTimers({ now: began });
    vi.resetModules();
    fetched = [];
    answer = () => new Response('[]');
    vi.stubGlobal('fetch', async (_: string, options: RequestInit) => {
      const { type } = JSON.parse(String(options.body)) as { type: string };
      fetched.push({ type, at: Date.now() - began });
      return answer(type);
    });
    const { hlRateLimitedFetch, hlExchangeFetch } = await import('../src/utils/hl-global-limiter.ts');
    ask = (body) => hlRateLimitedFetch(INFO, { method: 'POST', body: JSON.stringify(body) });
    order = () => hlExchangeFetch('https://api.hyperliquid.xyz/exchange', { method: 'POST', body: '{"type":"order"}' });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** A hundred days of hours cost 60 points. */
  const hundredDays = () => ask({ type: 'candleSnapshot', req: { coin: 'BTC', interval: '1h', startTime: Date.now() - 2_400 * HOUR, endTime: Date.now() } });
  const times = (type: string) => fetched.filter((f) => f.type === type).map((f) => f.at);

  it('prices keep below their share of a minute', async () => {
    const all = Array.from({ length: 20 }, hundredDays);
    await vi.advanceTimersByTimeAsync(50_000);
    expect(times('candleSnapshot')).toHaveLength(15);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(times('candleSnapshot')).toHaveLength(20);
    await Promise.all(all);
  });

  it('orders and questions about the account pass the line of prices', async () => {
    const all = Array.from({ length: 20 }, hundredDays);
    await vi.advanceTimersByTimeAsync(5_000);
    void ask({ type: 'userFills', user: '0x1' });
    void ask({ type: 'frontendOpenOrders', user: '0x1' });
    void ask({ type: 'meta' });
    void order();
    await vi.advanceTimersByTimeAsync(1_000);
    for (const type of ['userFills', 'frontendOpenOrders', 'meta', 'order']) expect(times(type)[0]).toBeLessThan(6_000);
    expect(times('candleSnapshot')).toHaveLength(15);
    await vi.advanceTimersByTimeAsync(60_000);
    await Promise.all(all);
  });

  it('a long history costs what it is long', async () => {
    answer = (type) => new Response(JSON.stringify(type === 'userFills' ? Array.from({ length: 2_000 }, () => 0) : []));
    for (let i = 0; i < 5; i++) void ask({ type: 'userFills', user: '0x1' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(times('userFills')).toHaveLength(5);
    // 5 × 120 points are gone: five times sixty more fit into the share of the prices.
    const all = Array.from({ length: 8 }, hundredDays);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(times('candleSnapshot')).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(60_000);
    await Promise.all(all);
  });

  it('"too many requests" makes everybody wait, and a question is asked again but an order never', async () => {
    let busy = 1;
    answer = () => (busy-- > 0 ? new Response('', { status: 429 }) : new Response('[]'));
    const question = ask({ type: 'meta' });
    await vi.advanceTimersByTimeAsync(500);
    expect(times('meta')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(times('meta')).toHaveLength(2);
    expect((await question).status).toBe(200);
    busy = 1;
    const sent = order();
    await vi.advanceTimersByTimeAsync(500);
    expect((await sent).status).toBe(429);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(times('order')).toHaveLength(1);
  });
});
