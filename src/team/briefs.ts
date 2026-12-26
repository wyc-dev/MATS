// ─── What each member gets to read ───
// Everybody sees the same short headline of a market. Below it stands only what
// belongs to that member's job, so that four members bring four different views
// instead of four times the same.

import type { Headline } from '../data/news.ts';
import { HOUR, turns, type LongWay, type Turn } from './conditions.ts';
import { meaningOf, paymentNow, tradingNow } from './flow.ts';
import type { Bar } from './history.ts';
import type { Call, Track } from './scoreboard.ts';
import { AHEAD, conditionWhen, SAME_BET, togetherness, type OpenTrade, type PastTrade, type Sheet } from './sheet.ts';
import type { Condition } from './types.ts';

const pct = (x: number, digits = 2) => `${(100 * x).toFixed(digits)}%`;
const signed = (x: number, digits = 2) => `${x >= 0 ? '+' : ''}${pct(x, digits)}`;
const dollars = (x: number) => `${x < 0 ? '-' : ''}$${Math.abs(x) >= 1e9 ? `${(Math.abs(x) / 1e9).toFixed(2)}bn` : Math.abs(x) >= 1e6 ? `${(Math.abs(x) / 1e6).toFixed(1)}m` : Math.abs(x) >= 1e4 ? `${(Math.abs(x) / 1e3).toFixed(0)}k` : Math.abs(x).toFixed(2)}`;
const price = (x: number) => Number(x.toPrecision(6)).toString();
const hoursOf = (ms: number) => (ms >= 48 * HOUR ? `${Math.round(ms / HOUR / 24)} days` : ms >= HOUR ? `${Math.round(ms / HOUR)} h` : `${Math.max(1, Math.round(ms / 60_000))} min`);
const mean = (values: readonly number[]) => values.reduce((sum, x) => sum + x, 0) / values.length;
const last = <T>(list: readonly T[], n: number) => list.slice(Math.max(0, list.length - n));

export const CONDITION_WORDS: Record<Condition, string> = {
  rising: 'rising',
  falling: 'falling',
  sideways: 'going sideways',
  stormy: 'stormy (hourly swings more than twice the usual)',
};

function openTrade(trade: OpenTrade, now: number, at: number): string {
  const way = (at / trade.entry - 1) * (trade.side === 'buy' ? 1 : -1);
  return (
    `open trade: ${trade.side === 'buy' ? 'BOUGHT' : 'SOLD'} at ${price(trade.entry)}, ${hoursOf(now - trade.openedAt)} ago, price ${signed(way)} in its direction, ` +
    `${dollars(trade.gain)} after fees, stop ${trade.stop ? price(trade.stop) : 'none'}, target ${trade.target ? price(trade.target) : 'none'}`
  );
}

function longWayWords({ month, quarter, way }: LongWay): string {
  if (month === null) return 'not known, the market is too young';
  const moves = `30 days ${signed(month, 1)}, 90 days ${quarter === null ? 'not known' : signed(quarter, 1)}`;
  return `${way === 1 ? 'up' : way === -1 ? 'down' : 'undecided'} (${moves})`;
}

/** Seen by everybody. */
export function headline(sheet: Sheet, now: number): string {
  const parts = [
    `${sheet.symbol} (${sheet.name}, ${sheet.category}) ${price(sheet.price)}`,
    sheet.condition ? `condition: ${CONDITION_WORDS[sheet.condition]} for ${sheet.lasting} h` : 'condition: not known, too little history',
    `the long way: ${longWayWords(sheet.long)}`,
    sheet.usualHour && `a usual hour swings ${pct(sheet.usualHour)}`,
    sheet.expected && `probable size of the move in the next ${AHEAD} hours ${pct(sheet.expected)}, up or down`,
    `a trade costs ${pct(sheet.cost, 3)}${sheet.expected ? `, the probable move is ${(sheet.expected / sheet.cost).toFixed(1)} times that` : ''}`,
    sheet.open && openTrade(sheet.open, now, sheet.price),
  ];
  return parts.filter(Boolean).join(' | ');
}

const averageOver = (closes: readonly number[], length: number) => {
  const k = 2 / (length + 1);
  return closes.reduce((average, c) => average + k * (c - average), closes[0]!);
};

