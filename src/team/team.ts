// ─── One look of the team ───
//
//   1. The analysts study, each with data nobody else has. When trades are open,
//      the risk member examines whether their reasons still hold. All at once.
//   2. The leader reads every opinion in full, with the record of its author,
//      and decides.
//   3. Arithmetic takes out what cannot pay (rules.ts).
//   4. The sceptic examines what is left, with all the data, and can stop it.
//
// Four to seven questions for all markets together. A step that has nothing to
// do is not asked.

import { failureOf } from '../llm/provider-health.ts';
import { readChecks, readOpinions, readWishes, type Wish } from './answers.ts';
import { chartBrief, flowBrief, headline, lessons, newsBrief, oddsBrief, riskBrief, trackWords } from './briefs.ts';
import { instructionsFor } from './instructions.ts';
import { forbidden, teamView, tooEarlyToClose, type Barrier, type Rule, type Voice } from './rules.ts';
import { blockOf, type Call, type Scoreboard } from './scoreboard.ts';
import type { PastTrade, Sheet } from './sheet.ts';
import { ANALYSTS, type Analyst, type Heard, type Member, type Opinion } from './types.ts';

export interface Question {
  member: Member;
  system: string;
  user: string;
}

export interface Answer {
  text: string;
  model: string;
  latencyMs: number;
}

export interface LookInput {
  sheets: readonly Sheet[];
  /** How the different kinds of markets stand today. */
  breadth: string;
  /** Fear and greed among the holders of coins; empty when not known. */
  mood: string;
  worldNews: string;
  equity: number;
  past: readonly PastTrade[];
  /** What the owner has told MATS to do or not to do. */
  rules: string;
  /** The language the owner reads. */
  language: string;
  priceAt: (symbol: string, at: number) => number | null;
}

export interface Decision {
  symbol: string;
  action: 'buy' | 'sell' | 'hold' | 'close';
  strength: number;
  why: string;
  wrongIf: string;
  /** From -1, everybody expects a fall, to +1, everybody expects a rise. */
  team: number;
  /** The leader wanted to act, but may not. */
  stopped: { by: Rule | 'sceptic'; why: string; figures?: Barrier['figures'] } | null;
}

/** What a member said in this look, for the page. */
export interface Said extends Heard {
  member: Member;
  at: number;
  /** One line for every market. */
  lines: Array<{ symbol: string; word: string; strength: number; why: string }>;
}

export interface LookResult {
  decisions: Decision[];
  said: Said[];
  questions: number;
  durationMs: number;
}

export type Progress = (member: Member, state: 'thinking' | Said) => void;

const join = (parts: ReadonlyArray<string | false | null | undefined>) => parts.filter(Boolean).join('\n\n');

export class Team {
  private readonly ask: (question: Question) => Promise<Answer>;
  private readonly scoreboard: Scoreboard;
  private readonly lastAsked = new Map<Analyst, number>();

  constructor(ask: (question: Question) => Promise<Answer>, scoreboard: Scoreboard) {
    this.ask = ask;
    this.scoreboard = scoreboard;
  }

  async look(input: LookInput, progress: Progress = () => undefined): Promise<LookResult> {
    const started = Date.now();
    const said: Said[] = [];
    let questions = 0;

    /** Null when no usable answer came; the reason is then in `said`. */
    const hear = async <T extends { symbol: string; why: string }>(
      member: Member,
      user: string,
      read: (text: string) => T[] | null,
      line: (entry: T) => { word: string; strength: number },
    ): Promise<T[] | null> => {
      progress(member, 'thinking');
      questions++;
      const asked = Date.now();
      const report = (words: Omit<Said, 'member' | 'at'>) => {
        const entry = { member, at: Date.now(), ...words };
        said.push(entry);
        progress(member, entry);
      };
      try {
        const answer = await this.ask({ member, system: instructionsFor(member, input.language), user });
        const entries = read(answer.text);
        if (!entries) throw new Error(`the answer holds no readable JSON: ${answer.text.slice(0, 200)}`);
        report({ model: answer.model, latencyMs: answer.latencyMs, lines: entries.map((e) => ({ symbol: e.symbol, why: e.why, ...line(e) })) });
        return entries;
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        report({ model: null, latencyMs: Date.now() - asked, lines: [], failure: failureOf(detail), detail });
        return null;
      }
    };

    const opinions = await this.study(input, hear, started);
    const decisions = await this.decide(input, opinions, hear, started);
    return { decisions, said, questions, durationMs: Date.now() - started };
  }

