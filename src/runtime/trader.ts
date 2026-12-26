// ─── The round ───
// What MATS does every few minutes:
//
//   1. compares the books with the exchange, puts back a missing stop, checks the loss limits;
//   2. looks after the open trades without asking anybody (trading/exits.ts);
//   3. as often as the owner chose: a look of the team (team/desk.ts), and what it has decided
//      is carried out, closings first, then openings, the strongest first;
//   4. looks back on trades that have ended, lets the agents learn, and looks for upgrades.
//
// The first two also happen while MATS is paused: an open trade is never left alone.
//
// Earlier versions waited with an order for the next five-minute bar to end. That
// is gone: the price ran on meanwhile, and nothing showed that it helped.

import type { Settings, TradeMode } from '../config/settings.ts';
import type { LiveFeed } from '../data/live-feed.ts';
import type { Markets } from '../data/markets.ts';
import { PLAIN_LANGUAGES } from '../llm/plain-words.ts';
import { createLogger } from '../observability/logger.ts';
import { howItEnded } from '../team/assistant.ts';
import { HOUR } from '../team/conditions.ts';
import type { Desk, Outcome, Standing } from '../team/desk.ts';
import { forbiddenByOwner, rulesText, type OwnerRules } from '../team/owner-rules.ts';
import { teaches, type Reviews } from '../team/reviews.ts';
import type { Barrier } from '../team/rules.ts';
import type { School } from '../team/school.ts';
import type { OpenTrade, PastTrade } from '../team/sheet.ts';
import type { Decision, Said } from '../team/team.ts';
import { trusted } from '../team/training.ts';
import type { Member, Side } from '../team/types.ts';
import { depositOf, gainOf, LEAST_ORDER_USD } from '../trading/amounts.ts';
import { endedBy, stopAtEntry } from '../trading/exits.ts';
import { feeRateIn } from '../trading/fees.ts';
import type { RealMoneyGuard, RealStop } from '../trading/real-money-guard.ts';
import type { Position } from '../trading/types.ts';
import type { Upgrades } from '../upgrade/upgrades.ts';
import { AsyncMutex } from '../utils/concurrency.ts';
import { LookClock } from '../utils/look-clock.ts';
import { isShuttingDown } from '../utils/shutdown.ts';
import type { RunState } from './run-state.ts';
import type { Trades } from './trades.ts';

const log = createLogger({ phase: 'trader' });

const FIRST_ROUND_MS = 5_000;
const CARE_EVERY_MS = 15_000;
const TRY_AGAIN_MS = 500;
/** Older prices do not tell whether a market has turned. */
const HOURS_FRESH_MS = 2 * HOUR;

const say = (err: unknown) => (err instanceof Error ? err.message : String(err));
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface Office {
  settings: Settings;
  run: RunState;
  trades: Trades;
  guard: RealMoneyGuard;
  markets: Pick<Markets, 'all' | 'find' | 'officialName'>;
  feed: Pick<LiveFeed, 'watch'>;
  desk: Desk;
  school: School;
  rules: OwnerRules;
  reviews: Reviews;
  upgrades: Upgrades;
  /** A trade has just been opened. */
  opened(trade: Position): void;
  /** The books have changed: they are written down, and the page is told. */
  changed(): void;
  /** Something else the page shows has changed. */
  tell(): void;
}

export class Trader {
  readonly clock = new LookClock((look) => void this.round(look));
  /** Since when the team has been at work; null between the looks. */
  lookingSince: number | null = null;
  /** Who is thinking or has already spoken in this look. */
  progress: Partial<Record<Member, 'thinking' | Said>> = {};
  private readonly office: Office;
  /** The real account has answered in this round. */
  private accountKnown = false;
  private readonly oneRound = new AsyncMutex();
  private readonly oneCare = new AsyncMutex();
  private timers: NodeJS.Timeout[] = [];

  constructor(office: Office) {
    this.office = office;
  }

  // ─── When ───

  private get period(): number {
    return this.office.settings.get().cyclePeriodMinutes * 60_000;
  }

  start(): void {
    this.clock.start(this.period);
    this.timers = [setInterval(() => void this.care(), CARE_EVERY_MS), setTimeout(() => void this.round(true), FIRST_ROUND_MS)];
  }

