// ─── Headlines ───
// What newspapers write about a market and about the world, from the public news
// feeds of Google and Bing. Only the name of the market is asked for. MATS counts
// no "good" and "bad" words: the news member reads the headlines itself, next to
// what the price did before and after each of them.

import { createLogger } from '../observability/logger.ts';
import type { Market } from './markets.ts';

const log = createLogger({ phase: 'news' });

export interface Headline {
  title: string;
  publisher: string;
  /** Null when the feed gave no date. */
  at: number | null;
}

/** Where the short name of a market means nothing, or something else, to a newspaper. */
const NAMES: Record<string, string> = {
  BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana', BNB: 'BNB Binance coin', XRP: 'XRP Ripple', ADA: 'Cardano', DOGE: 'Dogecoin', DOT: 'Polkadot',
  AVAX: 'Avalanche AVAX', POL: 'Polygon', LINK: 'Chainlink', UNI: 'Uniswap', ATOM: 'Cosmos ATOM', ARB: 'Arbitrum', OP: 'Optimism', SUI: 'Sui network',
  NEAR: 'NEAR Protocol', APT: 'Aptos', INJ: 'Injective', TIA: 'Celestia', S: 'Sonic Labs', HYPE: 'Hyperliquid', TRUMP: 'Trump memecoin', LTC: 'Litecoin',
  SKHX: 'SK Hynix', SMSN: 'Samsung Electronics', ANT: 'Anthropic', HO: 'diesel price',
  SP500: 'S&P 500', XYZ100: 'Nasdaq 100', JP225: 'Nikkei 225', KR200: 'KOSPI', NIFTY: 'Nifty 50', VIX: 'VIX volatility index',
  GOLD: 'gold price', SILVER: 'silver price', CL: 'crude oil WTI', BRENTOIL: 'Brent crude oil', NATGAS: 'natural gas price', COPPER: 'copper price',
  PLATINUM: 'platinum price', PALLADIUM: 'palladium price', DXY: 'US dollar index', EUR: 'euro dollar', GBP: 'pound dollar', JPY: 'dollar yen', KRW: 'dollar won',
};

/** The words to look for. */
export function searchFor({ name, category, keywords }: Pick<Market, 'name' | 'category' | 'keywords'>): string {
  const word = keywords.find((k) => /^[a-z]{4,}$/i.test(k));
  const known = NAMES[name] ?? (word && category !== 'crypto' ? `${name} ${word}` : name);
  return category === 'crypto' ? `${known} crypto` : category === 'stocks' ? `${known} stock` : known;
}

const LEAST = 3;
const MOST = 8;
const DAY = 86_400_000;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const plain = (text: string) =>
  text
    .replace(/<!\[CDATA\[|\]\]>/g, '')
    .replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex?: string, dec?: string, word?: string) =>
      hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : (ENTITIES[word!.toLowerCase()] ?? all),
    )
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export function readFeed(xml: string): Headline[] {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].flatMap(([, item]) => {
    const part = (tag: string) => plain(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(item!)?.[1] ?? '');
    const publisher = part('source') || part('News:Source') || 'unknown';
    const at = Date.parse(part('pubDate'));
    // Google puts the newspaper behind the title a second time.
    const title = part('title').replace(new RegExp(` - ${publisher.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), '');
    return title ? [{ title, publisher, at: Number.isFinite(at) ? at : null }] : [];
  });
}

/** Newest first, nothing twice; from the last day, or from the last week when a day brought too little. */
export function newest(headlines: readonly Headline[], now: number, most = MOST): Headline[] {
  const seen = new Set<string>();
  const sorted = [...headlines]
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
    .filter((h) => {
      const key = h.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().slice(0, 80);
      return key !== '' && !seen.has(key) && seen.add(key);
    });
  const since = (days: number) => sorted.filter((h) => h.at !== null && now - h.at < days * DAY).slice(0, most);
  return [1, 3, 7].map(since).find((list) => list.length >= LEAST) ?? since(7);
}

const FEEDS = [
  (words: string) => `https://news.google.com/rss/search?q=${encodeURIComponent(`${words} when:7d`)}&hl=en-US&gl=US&ceid=US:en`,
  (words: string) => `https://www.bing.com/news/search?q=${encodeURIComponent(words)}&format=rss`,
];

/** The second feed is only asked when the first has too little. */
async function search(words: string, most?: number): Promise<Headline[]> {
  let found: Headline[] = [];
  for (const feed of FEEDS) {
    try {
      const res = await fetch(feed(words), { signal: AbortSignal.timeout(6_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      found = [...found, ...readFeed(await res.text())];
    } catch (err) {
      log.warn(`News about "${words}" could not be loaded from ${new URL(feed(words)).host}: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (newest(found, Date.now()).length >= LEAST) break;
  }
  return newest(found, Date.now(), most);
}

/** Loads something at most once in a while; a failure is tried again a minute later. */
function remembered<T>(freshMs: number, load: (key: string) => Promise<T | null>): (key: string) => Promise<T | null> {
  const known = new Map<string, { at: number; value: Promise<T | null> }>();
  return (key) => {
    const kept = known.get(key);
    if (kept && Date.now() - kept.at < freshMs) return kept.value;
    const entry = { at: Date.now(), value: load(key).catch(() => null) };
    known.set(key, entry);
    void entry.value.then((value) => {
      if (value === null) entry.at = Date.now() - freshMs + Math.min(freshMs, 60_000);
    });
    return entry.value;
  };
}

const searched = remembered(5 * 60_000, async (words) => {
  const found = await search(words);
  return found.length > 0 ? found : null;
});

export const newsAbout = async (market: Pick<Market, 'name' | 'category' | 'keywords'>): Promise<Headline[]> => (await searched(searchFor(market))) ?? [];

const WORLD = 'stock market OR federal reserve OR inflation OR oil price OR tariffs OR war OR bitcoin';
const world = remembered(5 * 60_000, async () => {
  const found = await search(WORLD, 10);
  return found.length > 0 ? found : null;
});
export const worldNews = async (): Promise<Headline[]> => (await world('')) ?? [];

/** Fear and greed among the holders of coins, 0 to 100, as alternative.me measures it once a day. */
const mood = remembered(3_600_000, async () => {
  const res = await fetch('https://api.alternative.me/fng/?limit=8', { signal: AbortSignal.timeout(6_000) });
  if (!res.ok) return null;
  const { data } = (await res.json()) as { data?: Array<{ value: string; value_classification: string }> };
  const [today, before] = [data?.[0], data?.[7]];
  return today ? `${today.value} of 100 (${today.value_classification.toLowerCase()})${before ? `, a week ago ${before.value}` : ''}` : null;
});
export const coinMood = async (): Promise<string> => (await mood('')) ?? '';
