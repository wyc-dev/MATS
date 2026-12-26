// ─── The team at its desk ───
// Everything the team needs between two looks is kept here: the prices of a
// hundred days, who comes and leaves, who was right, how each AI works best.
//
// A look begins with arithmetic. The team is called only for markets in which
// a trade could be opened, or one has been open for an hour, and only when
// something has happened since the last time: a move, another condition, the
// end of a trade, several new headlines, or an hour gone by.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Candle } from '../data/candle-cache.ts';
import type { Market } from '../data/markets.ts';
import type { Headline } from '../data/news.ts';
import { createLogger } from '../observability/logger.ts';
import { atomicWriteFileSafe } from '../utils/concurrency.ts';
import { breadth, worldBrief } from './briefs.ts';
import { HOUR, usualHour, type LongWay } from './conditions.ts';
import { Fit } from './fit.ts';
import { FlowRecord } from './flow.ts';
import { MarketHistory, type AskHyperliquid } from './history.ts';
import { barriersFor, sameBet, young, type Barrier, type Barriers, type Refusal, type Rule } from './rules.ts';
import { Scoreboard } from './scoreboard.ts';
import { measure, readBook, type Measured, type OpenTrade, type PastTrade, type Sheet } from './sheet.ts';
import { Team, type Answer, type Decision, type Line, type LookResult, type Progress, type Question, type Said } from './team.ts';
import { MEMBERS, type Condition, type Member, type Side } from './types.ts';

const log = createLogger({ phase: 'desk' });

/** Loaded anew when older than this. */
const FRESH_MS = 60_000;
/** For markets of which only the price at a past moment is wanted. */
const JUDGED_EVERY_MS = HOUR;
const LOOKED_BACK_MS = 60 * 24 * HOUR;
/** The views are about four hours: after one hour they are renewed also without a reason. */
const RENEWED_AFTER_MS = HOUR;
/** In usual hours. */
const MOVED = 0.5;
const NEW_HEADLINES = 3;
const FLOW_HOURS = [1, 4, 24];

/** Where the desk gets its data. */
export interface Sources {
  /** Hyperliquid's public questions. */
  ask: AskHyperliquid;
  markets: { all(): Promise<readonly Market[]>; find(symbol: string): Market | undefined };
  minutes(symbol: string): Promise<Candle[] | null>;
  news(market: Market): Promise<Headline[]>;
  worldNews(): Promise<Headline[]>;
  mood(): Promise<string>;
}

/** How things stand when a look begins. Markets are named as Hyperliquid names them. */
export interface Standing {
  chosen: readonly string[];
  open: readonly OpenTrade[];
  past: readonly PastTrade[];
  equity: number;
  /** Forbids every new trade: a loss limit, no money left. */
  nothingNew: Barrier | null;
  ownTrades: readonly string[];
  withoutStop: readonly string[];
  ownerForbids: (symbol: string, side: Side) => string | null;
  /** The owner's rules as text. */
  rules: string;
  language: string;
  /** The owner has asked for this look: then every market is asked about. */
  wanted?: boolean;
  /** False once the owner has pressed Pause. */
  stillWanted: () => boolean;
}

type Reason = 'first' | 'hour' | 'moved' | 'condition' | 'trade' | 'free' | 'news' | 'wanted';

/** How a market stood when the team was last asked about it. */
export interface Asked {
  at: number;
  price: number;
  condition: Condition | null;
  trade: number | null;
  /** The sides that could be opened. */
  free: string;
}

const freeSides = ({ buy, sell }: Barriers) => `${buy ? '' : 'buy'}${sell ? '' : 'sell'}`;
/** A side that could not be opened last time. One that is lost gives nobody anything to decide. */
const newlyFree = ({ buy, sell }: Barriers, before: string) => (!buy && !before.includes('buy')) || (!sell && !before.includes('sell'));

