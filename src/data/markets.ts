// ─── The markets MATS can trade ───
// Everything Hyperliquid says about all of them comes in one answer per
// exchange: price, volume, payments, what is open, what a trade costs.
//
// Only the two exchanges the order code can trade and watch are listed: the
// main one (crypto) and `xyz` (shares, indices, commodities, currencies).

import { feeRateOfMarket, rememberFeeRates } from '../trading/fees.ts';
import { normalizeSymbol } from './symbols.ts';
import { hlRateLimitedFetch } from '../utils/hl-global-limiter.ts';

/** A market the user can pick. */
export interface Market {
  /** As Hyperliquid writes it: 'BTC', 'kPEPE', 'xyz:SILVER'. */
  symbol: string;
  /** Without the exchange: 'SILVER'. */
  name: string;
  category: 'crypto' | 'stocks' | 'indices' | 'commodities' | 'fx' | 'other';
  /** Words to find it by ('anthropic', 'claude'). */
  keywords: string[];
  price: number;
  priceChangePercent: number;
  /** In dollars. */
  volume24h: number;
  /** Per hour, as a fraction; buyers pay when positive. */
  funding: number | null;
  /** How far the price stands above the index, as a fraction. */
  premium: number | null;
  /** Everything open in this market, in its own units. */
  openInterest: number | null;
  /** Between buying and selling an order of normal size, as a fraction. */
  spreadPct: number | null;
  /** What Hyperliquid takes from one order, as a fraction of its value. */
  feeRate: number;
}

interface Context {
  markPx?: string | null;
  prevDayPx?: string | null;
  dayNtlVlm?: string | null;
  funding?: string | null;
  premium?: string | null;
  openInterest?: string | null;
  midPx?: string | null;
  /** What an order of normal size would get: selling, buying. */
  impactPxs?: string[] | null;
}

export type Exchange = [
  { universe: Array<{ name: string; isDelisted?: boolean; deployerFeeScale?: string; growthMode?: string }> },
  Array<Context | null>,
];
export type Note = [string, { category?: string; keywords?: string[] }];

const CATEGORIES: Record<string, Market['category']> = {
  crypto: 'crypto',
  stocks: 'stocks',
  stock: 'stocks',
  preipo: 'stocks',
  indices: 'indices',
  commodities: 'commodities',
  fx: 'fx',
  rates: 'fx',
};

const numberOr = (text: string | null | undefined): number | null => (text === null || text === undefined || text === '' ? null : Number(text));

function spreadOf(market: Context | null | undefined): number | null {
  const [sell, buy] = (market?.impactPxs ?? []).map(Number);
  const middle = Number(market?.midPx);
  return sell && buy && middle > 0 && buy >= sell ? (buy - sell) / middle : null;
}

/** Busiest first. Closed markets are left out: nothing can ever be traded there. */
export function listTradableMarkets(exchanges: readonly Exchange[], notes: readonly Note[]): Market[] {
  const noteOf = new Map(notes);
  const markets = exchanges.flatMap(([{ universe }, contexts], dex) =>
    universe.flatMap((market, i): Market[] => {
      const now = contexts[i];
      const price = Number(now?.markPx);
      if (market.isDelisted || !(price > 0)) return [];
      const before = Number(now?.prevDayPx);
      const { name: symbol } = market;
      const note = noteOf.get(symbol);
      return [
        {
          symbol,
          name: symbol.slice(symbol.indexOf(':') + 1),
          category: dex === 0 ? 'crypto' : (CATEGORIES[note?.category?.toLowerCase() ?? ''] ?? 'other'),
          keywords: note?.keywords ?? [],
          price,
          priceChangePercent: before > 0 ? ((price - before) / before) * 100 : 0,
          volume24h: Number(now?.dayNtlVlm) || 0,
          funding: numberOr(now?.funding),
          premium: numberOr(now?.premium),
          openInterest: numberOr(now?.openInterest),
          spreadPct: spreadOf(now),
          feeRate: feeRateOfMarket(market),
        },
      ];
    }),
  );
  return markets.sort((a, b) => b.volume24h - a.volume24h || a.name.localeCompare(b.name));
}

export async function askHyperliquid(body: unknown): Promise<unknown> {
  const res = await hlRateLimitedFetch('https://api.hyperliquid.xyz/info', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Hyperliquid answered ${res.status} ${res.statusText}`);
  return res.json();
}

const LIST_FRESH_MS = 10_000;
const NOTES_FRESH_MS = 6 * 3_600_000;

export class Markets {
  private readonly ask: (body: unknown) => Promise<unknown>;
  private list: Market[] = [];
  private listAt = 0;
  private notes: Note[] = [];
  private notesAt = 0;
  private loading: Promise<Market[]> | null = null;

  constructor(ask: (body: unknown) => Promise<unknown> = askHyperliquid) {
    this.ask = ask;
  }

  /** All markets with their prices of now. */
  async all(): Promise<readonly Market[]> {
    if (Date.now() - this.listAt < LIST_FRESH_MS) return this.list;
    this.loading ??= this.load().finally(() => (this.loading = null));
    return this.loading;
  }

  private async load(): Promise<Market[]> {
    const exchange = async (dex?: string) => (await this.ask({ type: 'metaAndAssetCtxs', ...(dex && { dex }) })) as Exchange;
    const [main, xyz] = await Promise.all([exchange(), exchange('xyz')]);
    if (Date.now() - this.notesAt > NOTES_FRESH_MS) {
      // Without the notes (category, words to search for) the markets can still be picked.
      const notes = await this.ask({ type: 'perpConciseAnnotations' }).catch(() => null);
      if (Array.isArray(notes)) [this.notes, this.notesAt] = [notes as Note[], Date.now()];
    }
    this.list = listTradableMarkets([main, xyz], this.notes);
    this.listAt = Date.now();
    rememberFeeRates(this.list);
    return this.list;
  }

  /** From the last list, however the symbol is spelled, also without its exchange. */
  find(symbol: string): Market | undefined {
    const wanted = normalizeSymbol(symbol);
    return (
      this.list.find((m) => normalizeSymbol(m.symbol) === wanted) ??
      this.list.find((m) => m.symbol.toLowerCase() === wanted.toLowerCase()) ??
      this.list.find((m) => m.name.toLowerCase() === wanted.toLowerCase())
    );
  }

  /** The spelling Hyperliquid understands: 'btc' → 'BTC', 'kpepe' → 'kPEPE'. */
  officialName(symbol: string): string {
    return this.find(symbol)?.symbol ?? (symbol.includes(':') ? symbol : symbol.toUpperCase());
  }
}

/** The one list the whole program shares. */
export const markets = new Markets();
