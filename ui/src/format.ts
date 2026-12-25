// Numbers and market names, the way people write them.

import type { Lang } from './i18n';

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
  return n < 10 ? money2.format(n) : money0.format(n);
}

/** +$12.30 or −$4.10 */
export function usdChange(n: number): string {
  const text = money2.format(Math.abs(n));
  return text === '$0.00' ? text : signed(text, n);
}

/** `n` in percent: 1.234 becomes +1.23% */
export function pctChange(n: number): string {
  const text = `${Math.abs(n).toFixed(2)}%`;
  return Number(n.toFixed(2)) === 0 ? text : signed(text, n);
}

/** `share` from 0 to 1: 0.314 becomes 31% */
export const pct = (share: number): string => `${Math.round(share * 100)}%`;

const priceFormat = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 6 });
export const price = (n: number): string => priceFormat.format(n);

/** The Monday 00:00 UTC that began this week: the slow way counts its weeks from there. */
export function mondayOf(now: number): number {
  const DAY = 86_400_000;
  return now - ((now - Date.UTC(2024, 0, 1)) % (7 * DAY));
}

/** Two spellings of one market are the same market: `BTC` and `btc`. */
export function sameMarket(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** `xyz:NVDA` is NVDA, `btc` is BTC. */
export function ticker(symbol: string): string {
  const name = symbol.slice(symbol.indexOf(':') + 1);
  return /^k[A-Z]/.test(name) ? name : name.toUpperCase();
}

/** Full names, English and Chinese. A market that is not here shows its short name only. */
const NAMES: Record<string, string | [string, string]> = {
  BTC: ['Bitcoin', '比特幣'],
  ETH: ['Ethereum', '以太幣'],
  SOL: 'Solana',
  HYPE: 'Hyperliquid',
  XRP: ['Ripple', '瑞波幣'],
  ZEC: ['Zcash', '大零幣'],
  DOGE: ['Dogecoin', '狗狗幣'],
  BNB: ['BNB', '幣安幣'],
  XMR: ['Monero', '門羅幣'],
  LTC: ['Litecoin', '萊特幣'],
  BCH: ['Bitcoin Cash', '比特幣現金'],
  ADA: 'Cardano',
  AVAX: 'Avalanche',
  LINK: 'Chainlink',
  SUI: 'Sui',
  NEAR: 'NEAR Protocol',
  AAVE: 'Aave',
  TAO: 'Bittensor',
  UNI: 'Uniswap',
  ENA: 'Ethena',
  ONDO: 'Ondo',
  PUMP: 'Pump.fun',
  kPEPE: ['Pepe × 1,000', 'Pepe × 1,000'],
  WLD: 'Worldcoin',
  DOT: 'Polkadot',
  TRX: 'TRON',
  ARB: 'Arbitrum',
  OP: 'Optimism',
  STRK: 'Starknet',
  AERO: 'Aerodrome',
  VVV: 'Venice',
  TRUMP: 'Official Trump',

  XYZ100: ['100 large US tech companies', '美國 100 大科技股指數'],
  SP500: ['500 large US companies', '美國 500 大企業指數'],
  JP225: ['225 Japanese companies', '日本 225 指數'],
  KR200: ['200 Korean companies', '韓國 200 指數'],
  NIFTY: ['50 Indian companies', '印度 50 指數'],

  NVDA: ['Nvidia', '輝達'],
  TSLA: ['Tesla', '特斯拉'],
  AAPL: ['Apple', '蘋果'],
  MSFT: ['Microsoft', '微軟'],
  GOOGL: ['Google', 'Google'],
  AMZN: ['Amazon', '亞馬遜'],
  META: 'Meta',
  AMD: ['AMD', '超微'],
  INTC: ['Intel', '英特爾'],
  TSM: ['TSMC', '台積電'],
  UMC: ['UMC', '聯電'],
  AVGO: ['Broadcom', '博通'],
  QCOM: ['Qualcomm', '高通'],
  ARM: ['Arm', '安謀'],
  ASML: ['ASML', '艾司摩爾'],
  MRVL: ['Marvell', '邁威爾'],
  AMAT: ['Applied Materials', '應用材料'],
  LRCX: ['Lam Research', '科林研發'],
  SMCI: ['Supermicro', '美超微'],
  DELL: ['Dell', '戴爾'],
  ORCL: ['Oracle', '甲骨文'],
  IBM: 'IBM',
  NOW: 'ServiceNow',
  SNOW: 'Snowflake',
  NET: 'Cloudflare',
  CRWD: 'CrowdStrike',
  PANW: 'Palo Alto Networks',
  PLTR: 'Palantir',
  APP: 'AppLovin',
  U: 'Unity',
  ZM: 'Zoom',
  RDDT: 'Reddit',
  RBLX: 'Roblox',
  TTWO: 'Take-Two',
  NFLX: 'Netflix',
  EBAY: 'eBay',
  MELI: 'MercadoLibre',
  COST: ['Costco', '好市多'],
  GME: 'GameStop',
  DKNG: 'DraftKings',
  MU: ['Micron', '美光'],
  SNDK: 'Sandisk',
  WDC: ['Western Digital', '威騰'],
  STX: ['Seagate', '希捷'],
  SKHX: ['SK hynix', 'SK 海力士'],
  SKHY: ['SK hynix (US-listed)', 'SK 海力士（美股）'],
  SMSN: ['Samsung', '三星電子'],
  HYUNDAI: ['Hyundai', '現代汽車'],
  KIOXIA: ['Kioxia', '鎧俠'],
  CXMT: ['CXMT', '長鑫存儲'],
  GIGADEV: ['GigaDevice', '兆易創新'],
  UNITREE: ['Unitree', '宇樹科技'],
  CAMBRICON: ['Cambricon', '寒武紀'],
  AMEC: ['AMEC', '中微公司'],
  ZHIPU: ['Zhipu AI', '智譜'],
  MINIMAX: 'MiniMax',
  TENCENT: ['Tencent', '騰訊'],
  BABA: ['Alibaba', '阿里巴巴'],
  SHEIN: 'SHEIN',
  SOFTBANK: ['SoftBank', '軟銀'],
  ADVANTEST: ['Advantest', '愛德萬測試'],
  IBIDEN: 'Ibiden',
  RELIANCE: 'Reliance Industries',
  JIO: 'Jio Platforms',
  ANT: 'Anthropic',
  OPENAI: 'OpenAI',
  ANDURIL: 'Anduril',
  STRIPE: 'Stripe',
  KALSHI: 'Kalshi',
  RAMP: 'Ramp',
  SPCX: 'SpaceX',
  CBRS: 'Cerebras',
  QNT: 'Quantinuum',
  RKLB: 'Rocket Lab',
  CRWV: 'CoreWeave',
  NBIS: 'Nebius',
  IREN: 'IREN',
  WULF: 'TeraWulf',
  SHAZ: 'SharonAI',
  COIN: 'Coinbase',
  HOOD: 'Robinhood',
  CRCL: 'Circle',
  MSTR: 'Strategy',
  STRC: ['Strategy preferred', 'Strategy 特別股'],
  BMNR: 'BitMine',
  PURRDAT: 'Hyperliquid Strategies',
  NU: 'Nubank',
  BX: ['Blackstone', '黑石'],
  ICE: ['Intercontinental Exchange', '洲際交易所'],
  LLY: ['Eli Lilly', '禮來'],
  MRNA: ['Moderna', '莫德納'],
  HIMS: 'Hims & Hers',
  TWST: 'Twist Bioscience',
  RIVN: 'Rivian',
  NOK: ['Nokia', '諾基亞'],
  BB: ['BlackBerry', '黑莓'],
  GEV: 'GE Vernova',
  BE: 'Bloom Energy',
  CVX: ['Chevron', '雪佛龍'],
  GLW: ['Corning', '康寧'],
  COHR: 'Coherent',
  LITE: 'Lumentum',
  AAOI: 'Applied Optoelectronics',
  USAR: 'USA Rare Earth',
  ACN: ['Accenture', '埃森哲'],
  BIRD: 'Smartbird',
  BOT: 'RoboStrategy',

  SOXL: ['Chip shares × 3', '半導體股 3 倍做多'],
  SOXS: ['Chip shares × −3', '半導體股 3 倍放空'],
  SMH: ['Chip shares', '半導體股'],
  DRAM: ['Memory chip shares', '記憶體股'],
  MUU: ['Micron × 2', '美光 2 倍做多'],
  SNXX: ['Sandisk × 2', 'Sandisk 2 倍做多'],
  KORU: ['Korean shares × 3', '韓國股市 3 倍做多'],
  EWY: ['Korean shares', '韓國股市'],
  EWT: ['Taiwanese shares', '台灣股市'],
  EWJ: ['Japanese shares', '日本股市'],
  EWZ: ['Brazilian shares', '巴西股市'],
  KSTR: ['Chinese tech shares', '中國科技股'],
  TQQQ: ['US tech shares × 3', '美國科技股 3 倍做多'],
  MAGS: ['Seven largest US tech companies', '美國科技七巨頭'],
  XLE: ['US energy shares', '美國能源股'],
  XBI: ['US biotech shares', '美國生技股'],
  KRE: ['US regional banks', '美國地區銀行'],
  URNM: ['Uranium miners', '鈾礦公司'],
  LYTE: ['Optical technology shares', '光電股'],
  NCLD: ['AI cloud shares', 'AI 雲端股'],
  TLT: ['Long US government bonds', '美國長期公債'],

  GOLD: ['Gold', '黃金'],
  SILVER: ['Silver', '白銀'],
  PLATINUM: ['Platinum', '白金'],
  PALLADIUM: ['Palladium', '鈀金'],
  COPPER: ['Copper', '銅'],
  CL: ['US crude oil', '美國原油'],
  BRENTOIL: ['Brent crude oil', '布蘭特原油'],
  NATGAS: ['Natural gas', '天然氣'],
  HO: ['Diesel', '柴油'],
  EUR: ['Euro', '歐元'],
  GBP: ['British pound', '英鎊'],
  JPY: ['Dollars in yen', '美元兌日圓'],
};

export function fullName(symbol: string, lang: Lang): string | null {
  const name = NAMES[ticker(symbol)];
  if (!name) return null;
  return typeof name === 'string' ? name : name[lang === 'zh' ? 1 : 0];
}

/** Does this market answer to what the user typed? Both languages count. */
export function matches(symbol: string, keywords: readonly string[], query: string): boolean {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return true;
  const name = NAMES[ticker(symbol)];
  const words = [ticker(symbol), ...(typeof name === 'string' ? [name] : (name ?? [])), ...keywords];
  return words.some((word) => word.toLowerCase().includes(wanted));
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
