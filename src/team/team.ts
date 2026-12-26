// ─── One look of the team ───
//
//   1. The analysts study, each with figures nobody else has, and only the
//      markets in which its own figures say something (quiet.ts). When trades
//      are open, Risk check examines whether their reasons still hold. All at once.
//   2. The Leader reads every opinion in full, with the record of its author,
//      and decides wherever more than one answer is possible.
//   3. Arithmetic takes out what may not be done (rules.ts).
//   4. The Doubter examines what is left, with all the figures, and can stop it.
//
// At most seven questions for all markets together, and none when nothing
// speaks for a trade. Who does what stands in TEAM.md.

import { failureOf, type AiFailure } from '../llm/provider-health.ts';
import type { LLMProviderType } from '../llm/provider.ts';
import { readChecks, readOpinions, readWishes, type Wish } from './answers.ts';
import { mistakesBrief, trackWords } from './briefs.ts';
import { realFigures } from './figures.ts';
import type { Fit } from './fit.ts';
import { handbook } from './handbook.ts';
import { instructionsFor } from './instructions.ts';
import { QUIET_WORDS, quiet, type Quiet } from './quiet.ts';
import { analystQuestion, doubterQuestion, leaderQuestion, riskQuestion, type Day, type LeaderCase, type Plan } from './questions.ts';
import { forbidden, teamView, undecided, type Barrier, type Rule, type Voice } from './rules.ts';
import { blockOf, type Call, type Scoreboard } from './scoreboard.ts';
import type { PastTrade, Sheet } from './sheet.ts';
import { ANALYSTS, type Analyst, type Heard, type Member, type Opinion, type Side, type View } from './types.ts';

export interface Question {
  member: Member;
  /** Another AI than the present one: it sits its exam before it comes into service. */
  as?: { provider: LLMProviderType; model: string };
  system: string;
  user: string;
  temperature: number;
  /** How much longer than usual this model may think. */
  patience: number;
}

export interface Answer {
  text: string;
  model: string;
  latencyMs: number;
}

export interface LookInput extends Omit<Day, 'now'> {
  sheets: readonly Sheet[];
  equity: number;
  past: readonly PastTrade[];
  /** What the owner has told MATS to do or not to do. */
  rules: string;
  /** The language the owner reads. */
  language: string;
  /** False once the owner has pressed Pause: then nobody else is asked, and the look decides nothing. */
  stillWanted: () => boolean;
}

export interface Decision {
  symbol: string;
  action: Side | 'hold' | 'close';
  strength: number;
  why: string;
  wrongIf: string;
  /** From -1, everybody expects a fall, to +1, everybody expects a rise. */
  team: number;
  /** The leader wanted to act, but may not. `silence`: the Doubter was asked and has not answered. */
  stopped: { by: Rule | 'doubter' | 'silence'; why: string; figures?: Barrier['figures'] } | null;
  /** Nobody had to be asked: no member has a good enough reason to trade here, or the reason of the open trade stands. */
  clear?: 'no_reason' | 'stands';
}

export interface Line {
  symbol: string;
  word: string;
  strength: number;
  why: string;
  /** Given by the program without a question. */
  quiet?: Quiet;
}

/** What a member said in this look, for the page. */
export interface Said extends Heard {
  member: Member;
  at: number;
  /** One for every market. */
  lines: Line[];
}

export interface LookResult {
  decisions: Decision[];
  said: Said[];
  questions: number;
  durationMs: number;
}

export type Progress = (member: Member, state: 'thinking' | Said) => void;

interface Study {
  /** Those who were asked: all but the ones at rest. */
  awake: readonly Analyst[];
  opinions: Map<Analyst, Opinion[]>;
  money: Wish[] | null;
}

/** One question to one member, or several when its model cannot keep so many markets apart. `known`: what the program could say by itself. */
type Hear = <T extends { symbol: string; why: string; wrongIf?: string }>(
  member: Member,
  sheets: readonly Sheet[],
  ask: (sheets: readonly Sheet[]) => string,
  read: (text: string, symbols: readonly string[]) => T[] | null,
  line: (entry: T) => { word: string; strength: number },
  known?: readonly Line[],
) => Promise<T[] | null>;