  stop(): void {
    this.clock.stop();
    for (const timer of this.timers) clearTimeout(timer);
  }

  /** The owner has chosen another time between two looks. */
  restartClock(): void {
    this.clock.start(this.period);
  }

  /** A look now, or as soon as the round that is running has ended. `wanted`: the owner has asked for it. */
  lookSoon(wanted: boolean, tries = 240): void {
    if (this.office.run.paused || isShuttingDown()) return;
    if (this.oneRound.isLocked()) {
      if (tries > 0) setTimeout(() => this.lookSoon(wanted, tries - 1), TRY_AGAIN_MS);
      return;
    }
    this.clock.start(this.period);
    void this.round(true, wanted);
  }

  /** For work that can wait: goes on between two rounds. Throws while MATS is paused, because then no AI is asked. */
  async free(): Promise<void> {
    while (!this.office.run.paused && !isShuttingDown()) {
      if (!this.oneRound.isLocked()) return;
      await wait(1_000);
    }
    throw new Error('MATS is paused');
  }

  /** One round; none when another one is still running. */
  async round(look: boolean, wanted = false): Promise<void> {
    if (isShuttingDown()) return;
    const { run, reviews, school, trades, upgrades } = this.office;
    const done = await this.oneRound.tryRunExclusive(async () => {
      try {
        await this.tidy();
        if (look && !run.paused) await this.look(wanted);
      } catch (err) {
        log.error(`The round was cut short: ${say(err)}`);
        upgrades.broke(err);
      }
    });
    if (!done.acquired || run.paused || isShuttingDown()) return;
    void reviews
      .catchUp(trades.kind)
      .then(() => school.open())
      .then(() => upgrades.work());
  }

  // ─── Without the team ───

  private async tidy(): Promise<void> {
    const { trades, desk, settings, markets, feed, changed } = this.office;
    await markets.all();
    const running = () => trades.running().map((t) => markets.officialName(t.symbol));
    if (trades.kind === 'real') {
      // A trade may have ended while MATS was off. What it has cost to hold it must be known before it is booked.
      await desk.follow(running());
      await trades.real.sync();
      await trades.real.syncStops();
      await this.readAccount();
    }
    this.pauseAfterFall();
    const chosen = settings.get().tradingMarkets.map((s) => markets.officialName(s));
    const open = running();
    feed.watch([...chosen, ...open]);
    await desk.prepare(chosen, open);
    // When a company splits its shares, the exchange carries a real trade on by itself, and maybe earlier than the bars show it.
    for (const { symbol, averageEntryPrice, openedAt } of trades.kind === 'paper' ? trades.running() : []) {
      trades.books.split(symbol, 'paper', desk.history.splitSince(markets.officialName(symbol), averageEntryPrice, openedAt));
    }
    await this.care();
    changed();
  }

  /** What is in the real account, and what it has won or lost. */
  async readAccount(): Promise<void> {
    const { trades, guard } = this.office;
    this.accountKnown = false;
    try {
      const { total } = await trades.real.getBalance();
      await guard.check(trades.real.getHyperliquidAccount().walletAddress, total);
      this.accountKnown = true;
    } catch (err) {
      log.warn(`The real account could not be read: ${say(err)}`);
    }
  }

  /** Why nothing new may be opened after losses; null when it may. */
  lossStop(): RealStop | null {
    const { trades, guard } = this.office;
    return trades.kind === 'real' ? guard.view().stop : (trades.books.lossStop()?.stop ?? null);
  }

  /** After a deep fall MATS stops by itself. Whether to go on is the owner's decision. */
  private pauseAfterFall(): void {
    const { run } = this.office;
    if (run.paused || this.lossStop() !== 'fall') return;
    run.pause();
    log.warn('⛔ The account has fallen too far from its best moment: MATS has paused itself.');
  }

