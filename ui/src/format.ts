// Numbers, the way people write them.

import { namesOf } from '../../src/shared/names.ts';


const MINUS = '−';

function signed(text: string, n: number): string {
  if (n > 0) return `+${text}`;
  return n < 0 ? `${MINUS}${text}` : text;
}

const money2 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const money0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

/** $1,234.56 */
export function usd(n: number): string {
  const text = money2.format(Math.abs(n));
  return n < 0 && text !== '$0.00' ? `${MINUS}${text}` : text;
}

/** $1,235 for amounts that are an estimate anyway */
export function roundUsd(n: number): string {
  return n < 9.995 ? money2.format(n) : money0.format(n);
}

/** +$12.30 or −$4.10 */
export function usdChange(n: number): string {
  const text = money2.format(Math.abs(n));
  return text === '$0.00' ? text : signed(text, n);
}

/** `n` in percent: 1.234 becomes +1.23% */
export function pctChange(n: number, digits = 2): string {
  const text = `${Math.abs(n).toFixed(digits)}%`;
  return Number(n.toFixed(digits)) === 0 ? text : signed(text, n);
}

/** `share` from 0 to 1: 0.314 becomes 31% */
export const pct = (share: number): string => `${Math.round(share * 100)}%`;

const priceFormat = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 6 });
export const price = (n: number): string => priceFormat.format(n);

/** Two spellings of one market are the same market: `BTC` and `btc`. */
export function sameMarket(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** Does this market answer to what the user typed? Both languages count. */
export function matches(symbol: string, keywords: readonly string[], query: string): boolean {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return true;
  return [...namesOf(symbol), ...keywords].some((word) => word.toLowerCase().includes(wanted));
}

/** One line per finished thought: models sometimes answer with raw data around their words. */
export function readable(text: string): string {
  return text
    .replace(/```[a-z]*\n?|```/gi, '')
    .replace(/\*\*|__/g, '')
    .replace(/^\?\s+/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