  /** The analysts and, when trades are open, the one who watches the money. */
  private async study(input: LookInput, hear: Hear, now: number): Promise<{ analysts: Map<Analyst, Opinion[]>; money: Wish[] | null }> {
    const { sheets } = input;
    const symbols = sheets.map((s) => s.symbol);
    const perMarket = (brief: (sheet: Sheet) => string) => sheets.map((s) => `### ${headline(s, now)}\n${brief(s)}`).join('\n\n');
    const questions: Record<Analyst, () => string> = {
      fractal_momentum_sentinel: () => perMarket((s) => chartBrief(s, now)),
      onchain_whisperer: () => join([`Higher or lower than a day ago:\n${input.breadth}`, perMarket(flowBrief)]),
      rbc_sentiment_analyst: () => join([input.mood && `Fear and greed among the holders of coins: ${input.mood}`, perMarket((s) => oddsBrief(s, now))]),
      news_reporter: () =>
        join([input.worldNews && `The world:\n${input.worldNews}`, perMarket((s) => newsBrief(s, now, (at) => input.priceAt(s.symbol, at)))]),
    };
    const analysts = new Map<Analyst, Opinion[]>();
    const awake = ANALYSTS.filter((a) => !this.scoreboard.isResting(a, now) || blockOf(this.lastAsked.get(a) ?? 0) !== blockOf(now));
    const asked = awake.map(async (analyst) => {
      this.lastAsked.set(analyst, now);
      const record = `Your record: ${trackWords(this.scoreboard.recordOf(analyst, now))}.`;
      const answer = await hear(analyst, join([questions[analyst](), record]), (text) => readOpinions(text, symbols), (o) => ({ word: o.view, strength: o.strength }));
      if (answer) analysts.set(analyst, answer);
    });
    const open = sheets.filter((s) => s.open);
    const names = open.map((s) => s.symbol);
    const money =
      open.length > 0
        ? hear(
            'independent_risk_auditor',
            join([
              riskBrief(sheets, input.equity),
              open.map((s) => `### ${headline(s, now)}\n${chartBrief(s, now)}\n${flowBrief(s)}`).join('\n\n'),
              input.past.length > 0 && `The last trades:\n${lessons(input.past, now)}`,
            ]),
            (text) => readWishes(text, names, new Set(names)),
            (w) => ({ word: w.action, strength: w.strength }),
          )
        : null;
    await Promise.all(asked);
    this.scoreboard.note(
      [...analysts].flatMap(([member, views]) => views.map((o) => this.call(sheets, member, o.symbol, o.view, now))),
      now,
    );
    return { analysts, money: await money };
  }

  private async decide(
    input: LookInput,
    { analysts, money }: { analysts: Map<Analyst, Opinion[]>; money: Wish[] | null },
    hear: Hear,
    now: number,
  ): Promise<Decision[]> {
    const { sheets } = input;
    const symbols = sheets.map((s) => s.symbol);
    const voicesOf = (sheet: Sheet): Voice[] =>
      ANALYSTS.map((member) => ({
        member,
        weight: this.scoreboard.weightOf(member, sheet.condition, now),
        opinion: analysts.get(member)?.find((o) => o.symbol === sheet.symbol),
      }));
    const views = new Map(sheets.map((s) => [s.symbol, teamView(voicesOf(s))]));
    // Nothing to decide: nobody has answered, and no trade is running.
    if (analysts.size === 0 && !sheets.some((s) => s.open)) return [];

    const heard = (sheet: Sheet) => {
      const lines = voicesOf(sheet)
        .filter((v) => v.opinion)
        .map(({ member, weight, opinion: o }) => `- ${TITLES[member]} (weight ${weight.toFixed(2)}): ${o!.view} ${o!.view === 'none' ? '' : o!.strength.toFixed(2)} ${o!.why}${o!.wrongIf ? ` Wrong if: ${o!.wrongIf}` : ''}`);
      const watch = money?.find((w) => w.symbol === sheet.symbol);
      if (watch) lines.push(`- ${TITLES.independent_risk_auditor}: ${watch.action} ${watch.strength.toFixed(2)} ${watch.why}`);
      const reason = sheet.open?.thesis && `reason of the open trade: ${sheet.open.thesis}`;
      const barred = sheet.open ? [] : (['buy', 'sell'] as const).map((side) => sheet.barriers[side] && `${side} is not possible now: ${sheet.barriers[side].why}`);
      return [`### ${headline(sheet, now)}`, reason, ...barred, ...lines, `the team: ${views.get(sheet.symbol)!.toFixed(2)}`].filter(Boolean).join('\n');
    };
    const records = ANALYSTS.map((a) => `- ${TITLES[a]}: ${trackWords(this.scoreboard.recordOf(a, now))}`);
    const rules = input.rules && `The owner's own rules:\n${input.rules}`;
    const past = input.past.length > 0 && `The last trades:\n${lessons(input.past, now)}`;
    const wishes = await hear(
      'meta_agent',
      join([rules, sheets.map(heard).join('\n\n'), `Records of the members:\n${records.join('\n')}`, past]),
      (text) => readWishes(text, symbols, new Set(sheets.filter((s) => s.open).map((s) => s.symbol))),
      (w) => ({ word: w.action, strength: w.strength }),
    );
    if (!wishes) return [];

    // A leader who has clearly been wrong for a long time goes on deciding and being measured, but not with money.
    const own = this.scoreboard.recordOf('meta_agent', now);
    const learning = this.scoreboard.isResting('meta_agent', now)
      ? {
          rule: 'record' as const,
          why: `the leader was right in only ${own.right} of the last ${own.judged} decisions; nothing is opened until that is better`,
          figures: { right: own.right, judged: own.judged },
        }
      : null;
    const decisions = wishes.map((w): Decision => {
      const sheet = sheets.find((s) => s.symbol === w.symbol)!;
      const action = w.action === 'wait' || w.action === 'keep' ? 'hold' : w.action;
      const barred =
        action === 'buy' || action === 'sell' ? (learning ?? forbidden(sheet, action, voicesOf(sheet))) : action === 'close' ? tooEarlyToClose(sheet, now) : null;
      return {
        symbol: w.symbol,
        action,
        strength: w.strength,
        why: w.why,
        wrongIf: w.wrongIf,
        team: views.get(w.symbol)!,
        stopped: barred && { by: barred.rule, why: barred.why, ...(barred.figures && { figures: barred.figures }) },
      };
    });
    this.scoreboard.note(
      decisions.flatMap((d) => (d.action === 'buy' || d.action === 'sell' ? [this.call(sheets, 'meta_agent', d.symbol, d.action === 'buy' ? 'up' : 'down', now)] : [])),
      now,
    );
    await this.question(input, decisions, hear, now);
    return decisions;
  }

