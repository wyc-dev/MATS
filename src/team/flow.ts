// ─── Who is buying, who is leaving? ───
// Hyperliquid tells how much is open in a market now, but not how much it was.
// MATS writes it down every round; two days are enough to see money come and go.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { HOUR } from './conditions.ts';

const KEPT_MS = 48 * HOUR;
const EVERY_MS = 4 * 60_000;

interface Reading {
  at: number;
  /** Everything open in this market, in coins, ounces or shares. */
  open: number;
  price: number;
}

export interface OpenChange {
  hours: number;
  open: number;
  price: number;
}

/** What a change of the open amount together with the price means. */
export function meaningOf({ open, price }: OpenChange): string {
  if (Math.abs(open) < 0.005) return 'hardly anybody came or left';
  if (open > 0) return price >= 0 ? 'new buyers push the price up' : 'new sellers push the price down';
  return price >= 0 ? 'sellers give up and buy back' : 'buyers give up and sell';
}

export class FlowRecord {
  private readonly file: string;
  private readings: Record<string, Reading[]> = {};

  constructor(file: string) {
    this.file = file;
    if (!existsSync(file)) return;
    try {
      this.readings = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Reading[]>;
    } catch {
      /* A damaged file only costs two days of readings. */
    }
  }

  note(symbol: string, open: number | null, price: number, now = Date.now()): void {
    if (!open || !(price > 0)) return;
    const known = (this.readings[symbol] ?? []).filter((r) => now - r.at < KEPT_MS);
    if (now - (known.at(-1)?.at ?? 0) >= EVERY_MS) known.push({ at: now, open, price });
    this.readings[symbol] = known;
  }

  save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.readings));
  }

  /** Since `hours` ago; null when MATS was not running then. */
  since(symbol: string, hours: number, open: number | null, price: number, now = Date.now()): OpenChange | null {
    if (!open) return null;
    const then = now - hours * HOUR;
    const nearest = (this.readings[symbol] ?? []).reduce<Reading | null>(
      (best, r) => (!best || Math.abs(r.at - then) < Math.abs(best.at - then) ? r : best),
      null,
    );
    if (!nearest || Math.abs(nearest.at - then) > Math.max(10 * 60_000, 0.15 * hours * HOUR)) return null;
    return { hours, open: open / nearest.open - 1, price: price / nearest.price - 1 };
  }
}
