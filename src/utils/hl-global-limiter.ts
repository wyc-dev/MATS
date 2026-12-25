// ─── Hyperliquid counts what we ask ───
// It allows 1200 points a minute for one internet address, whoever asks: this
// program, a second copy of it, another tool in the same house. Every request
// of MATS passes here. Data may use three quarters of the points, so that an
// order, a stop or the balance never has to wait behind prices.

import { createLogger } from '../observability/logger.ts';

const log = createLogger({ phase: 'hl-limiter' });

const MINUTE = 60_000;
const DATA_POINTS = 900;
const ALL_POINTS = 1150;
const GAP_MS = 100;
const MAX_TRIES = 5;

const LIGHT = new Set(['l2Book', 'allMids', 'clearinghouseState', 'orderStatus', 'spotClearinghouseState', 'exchangeStatus']);
const BAR_MS: Record<string, number> = { '1m': 60_000, '5m': 300_000, '15m': 900_000, '1h': 3_600_000, '4h': 14_400_000, '1d': 86_400_000 };

/** The points of one question, from Hyperliquid's published table; long answers cost more. */
export function pointsOf(body: unknown): number {
  const ask = (body ?? {}) as { type?: string; startTime?: number; req?: { interval?: string; startTime?: number; endTime?: number } };
  if (LIGHT.has(ask.type ?? '')) return 2;
  if (ask.type === 'userRole') return 60;
  if (ask.type === 'candleSnapshot') {
    const { interval = '', startTime = 0, endTime = Date.now() } = ask.req ?? {};
    return 20 + Math.ceil(Math.min(5000, Math.max(0, endTime - startTime) / (BAR_MS[interval] ?? 60_000)) / 60);
  }
  if (ask.type === 'fundingHistory') return 20 + Math.ceil(Math.min(500, Math.max(0, Date.now() - (ask.startTime ?? 0)) / 3_600_000) / 20);
  // Up to 2000 closed trades come back.
  if (ask.type === 'userFills' || ask.type === 'userFillsByTime' || ask.type === 'historicalOrders') return 120;
  return 20;
}

let spent: Array<{ at: number; points: number }> = [];
let lastAt = 0;
/** After "too many requests" everybody waits. */
let restUntil = 0;
let line: Promise<void> = Promise.resolve();

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** How long until `points` fit under `limit`. */
function untilRoom(points: number, limit: number, now: number): number {
  spent = spent.filter((s) => now - s.at < MINUTE);
  let used = spent.reduce((sum, s) => sum + s.points, 0);
  if (used + points <= limit) return 0;
  for (const s of spent) {
    used -= s.points;
    if (used + points <= limit) return s.at + MINUTE - now;
  }
  return 0;
}

async function take(points: number, limit: number): Promise<void> {
  for (;;) {
    const now = Date.now();
    const wait = Math.max(restUntil - now, lastAt + GAP_MS - now, untilRoom(points, limit, now));
    if (wait <= 0) {
      spent.push({ at: now, points });
      lastAt = now;
      return;
    }
    await sleep(wait);
  }
}

/** Heavy questions stand in line, light ones pass them. */
function turn(points: number): Promise<void> {
  if (points <= 2) return take(points, ALL_POINTS);
  const mine = line.then(() => take(points, DATA_POINTS));
  line = mine.catch(() => undefined);
  return mine;
}

async function once(url: string, options: RequestInit | undefined, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

const bodyOf = (options: RequestInit | undefined): unknown => {
  try {
    return JSON.parse(String(options?.body ?? '{}'));
  } catch {
    return {};
  }
};

/** For questions: tried again when the line breaks, no answer comes or Hyperliquid is busy. */
export async function hlRateLimitedFetch(url: string, options?: RequestInit, timeoutMs = 15_000): Promise<Response> {
  const points = pointsOf(bodyOf(options));
  for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
    await turn(points);
    const wait = Math.min(1000 * 2 ** attempt, 8000);
    try {
      const res = await once(url, options, timeoutMs);
      if (res.status !== 429) return res;
      restUntil = Date.now() + wait;
      log.warn(`Hyperliquid is busy (429), asking again in ${wait} ms`);
    } catch (err) {
      const said = err instanceof Error ? err.message : String(err);
      const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : '';
      // Without a name server there is no internet: do not try for a minute, tell the caller.
      if (attempt >= 2 && /ENOTFOUND|EAI_AGAIN|getaddrinfo/.test(said + cause)) throw err;
      log.warn(`Hyperliquid did not answer (${said}), asking again in ${wait} ms`);
    }
    await sleep(wait);
  }
  throw new Error(`Hyperliquid did not answer after ${MAX_TRIES} tries`);
}

/** For orders: sent exactly once. Who does not know what became of an order must look, never send it again. */
export async function hlExchangeFetch(url: string, options?: RequestInit, timeoutMs = 15_000): Promise<Response> {
  await take(1, Infinity);
  const res = await once(url, options, timeoutMs);
  if (res.status === 429) {
    restUntil = Date.now() + 2000;
    log.warn('Hyperliquid is busy (429); the order was not sent again');
  }
  return res;
}
