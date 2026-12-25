// ─── The loss limit for real money ───
// Hyperliquid itself works out what the account won or lost, deposits and
// withdrawals left out ("portfolio"). Before every new real trade MATS reads it:
//   - lost too much in the last 24 hours: nothing new until that has passed;
//   - fell too far from the best moment since real trading was switched on:
//     nothing new until the user presses Start again.
// Without an answer nothing new is opened. Closing is never held back.
// https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint

import fs from 'node:fs';
import { atomicWriteFileSafe } from '../utils/concurrency.ts';

const INFO_URL = 'https://api.hyperliquid.xyz/info';

export interface RealResult {
  /** Won or lost in the last 24 hours, in dollars. */
  day: number;
  /** Won or lost since the account exists, in dollars. */
  total: number;
}

export type RealStop = 'daily_loss' | 'fall' | 'unknown';

export interface RealMoneyView {
  day: number | null;
  /** Won or lost since real trading was switched on (or started again). */
  since: number | null;
  stop: RealStop | null;
}

interface Mark {
  account: string;
  /** `total` when real trading began, and its best value since. */
  start: number;
  best: number;
}

export async function readRealResult(account: string, fetchImpl: typeof fetch = fetch): Promise<RealResult | null> {
  try {
    const res = await fetchImpl(INFO_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'portfolio', user: account }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const windows = new Map((await res.json()) as Array<[string, { pnlHistory?: Array<[number, string]> }]>);
    const last = (name: string): number => Number(windows.get(name)?.pnlHistory?.at(-1)?.[1] ?? NaN);
    const result = { day: last('day'), total: last('allTime') };
    return Number.isFinite(result.day) && Number.isFinite(result.total) ? result : null;
  } catch {
    return null;
  }
}

export class RealMoneyGuard {
  private mark: Mark | null = null;
  private seen: { result: RealResult; at: number } | null = null;
  private stop: RealStop | null = null;

  constructor(
    private readonly path: string,
    private readonly limits: { dailyLossPct: number; fallPct: number },
    private readonly read: (account: string) => Promise<RealResult | null> = readRealResult,
  ) {
    try {
      const saved = JSON.parse(fs.readFileSync(path, 'utf-8')) as Partial<Mark>;
      if (typeof saved.account === 'string' && Number.isFinite(saved.start) && Number.isFinite(saved.best)) this.mark = saved as Mark;
    } catch {
      // Real trading was never on.
    }
  }

  /** Real trading begins, or the user goes on after a stop: what was lost before no longer counts. */
  begin(): void {
    this.mark = null;
    this.stop = null;
    this.save();
  }

  view(): RealMoneyView {
    return {
      day: this.seen?.result.day ?? null,
      since: this.seen && this.mark ? this.seen.result.total - this.mark.start : null,
      stop: this.stop,
    };
  }

  /** Null when a new trade may be opened. `equity` is what the account is worth now. */
  async check(account: string, equity: number, now = Date.now()): Promise<RealStop | null> {
    if (!this.seen || now - this.seen.at > 5_000) {
      const result = await this.read(account);
      if (!result) return (this.stop = 'unknown');
      this.seen = { result, at: now };
    }
    const { day, total } = this.seen.result;
    if (this.mark?.account !== account) this.mark = { account, start: total, best: total };
    this.mark.best = Math.max(this.mark.best, total);
    this.save();
    const fall = this.mark.best - total;
    if (fall > 0 && fall >= this.limits.fallPct * (equity + fall)) return (this.stop = 'fall');
    // The daily loss counts from the start too: what was lost by hand before MATS began is not MATS's.
    const lost = Math.min(-day, fall);
    if (lost > 0 && lost >= this.limits.dailyLossPct * (equity + lost)) return (this.stop = 'daily_loss');
    return (this.stop = null);
  }

  private save(): void {
    atomicWriteFileSafe(this.path, JSON.stringify(this.mark ?? {}));
  }
}