const symbolsOf = (sheets: readonly Sheet[]) => sheets.map((s) => s.symbol);
const opposite: Record<Side, View> = { buy: 'down', sell: 'up' };
const along: Record<Side, View> = { buy: 'up', sell: 'down' };

export class Team {
  private readonly ask: (question: Question) => Promise<Answer>;
  private readonly scoreboard: Scoreboard;
  private readonly fit: Fit;
  private readonly lastAsked = new Map<Analyst, number>();

  constructor(ask: (question: Question) => Promise<Answer>, scoreboard: Scoreboard, fit: Fit) {
    this.ask = ask;
    this.scoreboard = scoreboard;
    this.fit = fit;
  }

  async look(input: LookInput, progress: Progress = () => undefined): Promise<LookResult> {
    const started = Date.now();
    const said: Said[] = [];
    let questions = 0;

    /** Null when no usable answer came; the reason is then in `said`. */
    const hear: Hear = async (member, sheets, question, read, line, known = []) => {
      type Part = { entries: NonNullable<ReturnType<typeof read>>; model: string; latencyMs: number } | { failure: AiFailure; detail: string };
      if (sheets.length === 0) {
        const entry: Said = { member, at: Date.now(), model: null, latencyMs: 0, lines: [...known] };
        said.push(entry);
        progress(member, entry);
        return [];
      }
      progress(member, 'thinking');
      const { notes, atOnce, temperature, patience } = this.fit.of(member);
      const system = instructionsFor(member, input.language, notes);
      const parts = Array.from({ length: Math.ceil(sheets.length / atOnce) }, (_, i) => sheets.slice(i * atOnce, (i + 1) * atOnce));
      const asked = Date.now();
      const answers = await Promise.all(
        parts.map(async (part): Promise<Part> => {
          questions++;
          const user = question(part);
          try {
            const answer = await this.ask({ member, system, user, temperature, patience });
            const entries = read(answer.text, symbolsOf(part));
            const words = (entries ?? []).map((e) => `${e.why} ${e.wrongIf ?? ''}`).join('\n');
            this.fit.served(member, { by: answer.model, readable: entries !== null, asked: part.length, answered: entries?.length ?? 0, ...realFigures(words, user) });
            if (!entries) throw new Error(`the answer holds no readable JSON: ${answer.text.slice(0, 200)}`);
            return { entries, model: answer.model, latencyMs: answer.latencyMs };
          } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            const failure = failureOf(detail);
            if (failure === 'timeout') this.fit.served(member, { readable: false, timedOut: true, asked: part.length, answered: 0, named: 0, real: 0 });
            return { failure, detail };
          }
        }),
      );
      const good = answers.filter((a) => 'entries' in a);
      const bad = answers.find((a) => 'failure' in a);
      const entries = good.flatMap((a) => a.entries);
      const entry: Said = {
        member,
        at: Date.now(),
        model: good[0]?.model ?? null,
        latencyMs: Math.max(0, ...good.map((a) => a.latencyMs)) || Date.now() - asked,
        lines: [...entries.map((e) => ({ symbol: e.symbol, why: e.why, ...line(e) })), ...known],
        ...(good.length === 0 && bad && { failure: bad.failure, detail: bad.detail }),
      };
      said.push(entry);
      progress(member, entry);
      return good.length > 0 ? entries : null;
    };

