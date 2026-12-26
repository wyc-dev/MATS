// ─── Price bars, asked for once ───
// Several parts of a round need the same bars. The first one loads them, the
// others get the same ones for a minute and a half.

import { createLogger } from '../observability/logger.ts';
import { askHyperliquid, markets } from './markets.ts';
import { inTodaysShares } from './splits.ts';

const log = createLogger({ phase: 'candles' });

/** Time of opening, open, high, low, close, volume. */
export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export const INTERVALS = { '1m': 60_000, '5m': 300_000, '15m': 900_000, '1h': 3_600_000, '4h': 14_400_000, '1d': 86_400_000 } as const;
export type Interval = keyof typeof INTERVALS;

const FRESH_MS = 90_000;
const AFTER_FAILURE_MS = 10_000;
const LEAST_BARS = 100;

type Load = (symbol: string, interval: Interval, count: number) => Promise<Candle[] | null>;

async function load(symbol: string, interval: Interval, count: number): Promise<Candle[] | null> {
  const endTime = Date.now();
  try {
    const rows = await askHyperliquid({
      type: 'candleSnapshot',
      req: { coin: markets.officialName(symbol), interval, startTime: endTime - Math.max(LEAST_BARS, count) * INTERVALS[interval], endTime },
    });
    if (!Array.isArray(rows)) return null;
    const bars = (rows as Array<Record<string, unknown>>).map((r) => ({ t: Number(r['t']), o: Number(r['o']), h: Number(r['h']), l: Number(r['l']), c: Number(r['c']), v: Number(r['v']) || 0 }));
    return inTodaysShares(
      symbol,
      bars.filter((c) => c.o > 0 && c.c > 0),
    );
  } catch (err) {
    log.warn(`${symbol} ${interval}: the bars could not be loaded: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

class CandleCache {
  private readonly load: Load;
  private readonly known = new Map<string, { at: number; count: number; bars: Promise<Candle[] | null>; failed: boolean }>();

  constructor(loadBars: Load = load) {
    this.load = loadBars;
  }

  /** Oldest first, the running bar last; null when they could not be loaded. */
  async getCandles(symbol: string, interval: Interval, count = LEAST_BARS): Promise<Candle[] | null> {
    const key = `${symbol.toLowerCase()} ${interval}`;
    const now = Date.now();
    const kept = this.known.get(key);
    if (kept && kept.count >= count && now - kept.at < (kept.failed ? AFTER_FAILURE_MS : FRESH_MS)) return kept.bars;
    const entry = { at: now, count, bars: this.load(symbol, interval, count).catch(() => null), failed: false };
    this.known.set(key, entry);
    for (const [k, e] of this.known) if (now - e.at > FRESH_MS) this.known.delete(k);
    const bars = await entry.bars;
    entry.failed = !bars?.length;
    return entry.failed ? null : bars;
  }
}

export const candleCache = new CandleCache();