/** Why the team should be asked about this market again; null when nothing has happened. */
export function reasonToAsk(sheet: Sheet, last: Asked | undefined, now: number): Reason | null {
  if (!last) return 'first';
  if (now - last.at >= RENEWED_AFTER_MS) return 'hour';
  // A trade has ended. One that the team has only just opened itself is no news.
  if (last.trade !== null && sheet.open?.openedAt !== last.trade) return 'trade';
  if (sheet.condition !== last.condition) return 'condition';
  if (!sheet.open && newlyFree(sheet.barriers, last.free)) return 'free';
  if (sheet.usualHour && Math.abs(sheet.price / last.price - 1) >= MOVED * sheet.usualHour) return 'moved';
  return sheet.news.filter((h) => h.at !== null && h.at > last.at).length >= NEW_HEADLINES ? 'news' : null;
}

/** What became of a decision to act. */
export type Outcome = { done: true } | { done: false; by: Rule | 'order' | 'paused'; detail: string; figures?: Barrier['figures'] };

/** What the page tells about one market. */
export interface MarketView {
  symbol: string;
  condition: Condition | null;
  /** Hours. */
  lasting: number;
  long: LongWay;
  /** When it was last measured. */
  at: number;
  /** Why nothing can be opened, for each side; both null: everything is possible. */
  barriers: Barriers;
  /** The last decision of the team, and when. The outcome is missing as long as there was nothing to do. */
  decision: (Decision & { at: number; outcome?: Outcome }) | null;
}

/** What a member said last about every market: a look often asks about a few of them only. */
export interface MemberView extends Said {
  lines: Array<Line & { at: number }>;
}

interface DeskLook extends LookResult {
  at: number;
  /** Markets the team was asked about, and why. */
  asked: Array<{ symbol: string; reason: Reason }>;
}

interface SavedLook {
  at: number;
  durationMs: number;
  questions: number;
  markets: MarketView[];
  members: MemberView[];
  /** Markets the team was asked about in the last look, and why. */
  reasons: DeskLook['asked'];
  asked: Record<string, Asked>;
  refusals: Record<string, Refusal>;
}

const NOTHING_YET: SavedLook = { at: 0, durationMs: 0, questions: 0, markets: [], members: [], reasons: [], asked: {}, refusals: {} };

export class Desk {
  readonly scoreboard: Scoreboard;
  readonly fit: Fit;
  readonly history: MarketHistory;
  private readonly flow: FlowRecord;
  private readonly team: Team;
  private readonly from: Sources;
  private readonly lookFile: string;
  private readonly loadedAt = new Map<string, number>();
  private last: SavedLook = NOTHING_YET;

  constructor(folder: string, from: Sources, ask: (question: Question) => Promise<Answer>, modelOf: (member: Member) => string, editionOf: (member: Member) => string) {
    this.from = from;
    this.history = new MarketHistory(from.ask);
    this.flow = new FlowRecord(join(folder, 'team-flow.json'));
    this.scoreboard = new Scoreboard(join(folder, 'team-record.json'), modelOf);
    this.fit = new Fit(join(folder, 'team-fit.json'), modelOf, editionOf);
    this.team = new Team(ask, this.scoreboard, this.fit);
    this.lookFile = join(folder, 'last-look.json');
    if (!existsSync(this.lookFile)) return;
    try {
      this.last = { ...this.last, ...(JSON.parse(readFileSync(this.lookFile, 'utf8')) as SavedLook) };
    } catch {
      /* The next look writes it anew. */
    }
  }

  /** What the page shows of the last looks. */
  view(): Omit<SavedLook, 'asked' | 'refusals'> {
    const { asked: _asked, refusals: _refusals, ...view } = this.last;
    return view;
  }

  /**
   * Minutes may have passed since the question. Forbids the trade when the price is no longer the one the team has
   * judged, or when a trade of the same look (`opened`) is the same bet.
   */
  tooLate(symbol: string, side: Side, price: number, opened: readonly { symbol: string; side: Side }[]): Barrier | null {
    const hours = this.history.hours(symbol);
    const usual = usualHour(hours);
    const asked = this.last.asked[symbol];
    const move = asked ? price / asked.price - 1 : 0;
    if (usual && Math.abs(move) >= MOVED * usual) {
      return { rule: 'moved', why: `the price has moved ${(100 * move).toFixed(2)}% since the team was asked`, figures: { move } };
    }
    return sameBet({ symbol, hours }, side, opened.map((trade) => ({ trade, hours: this.history.hours(trade.symbol) })));
  }

