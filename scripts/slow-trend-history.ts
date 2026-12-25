// ─── What the slow way earned and lost on past prices ───
//   npm run history
// Runs the rule of src/strategy/slow-trend.ts over every day since 2008, with fees and funding, and prints the
// result. Prices come from Yahoo Finance: the funds SPY and GLD for the S&P 500 and gold, and bitcoin since 2014.
// Past prices reject a bad rule. They never prove a good one.

import { TREND_STOP, TREND_TARGET, trendOf, trendSize, weekOf } from '../src/strategy/slow-trend.ts';

const DAY = 86_400_000;
const FROM = Date.UTC(2008, 0, 1);
const TODAY = Math.floor(Date.now() / DAY) * DAY;
/** Fee, spread and slippage, as a share of the amount, each time a trade is opened or closed. */
const COST = 0.0005;

interface Day { open: number; high: number; low: number; close: number; traded: boolean }
interface Market { ticker: string; neverShort: boolean; /** What holding a long costs a year. */ funding: number }

const MARKETS = {
  'S&P 500': { ticker: 'SPY', neverShort: true, funding: 0.0215 },
  Bitcoin: { ticker: 'BTC-USD', neverShort: false, funding: 0.0798 },
  Gold: { ticker: 'GLD', neverShort: false, funding: 0.0778 },
} satisfies Record<string, Market>;
type Name = keyof typeof MARKETS;

/** One price a day, seven days a week, as Hyperliquid has them: on a closed day the last price stands. */
async function daysOf(ticker: string): Promise<Map<number, Day>> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${ticker}?period1=${FROM / 1000 - 400 * 86_400}&period2=${TODAY / 1000}&interval=1d`;
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`No prices for ${ticker}: the answer was ${res.status}.`);
  type Prices = Record<'open' | 'high' | 'low' | 'close', (number | null)[]>;
  const { chart } = (await res.json()) as { chart: { result: [{ timestamp: number[]; indicators: { quote: [Prices] } }] } };
  const [{ timestamp, indicators: { quote: [prices] } }] = chart.result;
  const traded = new Map<number, Day>();
  timestamp.forEach((second, i) => {
    const [open, high, low, close] = [prices.open[i], prices.high[i], prices.low[i], prices.close[i]];
    if (open && high && low && close) traded.set(Math.floor((second * 1000) / DAY) * DAY, { open, high, low, close, traded: true });
  });
  const days = new Map<number, Day>();
  let last: number | null = null;
  for (let day = Math.min(...traded.keys()); day < TODAY; day += DAY) {
    const today = traded.get(day);
    if (today) last = today.close;
    days.set(day, today ?? { open: last!, high: last!, low: last!, close: last!, traded: false });
  }
  return days;
}

/** The account's gain or loss of every day since the first price, as a share of what it held the day before. */
function play(names: Name[], prices: Record<Name, Map<number, Day>>) {
  const days: { day: number; change: number }[] = [];
  const trades = new Map<Name, { side: 1 | -1; entry: number; money: number; last: number }>();
  const decided = new Map<Name, number>();
  let account = 1;
  let opened = 0;
  for (let day = FROM; day < TODAY; day += DAY) {
    if (!names.some((name) => prices[name].has(day))) continue;
    const before = account;
    for (const name of names) {
      const { neverShort, funding } = MARKETS[name];
      const today = prices[name].get(day);
      if (!today) continue;
      const close = (price: number) => {
        const t = trades.get(name)!;
        account += (t.side * t.money * (price - t.last)) / t.entry - ((t.money * price) / t.entry) * COST;
        trades.delete(name);
      };
      // Once a week, with the finished days, at the next price that can be traded.
      if (today.traded && decided.get(name) !== weekOf(day)) {
        const past = Array.from({ length: 400 }, (_, i) => prices[name].get(day - (400 - i) * DAY)?.close).filter((p) => p !== undefined);
        const view = trendOf(past, neverShort);
        const side = view?.side ? (view.side === 'buy' ? 1 : -1) : null;
        if (trades.has(name) && trades.get(name)!.side !== side) close(today.open);
        if (view && side && !trades.has(name)) {
          const money = trendSize(view.swing, names.length, 1) * before;
          trades.set(name, { side, entry: today.open, money, last: today.open });
          account -= money * COST;
          opened++;
        }
        decided.set(name, weekOf(day));
      }
      const trade = trades.get(name);
      if (!trade) continue;
      const { side, entry, money } = trade;
      const stop = entry * (1 - side * TREND_STOP);
      const target = entry * (1 + side * TREND_TARGET);
      const [worst, best] = side === 1 ? [today.low, today.high] : [today.high, today.low];
      // When a day reached both, the stop counts. A price that opens beyond one of them is taken as it opens.
      if ((worst - stop) * side <= 0) close((today.open - stop) * side <= 0 ? today.open : stop);
      else if ((best - target) * side >= 0) close((today.open - target) * side >= 0 ? today.open : target);
      else {
        account += (side * money * (today.close - trade.last)) / entry;
        if (side === 1) account -= (((money * today.close) / entry) * funding) / 365;
        trade.last = today.close;
      }
    }
    days.push({ day, change: account / before - 1 });
  }
  return { days, opened };
}

const percent = (x: number, digits = 1) => `${x < 0 ? '−' : '+'}${Math.abs(x * 100).toFixed(digits)}%`;

function report(name: string, { days, opened }: ReturnType<typeof play>): void {
  const years = new Map<number, number>();
  let [account, peak, fall] = [1, 1, 0];
  for (const { day, change } of days) {
    account *= 1 + change;
    peak = Math.max(peak, account);
    fall = Math.min(fall, account / peak - 1);
    const year = new Date(day).getUTCFullYear();
    years.set(year, (years.get(year) ?? 1) * (1 + change));
  }
  const span = days.length / 365.25;
  const [bestYear, best] = [...years].reduce((a, b) => (b[1] > a[1] ? b : a));
  console.log(`\n${name}`);
  console.log(`  A year, on average   ${percent(account ** (1 / span) - 1)}    without ${bestYear}: ${percent((account / best) ** (1 / (span - 1)) - 1)}`);
  console.log(`  Largest fall         ${percent(fall)}`);
  console.log(`  Years with a loss    ${[...years.values()].filter((y) => y < 1).length} of ${years.size}`);
  console.log(`  Trades a year        ${(opened / span).toFixed(1)}`);
  console.log(`  ${[...years].map(([year, y]) => `${year} ${percent(y - 1, 0)}`).join('  ')}`);
}

const [shares, bitcoin, gold] = await Promise.all([daysOf('SPY'), daysOf('BTC-USD'), daysOf('GLD')]);
const prices = { 'S&P 500': shares, Bitcoin: bitcoin, Gold: gold };
console.log(`The slow way from January 2008 to ${new Date(TODAY - DAY).toISOString().slice(0, 10)}, after fees and funding, "Balanced".`);
report('S&P 500 and bitcoin together', play(['S&P 500', 'Bitcoin'], prices));
report('S&P 500 alone', play(['S&P 500'], prices));
report('Bitcoin alone, chosen when everybody knew that it had risen', play(['Bitcoin'], prices));
report('Gold alone, left out after this result', play(['Gold'], prices));
