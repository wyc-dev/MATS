// ─── What the page shows ───
// Everything in one piece: after a break the newest message is enough. The page
// names the same fields in ui/src/types.ts; tests/page-contract.test.ts keeps
// both in agreement. Closed trades can be thousands: the page loads them itself
// (GET /api/trades) when `closedStamp` changes.

import { readFileSync } from 'node:fs';
import { config } from '../config/index.ts';
import type { Choices } from '../config/settings.ts';
import type { MarketView, MemberView } from '../team/desk.ts';
import type { ExamResult, Version } from '../team/fit.ts';
import { ROLES, type Role } from '../team/handbook.ts';
import { assignmentOf } from '../team/models.ts';
import type { SchoolState } from '../team/school.ts';
import type { Said } from '../team/team.ts';
import { MEMBERS, type Member, type Side } from '../team/types.ts';
import { feeRateIn } from '../trading/fees.ts';
import type { RealStop } from '../trading/real-money-guard.ts';
import type { Position, TradeRecord } from '../trading/types.ts';
import type { UpgradesView } from '../upgrade/upgrades.ts';
import type { Mats } from './mats.ts';

export const VERSION = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;

/** One of the nine, with everything that is measured about it. */
export interface AgentView {
  role: Role;
  /** Missing for the one that works without an AI. */
  provider: string | null;
  model: string | null;
  /** Uses the AI the owner has connected for all. */
  inherited: boolean;
  /** How often it was right about the next four hours, and how loud its voice is because of that. */
  record: { judged: number; right: number; weight: number; resting: boolean } | null;
  exam: Pick<ExamResult, 'at' | 'score' | 'safe' | 'missed'> | null;
  /** Share of everything that could be checked in its answers. */
  accuracy: number | null;
  /** What it has written down for itself. */
  notes: string[];
  version: number;
  versions: Array<Omit<Version, 'notes'>>;
  /** Markets in one question. */
  atOnce: number | null;
}

export interface LiveData {
  version: string;
  paused: boolean;
  everStarted: boolean;
  nextLookAt: number | null;
  settings: Choices;
  money: {
    /** Null as long as Hyperliquid has not said it. */
    balance: number | null;
    equity: number | null;
    /** What the practice account began with. */
    start: number | null;
    fees: number;
    /** Why nothing new is opened now, and at which losses that happens. */
    limit: { stop: RealStop | null; dailyPct: number; fallPct: number };
  };
  open: Position[];
  closedStamp: string;
  /** Trades the owner opened on Hyperliquid. MATS leaves them alone and stays out of those markets. */
  ownTrades: ReadonlyArray<{ symbol: string; side: Side }>;
  look: {
    /** Since when the team has been at work; null between the looks. */
    since: number | null;
    progress: Partial<Record<Member, 'thinking' | Said>>;
    /** Of the last look. */
    at: number;
    durationMs: number;
    questions: number;
    markets: MarketView[];
    members: MemberView[];
    /** Markets the team was asked about, and why. */
    reasons: Array<{ symbol: string; reason: string }>;
  };
  team: AgentView[];
  /** `enforced`: MATS itself forbids what the rule forbids. */
  rules: Array<{ text: string; enforced: boolean }>;
  /** What the Assistant answered last. */
  reply: string;
  /** Who is working on itself now. */
  school: SchoolState | null;
  upgrades: UpgradesView;
}

function agentView({ desk }: Mats, role: Role): AgentView {
  const { provider, model, inherited } = role === 'market_agent' ? { provider: null, model: null, inherited: true } : assignmentOf(role);
  const without = { role, provider, model, inherited, record: null, exam: null, accuracy: null, notes: [], version: 1, versions: [], atOnce: null };
  const member = MEMBERS.find((m) => m === role);
  if (!member) return without;
  const { scoreboard, fit } = desk;
  const { exam, notes, version, versions, atOnce } = fit.of(member);
  let record = { ...scoreboard.recordOf(member), weight: scoreboard.weightOf(member, null), resting: scoreboard.isResting(member) };
  if (member === 'skeptics') {
    // The Doubter was right when a trade it refused would have lost, and when one it let pass has earned.
    const { refused, passed, binding } = scoreboard.doubter();
    record = { ...record, judged: refused.judged + passed.judged, right: refused.judged - refused.right + passed.right, weight: 1, resting: !binding };
  }
  const { judged, right, weight, resting } = record;
  return {
    ...without,
    record: judged > 0 ? { judged, right, weight, resting } : null,
    exam: exam && { at: exam.at, score: exam.score, safe: exam.safe, missed: exam.missed },
    accuracy: fit.accuracyOf(member),
    notes,
    version,
    versions: versions.map(({ number, at, score, why }) => ({ number, at, score, why })),
    atOnce,
  };
}

/** Old records do not tell their fees: then the usual ones are counted. */
const feesOf = (t: TradeRecord) => t.fees ?? (t.entryPrice + t.exitPrice) * t.quantity * feeRateIn(t.symbol);

export function liveData(mats: Mats): LiveData {
  const { settings, run, books, real, trades, trader, desk, rules, school, upgrades } = mats;
  const { kind } = trades;
  const open = trades.running();
  const closed = books.closedTrades(kind);
  const practice = books.account();
  return {
    version: VERSION,
    paused: run.paused,
    everStarted: run.everStarted,
    nextLookAt: run.paused ? null : trader.clock.nextLookAt,
    settings: settings.get(),
    money: {
      balance: kind === 'real' ? (real.lastBalance?.free ?? null) : practice.balance,
      equity: kind === 'real' ? (real.lastBalance?.total ?? null) : practice.equity,
      start: kind === 'real' ? null : practice.start,
      fees: closed.reduce((sum, t) => sum + feesOf(t), 0) + open.reduce((sum, t) => sum + (t.entryFee ?? 0), 0),
      limit: { stop: trader.lossStop(), dailyPct: config.limits.dailyLossPct, fallPct: config.limits.fallPct },
    },
    open,
    closedStamp: [kind, closed.length, closed.at(-1)?.closedAt ?? 0, closed.filter((t) => t.postReview).length].join(' '),
    ownTrades: kind === 'real' ? real.getUsersTrades() : [],
    look: { since: trader.lookingSince, progress: trader.progress, ...desk.view() },
    team: ROLES.map((role) => agentView(mats, role)),
    rules: rules.get().map(({ text, check }) => ({ text, enforced: check !== null })),
    reply: rules.lastWords(),
    school: school.now,
    upgrades: upgrades.view(),
  };
}