  /** What became of the last decision for this market. */
  settle(symbol: string, outcome: Outcome): void {
    const decision = this.last.markets.find((m) => m.symbol === symbol)?.decision;
    if (!decision) return;
    decision.outcome = outcome;
    this.save();
  }

  /** Forgets everything the team has said and learned; what it knows about the markets stays. */
  startOver(): void {
    this.scoreboard.startOver();
    this.fit.startOver();
    this.last = NOTHING_YET;
    this.save();
  }

  private save(): void {
    atomicWriteFileSafe(this.lookFile, JSON.stringify(this.last));
  }

  /** Between the looks: prices of the open trades, who came and left, and how the views of four hours ago turned out. */
  async prepare(chosen: readonly string[], open: readonly string[], now = Date.now()): Promise<void> {
    await this.from.markets.all();
    for (const symbol of new Set([...chosen, ...open])) {
      const listing = this.from.markets.find(symbol);
      if (listing) this.flow.note(listing.symbol, listing.openInterest, listing.price, now);
    }
    this.flow.save();
    const due = this.scoreboard.due(now);
    await Promise.all([this.follow(open, now), ...due.filter((s) => !open.includes(s)).map((s) => this.load(s, JUDGED_EVERY_MS, now))]);
    if (due.length > 0) this.scoreboard.judge((symbol, at) => this.history.priceAt(symbol, at), now);
  }

  /** The hours and the payments of the markets with an open trade, as they are now. */
  async follow(open: readonly string[], now = Date.now()): Promise<void> {
    await Promise.all(open.map((s) => this.load(s, FRESH_MS, now)));
  }

  private async load(symbol: string, freshMs: number, now: number): Promise<void> {
    if (now - (this.loadedAt.get(symbol) ?? 0) < freshMs) return;
    this.loadedAt.set(symbol, now);
    await this.history.refresh(symbol, now);
    this.flow.restate(symbol, (price, at) => this.history.splitSince(symbol, price, at));
  }

  async look(standing: Standing, progress: Progress = () => undefined, now = Date.now()): Promise<DeskLook> {
    const all = await this.from.markets.all();
    const symbols = [...new Set([...standing.chosen, ...standing.open.map((t) => t.symbol)])];
    const listings = symbols.flatMap((s) => this.from.markets.find(s) ?? []);
    await Promise.all(listings.map((l) => this.load(l.symbol, FRESH_MS, now)));

    const past = standing.past.filter((t) => now - t.closedAt < LOOKED_BACK_MS);
    const measured = listings.map((listing) => this.measure(listing, standing, past, now));
    const open = measured.flatMap((m) => (m.open ? [{ trade: m.open, hours: m.hours }] : []));
    const { nothingNew, ownTrades, withoutStop, ownerForbids } = standing;
    const sheets = measured.map((m): Sheet => ({ ...m, barriers: barriersFor(m, { now, open, nothingNew, ownTrades, withoutStop, refusals: this.last.refusals, ownerForbids }) }));

    // Only here is there anything to decide: a trade could be opened, or one is open and no longer young.
    const inPlay = sheets.filter((s) => (s.open ? !young(s, now) : !s.barriers.buy || !s.barriers.sell));
    const read = await Promise.all(inPlay.map(async (s): Promise<Sheet> => ({ ...s, news: await this.from.news(s.listing) })));
    const asked = read.flatMap((sheet) => {
      const reason = standing.wanted ? 'wanted' : reasonToAsk(sheet, this.last.asked[sheet.symbol], now);
      return reason ? [{ sheet, reason }] : [];
    });
    const result = await this.askTeam(asked.map((a) => a.sheet), standing, past, all, progress);
    const look: DeskLook = { ...result, at: now, asked: asked.map(({ sheet, reason }) => ({ symbol: sheet.symbol, reason })) };
    this.remember(sheets, look);
    log.info(
      `Look over ${sheets.length} markets: ${look.asked.map((a) => `${a.symbol} (${a.reason})`).join(', ') || 'nothing has happened, nobody was asked'}; ` +
        `${result.questions} questions, ${Math.round(result.durationMs / 1000)} s`,
    );
    return look;
  }

