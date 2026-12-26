// The line that brings the prices as they happen: what it asks for, what it reports, and what happens when it breaks.
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const lines: Line[] = [];
class Line extends EventEmitter {
  static readonly OPEN = 1;
  readyState = 0;
  readonly sent: Array<{ method: string; subscription?: { type: string; coin?: string; user?: string } }> = [];
  constructor(readonly address: string) {
    super();
    lines.push(this);
  }
  opens() {
    this.readyState = Line.OPEN;
    this.emit('open');
  }
  says(message: unknown) {
    this.emit('message', Buffer.from(typeof message === 'string' ? message : JSON.stringify(message)));
  }
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  breaks() {
    this.readyState = 3;
    this.emit('close');
  }
  terminate() {
    this.breaks();
  }
  close() {
    this.readyState = 3;
  }
  get follows() {
    const now = new Set<string>();
    for (const { method, subscription: s } of this.sent) {
      const name = s?.coin ?? s?.user ?? '';
      if (method === 'subscribe') now.add(name);
      if (method === 'unsubscribe') now.delete(name);
    }
    return [...now];
  }
}
vi.mock('ws', () => ({ default: Line }));
const { LiveFeed } = await import('../src/data/live-feed.ts');

const priceOf = (coin: string, markPx: unknown) => ({ channel: 'activeAssetCtx', data: { coin, ctx: { markPx } } });

describe('live prices', () => {
  const heard: Array<[string, number]> = [];
  let fills = 0;
  let answers: Record<string, Record<string, string>> = {};
  const asked: unknown[] = [];
  let feed: InstanceType<typeof LiveFeed>;

  beforeEach(() => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 26) });
    lines.length = heard.length = asked.length = fills = 0;
    answers = {};
    feed = new LiveFeed({ price: (symbol, price) => heard.push([symbol, price]), fill: () => fills++ }, async (body) => {
      asked.push(body);
      const { dex = '' } = body as { dex?: string };
      if (!answers[dex]) throw new Error('no answer');
      return answers[dex];
    });
  });
  afterEach(() => {
    feed.stop();
    vi.useRealTimers();
  });
  const connect = (...symbols: string[]) => {
    feed.watch(symbols);
    feed.start();
    lines[0]!.opens();
    return lines[0]!;
  };

  it('follows the markets that are wanted, and no others', () => {
    const line = connect('BTC', 'xyz:GOLD', 'BTC');
    expect(line.follows).toEqual(['BTC', 'xyz:GOLD']);
    feed.watch(['xyz:GOLD', 'ETH']);
    expect(line.follows).toEqual(['xyz:GOLD', 'ETH']);
    feed.follow('0xABC');
    expect(line.follows).toContain('0xabc');
    feed.follow(null);
    expect(line.follows).toEqual(['xyz:GOLD', 'ETH']);
  });

  it('tells every price, and forgets it after half a minute', () => {
    connect('xyz:GOLD').says(priceOf('xyz:GOLD', '4100.5'));
    expect(heard).toEqual([['xyz:GOLD', 4100.5]]);
    expect(feed.priceOf('xyz:GOLD')).toBe(4100.5);
    vi.setSystemTime(Date.now() + 31_000);
    expect(feed.priceOf('xyz:GOLD')).toBeNull();
  });

  it('takes nothing for a price that is none', () => {
    const line = connect('BTC');
    for (const strange of [priceOf('BTC', '0'), priceOf('BTC', 'x'), priceOf('BTC', undefined), { channel: 'pong' }, 'not json']) line.says(strange);
    expect(heard).toEqual([]);
    expect(feed.priceOf('BTC')).toBeNull();
  });

  it('reports what is filled now, not the past the exchange repeats first', () => {
    const line = connect('BTC');
    line.says({ channel: 'userFills', data: { isSnapshot: true, fills: [{}, {}] } });
    line.says({ channel: 'userFills', data: { fills: [] } });
    expect(fills).toBe(0);
    line.says({ channel: 'userFills', data: { fills: [{}] } });
    expect(fills).toBe(1);
  });

  it('is opened again when it breaks, later each time, and asks for the same markets', () => {
    connect('BTC').breaks();
    expect(feed.connected).toBe(false);
    vi.advanceTimersByTime(1_000);
    expect(lines).toHaveLength(2);
    lines[1]!.breaks();
    vi.advanceTimersByTime(1_000);
    expect(lines).toHaveLength(2);
    vi.advanceTimersByTime(1_000);
    expect(lines).toHaveLength(3);
    lines[2]!.opens();
    expect(lines[2]!.follows).toEqual(['BTC']);
  });

  it('is given up when it has been silent for too long', () => {
    connect('BTC');
    vi.advanceTimersByTime(61_000);
    expect(lines[0]!.readyState).toBe(3);
    vi.advanceTimersByTime(1_000);
    expect(lines.length).toBeGreaterThan(1);
  });

  it('while it is silent the prices are asked for, each part of the exchange once', async () => {
    answers = { '': { BTC: '50000', ETH: '1800' }, xyz: { 'xyz:GOLD': '4100' } };
    connect('BTC', 'xyz:GOLD');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(asked).toEqual([{ type: 'allMids' }, { type: 'allMids', dex: 'xyz' }]);
    expect(heard).toEqual([['BTC', 50_000], ['xyz:GOLD', 4100]]);
    // Fresh prices: nobody asks again.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(asked).toHaveLength(2);
  });

  it('nothing is told after the end, and an exchange without an answer breaks nothing', async () => {
    const line = connect('BTC');
    await vi.advanceTimersByTimeAsync(11_000);
    expect(heard).toEqual([]);
    feed.stop();
    line.says(priceOf('BTC', '1'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(heard).toEqual([]);
    expect(lines).toHaveLength(1);
  });
});