  /** The rules that end a trade or secure it. Every fifteen seconds, also during a look and while MATS is paused. */
  async care(): Promise<void> {
    const { trades, desk, markets, changed } = this.office;
    await this.oneCare.tryRunExclusive(async () => {
      for (const trade of trades.running()) {
        const { symbol } = trade;
        const price = trades.livePrice(symbol);
        if (price === null) continue;
        const now = Date.now();
        const known = desk.history.hours(markets.officialName(symbol));
        const hours = now - (known.at(-1)?.t ?? 0) < HOURS_FRESH_MS ? known : [];
        const running = {
          side: trade.side,
          entry: trade.averageEntryPrice,
          openedAt: trade.openedAt,
          stop: trade.stopLossPrice,
          firstStop: trade.originalStopLossPrice,
          best: trade.bestPrice ?? trade.averageEntryPrice,
        };
        const around = { now, price, hours, feeRate: feeRateIn(symbol) };
        const end = endedBy(running, around);
        const even = end ? null : stopAtEntry(running, around);
        if (end) {
          log.info(`${symbol}: ${end.why}, the trade is closed`);
          trades.books.say(symbol, trades.kind, { exitThesis: end.why });
          await trades.close(symbol, end.rule);
        } else if (even !== null && (await trades.moveStop(symbol, even))) {
          log.info(`${symbol}: has gained what it risked, its stop now stands at the entry`);
        } else continue;
        changed();
      }
    });
  }

  // ─── A look of the team ───

  private async look(wanted: boolean): Promise<void> {
    const { desk, trades, settings, run, changed, tell } = this.office;
    if (settings.get().tradingMarkets.length === 0 && trades.running().length === 0) return;
    const { kind } = trades;
    const stillWanted = () => !run.paused && !isShuttingDown() && trades.kind === kind;
    const began = Date.now();
    this.progress = {};
    // Most looks ask nobody. The page only says that the team is thinking when it is.
    if (wanted) this.lookingSince = began;
    tell();
    try {
      const { decisions } = await desk.look(this.standing(wanted, stillWanted), (member, state) => {
        if (state === 'thinking') this.lookingSince ??= began;
        this.progress[member] = state;
        tell();
      });
      await this.act(decisions, kind, stillWanted);
    } finally {
      this.lookingSince = null;
      this.progress = {};
      changed();
    }
  }

  private equity(): number {
    const { trades } = this.office;
    return trades.kind === 'real' ? (trades.real.lastBalance?.total ?? 0) : trades.books.equity();
  }

  /** Something that forbids every new trade; then only markets with an open trade are worth a question. */
  private nothingNew(): Barrier | null {
    const { trades, desk, settings } = this.office;
    const { leverage, maxPortionPct } = settings.get();
    const real = trades.kind === 'real';
    const balance = trades.real.lastBalance;
    const stop = this.lossStop();
    if (stop === 'unknown' || (real && !(balance && this.accountKnown))) {
      return { rule: 'limit', why: 'Hyperliquid did not say what is in the account and what it has lost', figures: { kind: 'unknown' } };
    }
    if (stop) return { rule: 'limit', why: `the loss limit is reached (${stop})`, figures: { kind: stop } };
    if (real) {
      if (trades.real.marketsWithoutStop().length > 1) return { rule: 'stop', why: 'the exchange has refused the stops of several markets, and nothing new is opened for a day' };
      const missing = (['meta_agent', 'skeptics'] as const).find((m) => !trusted(desk.fit.of(m).exam));
      if (missing) {
        const { exam } = desk.fit.of(missing);
        return {
          rule: 'exam',
          why: `the ${missing === 'skeptics' ? 'Doubter' : 'Leader'} has not passed the exam with this AI, and until then real money is not touched`,
          figures: { member: missing, ...(exam && { score: Number(exam.score.toFixed(2)) }) },
        };
      }
    }
    const equity = this.equity();
    const free = real ? balance!.free : trades.books.account().balance;
    if (Math.min(equity, free * leverage) < LEAST_ORDER_USD) {
      return { rule: 'money', why: `there is not enough money for the smallest order of ${LEAST_ORDER_USD} dollars`, figures: { least: LEAST_ORDER_USD } };
    }
    const deposits = trades.running().reduce((sum, t) => sum + depositOf(t), 0);
    if ((maxPortionPct * equity - deposits) * leverage < LEAST_ORDER_USD) {
      return { rule: 'room', why: `the open trades already use the ${(100 * maxPortionPct).toFixed(0)}% of the account the owner allows`, figures: { most: maxPortionPct } };
    }
    return null;
  }