export function chartBrief(sheet: Sheet, now: number): string {
  const { hours, days, minutes, usualHour: usual, price: at } = sheet;
  if (!usual || hours.length < 100) return 'The chart is not available: too little history.';
  const closes = hours.map((h) => h.c);
  const place = (bars: readonly Bar[]) => {
    const high = Math.max(...bars.map((b) => b.h), at);
    const low = Math.min(...bars.map((b) => b.l), at);
    return `${pct((at - low) / (high - low || 1), 0)} (${price(low)} to ${price(high)})`;
  };
  const steps = (bars: ReadonlyArray<{ c: number }>, size: number, count: number) => {
    const picked = last(bars, size * count + 1).filter((_, i, all) => (all.length - 1 - i) % size === 0);
    return picked.slice(1).map((b, i) => signed(b.c / picked[i]!.c - 1)).join(' ');
  };
  const yearAgo = days[days.length - 1 - 365];
  const [fast, slow] = [averageOver(last(closes, 120), 20), averageOver(last(closes, 200), 50)];
  // The running hour is not finished: compare the last full one with the same hour of the last days.
  const full = hours.at(-2)!;
  const sameHour = last(hours.slice(0, -2), 14 * 24).filter((h) => (full.t - h.t) % (24 * HOUR) === 0);
  const turn = (p: Turn) => `${p.high ? 'high' : 'low'} ${price(p.price)} (${hoursOf(Math.max(HOUR, now - p.at))} ago)`;
  const level = (l: { price: number; turns: number }) => `${price(l.price)} (${l.turns} turns, ${(Math.abs(l.price / at - 1) / usual).toFixed(1)} usual hours away)`;
  return [
    `last 3 days in steps of 4 hours: ${steps(hours, 4, 18)}`,
    `last 12 hours: ${steps(hours, 1, 12)}`,
    minutes.length > 24 && `last 2 hours in steps of 10 minutes: ${steps(minutes, 2, 12)}`,
    `turning points: ${last(turns(last(hours, 120), 2.5 * usual), 6).map(turn).join(', ')} (higher highs and higher lows make a rise)`,
    `place between low and high: ${place(last(hours, 24))} of 24 hours, ${place(last(hours, 168))} of 7 days, ${place(last(hours, 720))} of 30 days`,
    `turned before above: ${sheet.levels.above.map(level).join(', ') || 'nowhere in 14 days'}; below: ${sheet.levels.below.map(level).join(', ') || 'nowhere in 14 days'}`,
    `price against its 20-hour average ${signed(at / fast - 1)}, 20-hour against 50-hour average ${signed(fast / slow - 1)}`,
    sameHour.length > 5 && `volume of the last full hour: ${(full.v / (mean(sameHour.map((h) => h.v)) || 1)).toFixed(1)}x the usual for that hour of the day`,
    yearAgo && `against a year ago: ${signed(at / yearAgo.c - 1, 1)}`,
  ]
    .filter(Boolean)
    .join('\n');
}

export function flowBrief(sheet: Sheet): string {
  const { listing, payments, holding, usualHour: usual, book } = sheet;
  const lines: string[] = [];
  if (listing.funding !== null) {
    const week = paymentNow(payments, listing.funding);
    const [side, dear] = holding.buy > holding.sell ? (['bought', holding.buy] as const) : (['sold', holding.sell] as const);
    lines.push(
      `hourly payment (positive: buyers pay sellers): ${signed(listing.funding, 4)}` +
        (week ? `, usual of 7 days ${signed(week.usual, 4)}, now higher than in ${pct(week.lower, 0)} of those hours` : '') +
        (dear >= 0.0002 ? `; to hold what was ${side} for 8 hours costs about ${pct(dear)}` : ''),
    );
  }
  if (listing.premium !== null) {
    const past = payments.map((p) => p.premium).filter(Number.isFinite);
    lines.push(`price against the index: ${signed(listing.premium, 3)}${past.length > 24 ? `, usual of 7 days ${signed(mean(past), 3)}` : ''}`);
  }
  if (listing.openInterest) lines.push(`open in this market: ${dollars(listing.openInterest * sheet.price)}`);
  for (const change of sheet.changes) {
    lines.push(`last ${change.hours} h: open amount ${signed(change.open, 1)} while the price went ${signed(change.price)}: ${meaningOf(change)}`);
  }
  if (sheet.changes.length === 0) lines.push('how the open amount changed: not known yet, MATS has only just begun to write it down');
  const trading = tradingNow(sheet.hours);
  if (trading) {
    lines.push(
      `volume: last hour ${trading.lastHour.toFixed(1)}x, last 4 hours ${trading.fourHours.toFixed(1)}x the average hour of 14 days`,
      `size of an average order: ${dollars(trading.order)} in the last 4 hours, ${dollars(trading.usualOrder)} usually`,
    );
  }
  if (book && usual) {
    lines.push(`orders waiting within ${pct(book.within)}: ${dollars(book.buyers)} to buy, ${dollars(book.sellers)} to sell (they can be withdrawn at any time)`);
  }
  return lines.join('\n');
}

/** How many markets of each kind stand higher than a day ago. */
export function breadth(markets: ReadonlyArray<{ category: string; priceChangePercent: number; volume24h: number }>): string {
  const kinds = new Map<string, number[]>();
  for (const m of [...markets].sort((a, b) => b.volume24h - a.volume24h)) {
    const list = kinds.get(m.category) ?? [];
    if (list.length < 40 && m.volume24h > 100_000) list.push(m.priceChangePercent / 100);
    kinds.set(m.category, list);
  }
  return [...kinds]
    .filter(([, moves]) => moves.length >= 3)
    .map(([kind, moves]) => {
      const middle = [...moves].sort((a, b) => a - b)[Math.floor(moves.length / 2)]!;
      return `${kind}: ${moves.filter((m) => m > 0).length} of ${moves.length} higher than a day ago, the middle one ${signed(middle)}`;
    })
    .join('\n');
}

