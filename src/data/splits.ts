// ─── When a company splits its shares ───
// One share becomes eight, each worth an eighth. Hyperliquid pauses the market,
// goes on with the new price and leaves the bars before it as they were: read as
// they stand, xyz:SNDK fell by 88 % within a second on 20 November 2026. Here
// everything older is told in today's shares.

import type { Candle } from './candle-cache.ts';

/** From one price to the next no share moves so far: its company has split it. */
const TOO_FAR = 1.4;
/** So many new shares for an old one, or so many old ones for a new one. */
const USUAL = [1.5, 2, 3, 4, 5, 6, 7, 8, 10, 15, 20, 25, 30, 40, 50, 100];
const NEAR = 0.15;

/** Coins are never split. */
export const isShare = (symbol: string) => symbol.includes(':');

/** What a price counts in the shares of the one that follows it, as a factor: 0.125 when one share has become eight, nearly always 1. */
export function splitBetween(symbol: string, price: number, next: number): number {
  const ratio = next / price;
  const times = Math.max(ratio, 1 / ratio);
  if (!isShare(symbol) || !Number.isFinite(times) || times < TOO_FAR) return 1;
  const off = (n: number) => Math.abs(Math.log(n / times));
  const usual = USUAL.reduce((best, n) => (off(n) < off(best) ? n : best));
  const count = off(usual) < NEAR ? usual : times;
  return ratio < 1 ? 1 / count : count;
}

/** The bars, oldest first, with those before a split in today's shares. */
export function inTodaysShares<B extends Candle>(symbol: string, bars: readonly B[]): B[] {
  if (!isShare(symbol)) return [...bars];
  let factor = 1;
  return bars
    .map((_, i) => bars[bars.length - 1 - i]!)
    .map((bar, i, newestFirst) => {
      if (i > 0) factor *= splitBetween(symbol, bar.c, newestFirst[i - 1]!.o);
      return factor === 1 ? bar : { ...bar, o: bar.o * factor, h: bar.h * factor, l: bar.l * factor, c: bar.c * factor, v: bar.v / factor };
    })
    .reverse();
}