  private standing(wanted: boolean, stillWanted: () => boolean): Standing {
    const { trades, settings, rules, markets } = this.office;
    const { tradingMarkets, language } = settings.get();
    const named = (symbol: string) => markets.officialName(symbol);
    const owners = rules.get();
    const now = Date.now();
    return {
      chosen: tradingMarkets.map(named),
      open: trades.running().map((t): OpenTrade => ({
        symbol: named(t.symbol),
        side: t.side,
        entry: t.averageEntryPrice,
        openedAt: t.openedAt,
        gain: gainOf(t, t.currentPrice) - 2 * feeRateIn(t.symbol) * t.averageEntryPrice * t.quantity,
        stop: t.stopLossPrice ?? null,
        target: t.takeProfitPrice ?? null,
        thesis: [t.entryThesis, t.wrongIf && `Wrong if: ${t.wrongIf}`].filter(Boolean).join(' '),
      })),
      past: trades.books.closedTrades(trades.kind).filter(teaches).map((t): PastTrade => ({
        symbol: named(t.symbol),
        side: t.side,
        openedAt: t.openedAt,
        closedAt: t.closedAt,
        gain: t.pnl,
        how: howItEnded(t),
        review: t.postReview ?? '',
      })),
      equity: this.equity(),
      nothingNew: this.nothingNew(),
      ownTrades: trades.kind === 'real' ? trades.real.getUsersTrades().map((t) => named(t.symbol)) : [],
      withoutStop: trades.kind === 'real' ? trades.real.marketsWithoutStop().map(named) : [],
      ownerForbids: (symbol, side) => forbiddenByOwner(owners, symbol, side, now)?.text ?? null,
      rules: rulesText(owners),
      language: PLAIN_LANGUAGES[language],
      wanted,
      stillWanted,
    };
  }

  /** Closings first: they make room and end a risk. */
  private async act(decisions: readonly Decision[], kind: TradeMode, stillWanted: () => boolean): Promise<void> {
    const { desk, trades } = this.office;
    const { books } = trades;
    const wanted = decisions.filter((d) => !d.stopped);
    for (const { symbol, action, why } of wanted) {
      if (action === 'hold' && why) books.say(symbol, kind, { holdReason: why });
      if (action !== 'close') continue;
      books.say(symbol, kind, { exitThesis: why });
      const closed = stillWanted() && (await trades.close(symbol, 'consensus'));
      // Its stop may have been faster.
      const gone = closed || !books.tradeIn(symbol, kind);
      if (!gone) books.say(symbol, kind, { exitThesis: undefined });
      desk.settle(symbol, gone ? { done: true } : { done: false, by: stillWanted() ? 'order' : 'paused', detail: 'the trade could not be closed' });
    }
    const opened: Array<{ symbol: string; side: Side }> = [];
    for (const decision of wanted.toSorted((a, b) => b.strength - a.strength)) {
      const { symbol, action } = decision;
      if (action !== 'buy' && action !== 'sell') continue;
      const outcome = await this.open(decision, action, opened, stillWanted);
      if (outcome.done) opened.push({ symbol, side: action });
      desk.settle(symbol, outcome);
    }
  }

  private async open({ symbol, why, wrongIf }: Decision, side: Side, opened: ReadonlyArray<{ symbol: string; side: Side }>, stillWanted: () => boolean): Promise<Outcome> {
    const { desk, trades, settings, markets } = this.office;
    // The list may be as old as the question. With an old price nobody would notice that the market has moved.
    const price = trades.livePrice(symbol) ?? (await markets.all().then(() => markets.find(symbol)?.price, () => undefined));
    if (!price) return { done: false, by: 'data', detail: 'no price is known' };
    const late = desk.tooLate(symbol, side, price, opened);
    if (late) return { done: false, by: late.rule, detail: late.why, figures: late.figures };
    const { positionSizePct: sizePct, leverage } = settings.get();
    const hours = desk.history.hours(symbol);
    const answer = await trades.open({ symbol, side, price, sizePct, leverage, hours, why, wrongIf }, stillWanted);
    if (!answer.success) return { done: false, by: stillWanted() ? 'order' : 'paused', detail: answer.error };
    const trade = trades.books.tradeIn(symbol, trades.kind);
    if (trade) this.office.opened(trade);
    return { done: true };
  }
}
