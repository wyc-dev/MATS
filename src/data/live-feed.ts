// ─── Prices as they happen ───
// One line to Hyperliquid for every market in play and every open trade: about
// one message a second for each. Stops of practice trades and all figures on
// the page live from it. A line that has gone quiet is opened again, and until
// then the prices are asked for every few seconds.

import WebSocket from 'ws';
import { createLogger } from '../observability/logger.ts';
import { normalizeSymbol } from './symbols.ts';
import { askHyperliquid } from './markets.ts';

const log = createLogger({ phase: 'live-feed' });

const ADDRESS = 'wss://api.hyperliquid.xyz/ws';
const PING_MS = 20_000;
/** Even an empty line answers a ping: longer without a word means it is dead. */
const DEAD_AFTER_MS = 45_000;
const LONGEST_WAIT_MS = 30_000;
const ASK_EVERY_MS = 5_000;
/** A price older than this is no price. */
const FRESH_MS = 30_000;

type Subscription = { type: 'activeAssetCtx'; coin: string } | { type: 'userFills'; user: string };

export interface LiveFeedEvents {
  /** `symbol` as Hyperliquid writes it. */
  price(symbol: string, price: number): void;
  /** Something of the connected account was filled: an order, a stop, a target. */
  fill(): void;
}

export class LiveFeed {
  private readonly events: LiveFeedEvents;
  private readonly ask: (body: unknown) => Promise<unknown>;
  private socket: WebSocket | null = null;
  private wanted: Subscription[] = [];
  private symbols: string[] = [];
  private account: string | null = null;
  private readonly prices = new Map<string, { price: number; at: number }>();
  private heardAt = 0;
  private failures = 0;
  private timers: NodeJS.Timeout[] = [];
  private again: NodeJS.Timeout | null = null;
  private asking = false;

  constructor(events: LiveFeedEvents, ask: (body: unknown) => Promise<unknown> = askHyperliquid) {
    this.events = events;
    this.ask = ask;
  }

  start(): void {
    if (this.timers.length > 0) return;
    this.timers = [setInterval(() => this.watchLine(), PING_MS), setInterval(() => void this.askWhenQuiet(), ASK_EVERY_MS)];
    this.open();
  }

  stop(): void {
    for (const timer of this.timers) clearInterval(timer);
    if (this.again) clearTimeout(this.again);
    this.timers = [];
    this.again = null;
    const socket = this.socket;
    this.socket = null;
    socket?.removeAllListeners();
    // A line that is only just being opened answers a close with an error.
    socket?.on('error', () => undefined);
    socket?.close();
  }

  get connected(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  /** The markets to follow, as Hyperliquid writes them. */
  watch(symbols: Iterable<string>): void {
    this.symbols = [...new Set(symbols)];
    this.agree();
  }

  /** The account whose fills are to be reported; null for none. */
  follow(account: string | null): void {
    this.account = account?.toLowerCase() ?? null;
    this.agree();
  }

  /** The last price; null when none came for half a minute. */
  priceOf(symbol: string): number | null {
    const known = this.prices.get(normalizeSymbol(symbol));
    return known && Date.now() - known.at < FRESH_MS ? known.price : null;
  }

  private note(symbol: string, price: number): void {
    if (!(price > 0)) return;
    this.prices.set(normalizeSymbol(symbol), { price, at: Date.now() });
    this.events.price(symbol, price);
  }

  private send(message: unknown): void {
    if (this.connected) this.socket!.send(JSON.stringify(message));
  }

  /** Brings the line in agreement with what is wanted now. */
  private agree(): void {
    const next: Subscription[] = this.symbols.map((coin) => ({ type: 'activeAssetCtx', coin }));
    if (this.account) next.push({ type: 'userFills', user: this.account });
    const has = (list: Subscription[], s: Subscription) => list.some((x) => JSON.stringify(x) === JSON.stringify(s));
    for (const old of this.wanted) if (!has(next, old)) this.send({ method: 'unsubscribe', subscription: old });
    for (const fresh of next) if (!has(this.wanted, fresh)) this.send({ method: 'subscribe', subscription: fresh });
    this.wanted = next;
  }

  private open(): void {
    this.again = null;
    const socket = new WebSocket(ADDRESS);
    this.socket = socket;
    this.heardAt = Date.now();
    socket.on('open', () => {
      this.failures = 0;
      log.info(`Live prices connected (${this.symbols.length} markets)`);
      for (const subscription of this.wanted) this.send({ method: 'subscribe', subscription });
    });
    socket.on('message', (raw) => {
      this.heardAt = Date.now();
      this.read(String(raw));
    });
    socket.on('error', (err) => log.warn(`Live prices: ${err.message}`));
    socket.on('close', () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.openLater();
    });
  }

  private openLater(): void {
    if (this.again || this.timers.length === 0) return;
    const wait = Math.min(LONGEST_WAIT_MS, 1_000 * 2 ** this.failures++);
    log.warn(`Live prices are interrupted, connecting again in ${wait / 1000} s`);
    this.again = setTimeout(() => this.open(), wait);
  }

  private watchLine(): void {
    if (!this.socket) return;
    if (Date.now() - this.heardAt > DEAD_AFTER_MS) {
      this.socket.terminate();
      return;
    }
    this.send({ method: 'ping' });
  }

  private read(raw: string): void {
    let message: { channel?: string; data?: unknown };
    try {
      message = JSON.parse(raw) as typeof message;
    } catch {
      return;
    }
    if (message.channel === 'activeAssetCtx') {
      const { coin, ctx } = message.data as { coin: string; ctx?: { markPx?: string } };
      this.note(coin, Number(ctx?.markPx));
    } else if (message.channel === 'userFills') {
      // The first message only repeats the past.
      const { isSnapshot, fills } = message.data as { isSnapshot?: boolean; fills?: unknown[] };
      if (!isSnapshot && fills?.length) this.events.fill();
    }
  }

  /** While the line is silent, two small questions tell the prices of all markets. */
  private async askWhenQuiet(): Promise<void> {
    const quiet = this.symbols.filter((s) => Date.now() - (this.prices.get(normalizeSymbol(s))?.at ?? 0) > 2 * ASK_EVERY_MS);
    if (quiet.length === 0 || this.asking) return;
    this.asking = true;
    try {
      for (const dex of new Set(quiet.map((s) => (s.includes(':') ? s.slice(0, s.indexOf(':')) : '')))) {
        const mids = (await this.ask({ type: 'allMids', ...(dex && { dex }) })) as Record<string, string> | null;
        for (const symbol of quiet) if (mids?.[symbol] !== undefined) this.note(symbol, Number(mids[symbol]));
      }
    } catch (err) {
      log.warn(`The prices could not be asked for: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.asking = false;
    }
  }
}