  /** The sceptic sees all the data of the markets in which something is to happen. */
  private async question(input: LookInput, decisions: Decision[], hear: Hear, now: number): Promise<void> {
    const plans = decisions.filter((d) => d.action !== 'hold' && !d.stopped);
    if (plans.length === 0) return;
    const text = plans.map((d) => {
      const s = input.sheets.find((x) => x.symbol === d.symbol)!;
      return [
        `### ${headline(s, now)}`,
        `THE PLAN: ${d.action === 'close' ? 'close the open trade' : `${d.action} now`} (strength ${d.strength.toFixed(2)}, the team ${d.team.toFixed(2)}). Reason: ${d.why} Wrong if: ${d.wrongIf || 'not said'}`,
        s.open?.thesis && `reason of the open trade: ${s.open.thesis}`,
        chartBrief(s, now),
        flowBrief(s),
        oddsBrief(s, now),
        `headlines:\n${newsBrief(s, now, (at) => input.priceAt(s.symbol, at))}`,
      ]
        .filter(Boolean)
        .join('\n');
    });
    const { refused, passed, binding } = this.scoreboard.sceptic(now);
    const checks = await hear(
      'skeptics',
      join([
        input.rules && `The owner's own rules:\n${input.rules}`,
        text.join('\n\n'),
        input.past.length > 0 && `The last trades:\n${lessons(input.past, now)}`,
        `Your record: trades you refused would have been ${trackWords(refused)}; trades you let pass were ${trackWords(passed)}.`,
      ]),
      (answer) => readChecks(answer, plans.map((d) => d.symbol)),
      (c) => ({ word: c.refuse ? 'refuse' : 'pass', strength: 1 }),
    );
    for (const plan of plans) {
      const check = checks?.find((c) => c.symbol === plan.symbol);
      if (plan.action === 'close') {
        // Without an answer a trade may still be closed, but none may be opened.
        if (check?.refuse && binding) plan.stopped = { by: 'sceptic', why: check.why };
      } else if (!check) plan.stopped = { by: 'sceptic', why: 'the sceptic gave no answer, and nothing is opened unexamined' };
      else if (check.refuse && binding) plan.stopped = { by: 'sceptic', why: check.why };
    }
    this.scoreboard.note(
      plans.flatMap((d) => {
        const check = checks?.find((c) => c.symbol === d.symbol);
        if (!check || d.action === 'close') return [];
        return [{ ...this.call(input.sheets, 'skeptics', d.symbol, d.action === 'buy' ? 'up' : 'down', now), refused: check.refuse }];
      }),
      now,
    );
  }

  private call(sheets: readonly Sheet[], member: Call['member'], symbol: string, view: Call['view'], at: number): Call {
    const { condition, price, expected, cost } = sheets.find((s) => s.symbol === symbol)!;
    return { at, symbol, member, view, condition, price, expected: expected ?? 0, cost };
  }
}

type Hear = <T extends { symbol: string; why: string }>(
  member: Member,
  user: string,
  read: (text: string) => T[] | null,
  line: (entry: T) => { word: string; strength: number },
) => Promise<T[] | null>;

const TITLES: Record<Member, string> = {
  fractal_momentum_sentinel: 'Chart',
  onchain_whisperer: 'Money flow',
  rbc_sentiment_analyst: 'Odds and mood',
  news_reporter: 'News',
  independent_risk_auditor: 'Risk',
  meta_agent: 'Leader',
  skeptics: 'Sceptic',
};