export function oddsBrief(sheet: Sheet, now: number): string {
  const { condition, oddsHere, oddsAlways, hours, past } = sheet;
  const odds = (title: string, o: typeof oddsHere) =>
    o &&
    `${title}: ${o.cases} cases, higher ${AHEAD} hours later in ${pct(o.up, 0)}, average ${signed(o.mean)}, half of the moves smaller than ${pct(o.typical)}; ` +
      (o.clear ? 'clearly more than chance' : 'not clearly different from chance');
  const mine = past.filter((t) => now - t.closedAt < 60 * 24 * HOUR);
  const tally = (trades: readonly PastTrade[]) =>
    `${trades.filter((t) => t.gain > 0).length} of ${trades.length} won, ${dollars(trades.reduce((sum, t) => sum + t.gain, 0))} together`;
  const alike = condition ? mine.filter((t) => conditionWhen(hours, t.openedAt) === condition) : [];
  return [
    condition && odds(`after hours in which this market was ${CONDITION_WORDS[condition]} (100 days)`, oddsHere),
    odds('after any hour (100 days)', oddsAlways),
    mine.length > 0 ? `MATS's own trades here in 60 days: ${tally(mine)}` : 'MATS has not closed a trade here in 60 days',
    ...(['buy', 'sell'] as const).map((side) => {
      const trades = alike.filter((t) => t.side === side);
      return trades.length > 0 && `opened in the same condition, ${side === 'buy' ? 'bought' : 'sold'}: ${tally(trades)}`;
    }),
  ]
    .filter(Boolean)
    .join('\n');
}

export function newsBrief(sheet: Sheet, now: number, priceAt: (at: number) => number | null): string {
  if (sheet.news.length === 0) return 'no headlines found';
  return sheet.news
    .map(({ title, publisher, at }) => {
      const then = at === null ? null : priceAt(at);
      const before = at === null ? null : priceAt(at - AHEAD * HOUR);
      const moves = then && before ? `; price ${signed(then / before - 1)} in the ${AHEAD} hours before it, ${signed(sheet.price / then - 1)} since` : '';
      return `- ${title.slice(0, 160)} (${publisher}, ${at === null ? 'no date' : `${hoursOf(now - at)} ago`}${moves})`;
    })
    .join('\n');
}

export const worldBrief = (headlines: readonly Headline[], now: number): string =>
  headlines.map(({ title, publisher, at }) => `- ${title.slice(0, 160)} (${publisher}${at === null ? '' : `, ${hoursOf(now - at)} ago`})`).join('\n');

/** For the member who watches the money: the open trades, and which of them are really the same bet. */
export function riskBrief(sheets: readonly Sheet[], equity: number): string {
  const open = sheets.filter((s) => s.open);
  const lines = open.map((s) => {
    const { stop, side, thesis } = s.open!;
    const left = stop ? ((s.price - stop) / s.price) * (side === 'buy' ? 1 : -1) : null;
    return `${s.symbol}: ${left === null ? 'no stop is known' : `the stop is ${pct(left)} away${s.usualHour ? `, ${(left / s.usualHour).toFixed(1)} usual hours` : ''}`}; opened because: ${thesis || 'no reason was written down'}`;
  });
  for (let i = 0; i < open.length; i++) {
    for (let j = i + 1; j < open.length; j++) {
      const same = togetherness(open[i]!.hours, open[j]!.hours);
      if (same !== null && Math.abs(same) >= SAME_BET) lines.push(`${open[i]!.symbol} and ${open[j]!.symbol} moved together ${same.toFixed(2)} in the last month (1 = the same bet, -1 = the opposite one)`);
    }
  }
  return `account ${dollars(equity)}, open trades together ${dollars(open.reduce((sum, s) => sum + s.open!.gain, 0))}\n${lines.join('\n')}`;
}

export function trackWords(track: Track): string {
  if (track.judged < 5) return 'no record yet';
  return `right in ${track.right} of ${track.judged} views, on average ${track.skill >= 0 ? '+' : ''}${track.skill.toFixed(2)} probable moves`;
}

/** The last views of a member that went wrong, shown to itself. */
export function mistakesBrief(calls: readonly Call[], now: number): string {
  return calls
    .map((c) => `- ${c.symbol}, ${hoursOf(now - c.at)} ago: you said ${c.view} ${(c.strength ?? 0).toFixed(2)} because "${c.why!.slice(0, 200)}". The price went ${pct(Math.abs(c.result! * c.expected))} the other way.`)
    .join('\n');
}

/** The last trades and what the reviews said about them, newest first. */
export function lessons(past: readonly PastTrade[], now: number): string {
  return [...past]
    .sort((a, b) => b.closedAt - a.closedAt)
    .slice(0, 6)
    .map(
      (t) =>
        `- ${t.symbol} ${t.side === 'buy' ? 'bought' : 'sold'}, closed ${hoursOf(now - t.closedAt)} ago after ${hoursOf(t.closedAt - t.openedAt)}: ${dollars(t.gain)} after fees, ended by ${t.how}` +
        (t.review ? `. Review: ${t.review.replace(/\s+/g, ' ').slice(0, 260)}` : ''),
    )
    .join('\n');
}
