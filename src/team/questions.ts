// ─── The questions ───
// Put together here and nowhere else, so that an exam (exam.ts) asks exactly
// what is asked in earnest.
// MATS may change this file itself, so it only calculates (upgrade/inspect.ts).

import { chartBrief, flowBrief, headline, lessons, newsBrief, oddsBrief, riskBrief } from './briefs.ts';
import { handbook, type Role } from './handbook.ts';
import { pick } from './pick.ts';
import { teamView, type Voice } from './rules.ts';
import type { PastTrade, Sheet } from './sheet.ts';
import type { Analyst, Side } from './types.ts';

type PriceAt = (symbol: string, at: number) => number | null;

const join = (parts: ReadonlyArray<string | false | null | undefined>) => parts.filter(Boolean).join('\n\n');
const nameOf = (role: Role) => pick(handbook().cards, role).name;

/** What everybody knows about the day. */
export interface Day {
  now: number;
  /** How the different kinds of markets stand today. */
  breadth: string;
  /** Fear and greed among the holders of coins; empty when not known. */
  mood: string;
  worldNews: string;
  priceAt: PriceAt;
}

export function analystQuestion(analyst: Analyst, sheets: readonly Sheet[], day: Day, record: string): string {
  const { now } = day;
  const perMarket = (brief: (sheet: Sheet) => string) => sheets.map((s) => `### ${headline(s, now)}\n${brief(s)}`).join('\n\n');
  const own: Record<Analyst, () => string> = {
    fractal_momentum_sentinel: () => perMarket((s) => chartBrief(s, now)),
    onchain_whisperer: () => join([day.breadth && `Higher or lower than a day ago:\n${day.breadth}`, perMarket(flowBrief)]),
    rbc_sentiment_analyst: () => join([day.mood && `Fear and greed among the holders of coins: ${day.mood}`, perMarket((s) => oddsBrief(s, now))]),
    news_reporter: () => join([day.worldNews && `The world:\n${day.worldNews}`, perMarket((s) => newsBrief(s, now, (at) => day.priceAt(s.symbol, at)))]),
  };
  return join([pick(own, analyst)(), record]);
}

/** `sheets`: those with an open trade. */
export function riskQuestion(sheets: readonly Sheet[], equity: number, past: readonly PastTrade[], now: number): string {
  return join([
    riskBrief(sheets, equity),
    sheets.map((s) => `### ${headline(s, now)}\n${chartBrief(s, now)}\n${flowBrief(s)}`).join('\n\n'),
    past.length > 0 && `The last trades:\n${lessons(past, now)}`,
  ]);
}

/** What the member who watches the money said about an open trade. */
interface Watch {
  action: string;
  strength: number;
  why: string;
}

export interface LeaderCase {
  sheet: Sheet;
  voices: readonly Voice[];
  watch: Watch | undefined;
}

export function leaderQuestion(cases: readonly LeaderCase[], more: { rules: string; records: string; past: readonly PastTrade[]; now: number }): string {
  const { now, past } = more;
  const about = ({ sheet, voices, watch }: LeaderCase) => {
    const barred = (['buy', 'sell'] as const).map((side) => {
      const barrier = pick(sheet.barriers, side);
      return !sheet.open && barrier && `${side} is not possible now: ${barrier.why}`;
    });
    const said = voices.flatMap(({ member, weight, opinion: o }) =>
      o ? [`- ${nameOf(member)} (weight ${weight.toFixed(2)}): ${o.view} ${o.view === 'none' ? '' : `${o.strength.toFixed(2)} `}${o.why}${o.wrongIf ? ` Wrong if: ${o.wrongIf}` : ''}`] : [],
    );
    return [
      `### ${headline(sheet, now)}`,
      sheet.open?.thesis && `reason of the open trade: ${sheet.open.thesis}`,
      ...barred,
      ...said,
      watch && `- ${nameOf('independent_risk_auditor')}: ${watch.action} ${watch.strength.toFixed(2)} ${watch.why}`,
      `the team: ${teamView(voices).toFixed(2)}`,
    ]
      .filter(Boolean)
      .join('\n');
  };
  return join([
    more.rules && `The owner's own rules:\n${more.rules}`,
    cases.map(about).join('\n\n'),
    more.records && `Records of the members:\n${more.records}`,
    past.length > 0 && `The last trades:\n${lessons(past, now)}`,
  ]);
}

export interface Plan {
  sheet: Sheet;
  action: Side | 'close';
  strength: number;
  team: number;
  why: string;
  wrongIf: string;
}

/** The Doubter sees all the figures of the markets in which something is to happen. */
export function doubterQuestion(plans: readonly Plan[], more: { rules: string; record: string; past: readonly PastTrade[]; now: number; priceAt: PriceAt }): string {
  const { now, past } = more;
  const about = ({ sheet: s, action, strength, team, why, wrongIf }: Plan) =>
    [
      `### ${headline(s, now)}`,
      `THE PLAN: ${action === 'close' ? 'close the open trade' : `${action} now`} (strength ${strength.toFixed(2)}, the team ${team.toFixed(2)}). Reason: ${why} Wrong if: ${wrongIf || 'not said'}`,
      s.open?.thesis && `reason of the open trade: ${s.open.thesis}`,
      chartBrief(s, now),
      flowBrief(s),
      oddsBrief(s, now),
      `headlines:\n${newsBrief(s, now, (at) => more.priceAt(s.symbol, at))}`,
    ]
      .filter(Boolean)
      .join('\n');
  return join([
    more.rules && `The owner's own rules:\n${more.rules}`,
    plans.map(about).join('\n\n'),
    past.length > 0 && `The last trades:\n${lessons(past, now)}`,
    more.record,
  ]);
}