    const day: Day = { now: started, breadth: input.breadth, mood: input.mood, worldNews: input.worldNews, priceAt: input.priceAt };
    const study = await this.study(input, day, hear);
    const decisions = input.stillWanted() ? await this.decide(input, study, hear, started) : [];
    return { decisions, said, questions, durationMs: Date.now() - started };
  }

  /** What an analyst is told about itself: how often it was right, and where it went wrong. */
  private recordFor(analyst: Analyst, now: number): string {
    const mistakes = this.scoreboard.mistakes(analyst);
    return [
      `Your record: ${trackWords(this.scoreboard.recordOf(analyst, now))}.`,
      mistakes.length > 0 && `Your last mistakes (one alone means nothing, a pattern does):\n${mistakesBrief(mistakes, now)}`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  /** The analysts and, when trades are open, the one who watches the money. */
  private async study({ sheets, equity, past }: LookInput, day: Day, hear: Hear): Promise<Study> {
    const { now } = day;
    const opinions = new Map<Analyst, Opinion[]>();
    const awake = ANALYSTS.filter((a) => !this.scoreboard.isResting(a, now) || blockOf(this.lastAsked.get(a) ?? 0) !== blockOf(now));
    const asked = awake.map(async (analyst) => {
      const silent = new Map(sheets.flatMap((s): Array<[string, Quiet]> => {
        const reason = quiet(analyst, s, day);
        return reason ? [[s.symbol, reason]] : [];
      }));
      const its = sheets.filter((s) => !silent.has(s.symbol));
      const record = this.recordFor(analyst, now);
      if (its.length > 0) this.lastAsked.set(analyst, now);
      const answer = await hear(
        analyst,
        its,
        (part) => analystQuestion(analyst, part, day, record),
        readOpinions,
        (o) => ({ word: o.view, strength: o.strength }),
        [...silent].map(([symbol, reason]) => ({ symbol, word: 'none', strength: 0, why: '', quiet: reason })),
      );
      const known = [...silent].map(([symbol, reason]): Opinion => ({ symbol, view: 'none', strength: 0, why: QUIET_WORDS[reason], wrongIf: '', quiet: reason }));
      opinions.set(analyst, [...(answer ?? []), ...known]);
    });
    const open = sheets.filter((s) => s.open);
    const watched =
      open.length > 0
        ? hear(
            'independent_risk_auditor',
            open,
            (part) => riskQuestion(part, equity, past, now),
            (text, symbols) => readWishes(text, symbols, new Set(symbols)),
            (w) => ({ word: w.action, strength: w.strength }),
          )
        : null;
    await Promise.all(asked);
    const money = (await watched) ?? null;
    this.scoreboard.note(
      [
        ...[...opinions].flatMap(([member, views]) => views.map((o) => this.call(sheets, member, o.symbol, o.view, o.strength, o.why, now))),
        ...(money ?? []).map((w) => {
          const { side } = open.find((s) => s.symbol === w.symbol)!.open!;
          return this.call(sheets, 'independent_risk_auditor', w.symbol, w.action === 'close' ? opposite[side] : along[side], w.strength, w.why, now);
        }),
      ],
      now,
    );
    return { awake, opinions, money };
  }

  private async decide(input: LookInput, { awake, opinions, money }: Study, hear: Hear, now: number): Promise<Decision[]> {
    const { sheets } = input;
    const voicesOf = (sheet: Sheet): Voice[] =>
      ANALYSTS.map((member) => {
        const opinion = opinions.get(member)?.find((o) => o.symbol === sheet.symbol);
        return { member, weight: this.scoreboard.weightOf(member, sheet.condition, now), opinion, unheard: awake.includes(member) && !opinion };
      });
    const cases = new Map(sheets.map((sheet): [string, LeaderCase] => [sheet.symbol, { sheet, voices: voicesOf(sheet), watch: money?.find((w) => w.symbol === sheet.symbol) }]));
    const records = [...ANALYSTS, ...(money ? (['independent_risk_auditor'] as const) : [])]
      .map((a) => `- ${handbook().cards[a].name}: ${trackWords(this.scoreboard.recordOf(a, now))}`)
      .join('\n');
    const toDecide = sheets.filter((s) => {
      const { voices, watch } = cases.get(s.symbol)!;
      return undecided(s, voices, watch);
    });
    const clear = sheets.flatMap((s): Decision[] => {
      const { voices, watch } = cases.get(s.symbol)!;
      // An answer that is missing is no "no": such a market comes up again at the next look.
      if (toDecide.includes(s) || (!s.open && voices.some((v) => v.unheard))) return [];
      return [{ symbol: s.symbol, action: 'hold', strength: 0, why: watch?.why ?? '', wrongIf: '', team: teamView(voices), stopped: null, clear: s.open ? 'stands' : 'no_reason' }];
    });
    if (toDecide.length === 0) return clear;
    const wishes = await hear(
      'meta_agent',
      toDecide,
      (part) => leaderQuestion(part.map((s) => cases.get(s.symbol)!), { rules: input.rules, records, past: input.past, now }),
      (text, symbols) => readWishes(text, symbols, new Set(symbolsOf(sheets.filter((s) => s.open)))),
      (w) => ({ word: w.action, strength: w.strength }),
    );
    if (!wishes) return clear;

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
      const { sheet, voices } = cases.get(w.symbol)!;
      const action = w.action === 'wait' || w.action === 'keep' ? 'hold' : w.action;
      const barred = action === 'buy' || action === 'sell' ? (learning ?? forbidden(sheet, action, voices)) : null;
      return {
        symbol: w.symbol,
        action,
        strength: w.strength,
        why: w.why,
        wrongIf: w.wrongIf,
        team: teamView(voices),
        stopped: barred && { by: barred.rule, why: barred.why, ...(barred.figures && { figures: barred.figures }) },
      };
    });
    this.scoreboard.note(
      decisions.flatMap((d) => {
        const open = cases.get(d.symbol)!.sheet.open;
        if (d.action === 'hold' || (d.action === 'close' && !open)) return [];
        const view = d.action === 'close' ? opposite[open!.side] : along[d.action];
        return [this.call(sheets, 'meta_agent', d.symbol, view, d.strength, d.why, now)];
      }),
      now,
    );
    if (!input.stillWanted()) return [];
    await this.question(input, decisions, hear, now);
    return [...decisions, ...clear];
  }

  /** The Doubter sees all the figures of the markets in which something is to happen. */
  private async question(input: LookInput, decisions: Decision[], hear: Hear, now: number): Promise<void> {
    const planned = decisions.filter((d) => d.action !== 'hold' && !d.stopped);
    if (planned.length === 0) return;
    const plans = new Map(planned.map((d): [string, Plan] => [d.symbol, { ...d, action: d.action as Plan['action'], sheet: input.sheets.find((s) => s.symbol === d.symbol)! }]));
    const { refused, passed, binding } = this.scoreboard.doubter(now);
    const record = `Your record: trades you refused would have been ${trackWords(refused)}; trades you let pass were ${trackWords(passed)}.`;
    const checks = await hear(
      'skeptics',
      [...plans.values()].map((p) => p.sheet),
      (part) => doubterQuestion(part.map((s) => plans.get(s.symbol)!), { rules: input.rules, record, past: input.past, now, priceAt: input.priceAt }),
      readChecks,
      (c) => ({ word: c.refuse ? 'refuse' : 'pass', strength: 1 }),
    );
    for (const plan of planned) {
      const check = checks?.find((c) => c.symbol === plan.symbol);
      // Without an answer a trade may still be closed, but none may be opened.
      if (!check && plan.action !== 'close') plan.stopped = { by: 'silence', why: 'the Doubter gave no answer, and nothing is opened unexamined' };
      else if (check?.refuse && binding) plan.stopped = { by: 'doubter', why: check.why };
    }
    this.scoreboard.note(
      planned.flatMap((d) => {
        const check = checks?.find((c) => c.symbol === d.symbol);
        if (!check || d.action === 'close' || d.action === 'hold') return [];
        return [{ ...this.call(input.sheets, 'skeptics', d.symbol, along[d.action], 1, check.why, now), refused: check.refuse }];
      }),
      now,
    );
  }

  private call(sheets: readonly Sheet[], member: Member, symbol: string, view: View, strength: number, why: string, at: number): Call {
    const { condition, price, expected, cost } = sheets.find((s) => s.symbol === symbol)!;
    return { at, symbol, member, view, strength, why, condition, price, expected: expected ?? 0, cost };
  }
}