  private measure(listing: Market, { open }: Standing, past: readonly PastTrade[], now: number): Measured {
    const { symbol } = listing;
    return measure({
      listing,
      hours: this.history.hours(symbol),
      days: this.history.days(symbol),
      minutes: [],
      payments: this.history.payments(symbol),
      changes: FLOW_HOURS.map((hours) => this.flow.since(symbol, hours, listing.openInterest, listing.price, now)).filter((c) => c !== null),
      book: null,
      open: open.find((t) => t.symbol === symbol) ?? null,
      past: past.filter((t) => t.symbol === symbol),
      news: [],
    });
  }

  private async askTeam(sheets: Sheet[], standing: Standing, past: readonly PastTrade[], all: readonly Market[], progress: Progress): Promise<LookResult> {
    if (sheets.length === 0) return { decisions: [], said: [], questions: 0, durationMs: 0 };
    const complete = await Promise.all(
      sheets.map(async (s): Promise<Sheet> => {
        const usual = usualHour(s.hours);
        const [minutes, book] = await Promise.all([
          this.from.minutes(s.symbol),
          usual ? this.from.ask({ type: 'l2Book', coin: s.symbol, nSigFigs: 4 }).then((answer) => readBook(answer, s.price, usual)).catch(() => null) : null,
        ]);
        return { ...s, minutes: minutes ?? [], book };
      }),
    );
    const [world, mood] = await Promise.all([this.from.worldNews(), sheets.some((s) => s.category === 'crypto') ? this.from.mood() : '']);
    return this.team.look(
      {
        sheets: complete,
        breadth: breadth(all),
        mood,
        worldNews: worldBrief(world, Date.now()),
        priceAt: (symbol, at) => this.history.priceAt(symbol, at),
        equity: standing.equity,
        past,
        rules: standing.rules,
        language: standing.language,
        stillWanted: standing.stillWanted,
      },
      progress,
    );
  }

  private remember(sheets: readonly Sheet[], { decisions, said, at: now, asked: reasons, questions, durationMs }: DeskLook): void {
    const before = this.last;
    const asked = { ...before.asked };
    const refusals = { ...before.refusals };
    const markets = sheets.map((s): MarketView => {
      const decision = decisions.find((d) => d.symbol === s.symbol);
      // Without the Doubter's answer the question is not settled: the market comes up again at the next look.
      if (decision && decision.stopped?.by !== 'silence') {
        asked[s.symbol] = { at: now, price: s.price, condition: s.condition, trade: s.open?.openedAt ?? null, free: freeSides(s.barriers) };
      }
      if (decision?.stopped?.by === 'doubter' && (decision.action === 'buy' || decision.action === 'sell')) refusals[s.symbol] = { side: decision.action, at: now, condition: s.condition };
      const known = before.markets.find((m) => m.symbol === s.symbol)?.decision ?? null;
      return { symbol: s.symbol, condition: s.condition, lasting: s.lasting, long: s.long, at: now, barriers: s.barriers, decision: decision ? { ...decision, at: now } : known };
    });
    const inPlay = (symbol: string) => sheets.some((s) => s.symbol === symbol);
    const members = MEMBERS.flatMap((member): MemberView[] => {
      const known = before.members.find((m) => m.member === member);
      const fresh = said.find((s) => s.member === member);
      if (!fresh) return known ? [known] : [];
      const older = known?.lines.filter((l) => inPlay(l.symbol) && !fresh.lines.some((f) => f.symbol === l.symbol)) ?? [];
      return [{ ...fresh, lines: [...fresh.lines.map((l) => ({ ...l, at: fresh.at })), ...older] }];
    });
    // A market nobody trades any more is asked about anew when it comes back.
    for (const symbol of Object.keys(asked)) if (!inPlay(symbol)) delete asked[symbol];
    this.last = { at: now, durationMs, questions, markets, members, reasons, asked, refusals };
    this.save();
  }
}
