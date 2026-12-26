// ─── Who has been right lately? ───
// Every view is held against the price four hours later, whether MATS traded or
// not. That costs nothing, and after some days it shows who reads which kind of
// market well. A good record gets a louder voice, a bad one is put to rest and
// tried again from time to time. A record belongs to an agent together with the
// AI model behind it: with another model it begins anew.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { splitBetween } from '../data/splits.ts';
import { HOUR } from './conditions.ts';
import type { Condition, Member, View } from './types.ts';

export const JUDGED_AFTER = 4 * HOUR;
const KEPT_MS = 60 * 24 * HOUR;
/** After this time a result counts half: markets change. */
const HALF_LIFE = 14 * 24 * HOUR;
/** Every record starts with so many results that average zero and scatter by one probable move: a few lucky ones prove nothing. */
const DOUBT = 20;
const LARGEST = 3;

/** The reasons are kept this long, so that a mistake can be shown to the one who made it. */
const REASONS_KEPT_MS = 3 * 24 * HOUR;
const UNJUDGED_KEPT_MS = 7 * 24 * HOUR;
/** From this strength on a member calls itself sure. */
const SURE = 0.6;

export interface Call {
  at: number;
  symbol: string;
  member: Member;
  /** The AI that gave it. */
  model?: string;
  view: View;
  strength?: number;
  why?: string;
  /** For the Doubter: was the trade refused? */
  refused?: boolean;
  condition: Condition | null;
  price: number;
  /** The probable size of the move in four hours, as a fraction. */
  expected: number;
  /** What a trade costs to open and close, as a fraction. */
  cost: number;
  /** The move in the direction of the view, in probable moves. Missing until it is known. */
  result?: number;
}

export interface Track {
  judged: number;
  right: number;
  /** Average result in probable moves, pulled towards zero while there are few. */
  skill: number;
  /** How far the skill lies from zero, in standard errors. */
  sure: number;
}

export const blockOf = (at: number) => Math.floor(at / JUDGED_AFTER);
/** A trade the Doubter let pass or stopped would also have cost its fees; a view costs nothing. */
const valueOf = (c: Call) => c.result! - (c.member === 'skeptics' ? c.cost / c.expected : 0);

export class Scoreboard {
  private readonly file: string;
  /** The model that answers for a member now. */
  private readonly modelOf: (member: Member) => string;
  private calls: Call[] = [];

  constructor(file: string, modelOf: (member: Member) => string = () => '') {
    this.file = file;
    this.modelOf = modelOf;
    if (!existsSync(file)) return;
    try {
      const saved: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (Array.isArray(saved)) this.calls = saved as Call[];
    } catch {
      /* A damaged file starts a new record. */
    }
  }

  private save(now: number): void {
    // What could not be judged within a week never will be: its market is gone.
    this.calls = this.calls.filter((c) => now - c.at < (c.result === undefined ? UNJUDGED_KEPT_MS : KEPT_MS));
    for (const c of this.calls) if (now - c.at > REASONS_KEPT_MS) delete c.why;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.calls));
  }

  startOver(): void {
    this.calls = [];
    this.save(Date.now());
  }

  /** One call per member, market and four hours: repeating a view within that time proves nothing new. */
  note(calls: readonly Call[], now = Date.now()): void {
    for (const c of calls) {
      if (c.view === 'none' || !(c.price > 0) || !(c.expected > 0)) continue;
      const call = { ...c, model: c.model ?? this.modelOf(c.member) };
      const known = this.calls.some((o) => o.member === call.member && o.model === call.model && o.symbol === call.symbol && blockOf(o.at) === blockOf(call.at));
      if (!known) this.calls.push(call);
    }
    this.save(now);
  }

  /** The markets whose price at some past moment is needed. */
  due(now = Date.now()): string[] {
    return [...new Set(this.calls.filter((c) => c.result === undefined && now - c.at >= JUDGED_AFTER).map((c) => c.symbol))];
  }

  judge(priceAt: (symbol: string, at: number) => number | null, now = Date.now()): void {
    for (const call of this.calls) {
      if (call.result !== undefined || now - call.at < JUDGED_AFTER) continue;
      const price = priceAt(call.symbol, call.at + JUDGED_AFTER);
      if (price === null) continue;
      const then = priceAt(call.symbol, call.at);
      const asked = call.price * (then === null ? 1 : splitBetween(call.symbol, call.price, then));
      const move = (price / asked - 1) * (call.view === 'up' ? 1 : -1);
      call.result = Math.max(-LARGEST, Math.min(LARGEST, move / call.expected));
    }
    this.save(now);
  }

  private judgedCalls(member: Member): Call[] {
    const model = this.modelOf(member);
    return this.calls.filter((c) => c.member === member && c.model === model && c.result !== undefined);
  }

  private read(member: Member, only: (c: Call) => boolean, now: number): Track {
    let weight = 0;
    let sum = 0;
    let squares = 0;
    let judged = 0;
    let right = 0;
    for (const c of this.judgedCalls(member)) {
      if (!only(c)) continue;
      const w = 0.5 ** ((now - c.at) / HALF_LIFE);
      const value = valueOf(c);
      weight += w;
      sum += w * value;
      squares += w * value ** 2;
      judged++;
      if (value > 0) right++;
    }
    const all = weight + DOUBT;
    const skill = sum / all;
    const scatter = Math.sqrt((squares + DOUBT) / all - skill ** 2);
    return { judged, right, skill, sure: (skill * Math.sqrt(all)) / scatter };
  }

  recordOf(member: Member, now = Date.now()): Track {
    return this.read(member, () => true, now);
  }

  recordIn(member: Member, condition: Condition, now = Date.now()): Track {
    return this.read(member, (c) => c.condition === condition, now);
  }

  /** Only the calls it was sure of: is its word worth more then? */
  recordWhenSure(member: Member, now = Date.now()): Track {
    return this.read(member, (c) => (c.strength ?? 0) >= SURE, now);
  }

  /** Since a moment, for example since an agent works by new notes. */
  recordSince(member: Member, since: number, now = Date.now()): Track {
    return this.read(member, (c) => c.at >= since, now);
  }

  /** Its last calls that went clearly wrong, newest first, with the reasons it gave. */
  mistakes(member: Member, most = 2): Call[] {
    return this.judgedCalls(member)
      .filter((c) => c.why && valueOf(c) <= -0.5)
      .slice(-most)
      .reverse();
  }

  /** How loud a member's voice is in this condition: 1 without a record, up to 2.5, down to 0.25. */
  weightOf(member: Member, condition: Condition | null, now = Date.now()): number {
    const all = this.recordOf(member, now).sure;
    const here = condition ? this.recordIn(member, condition, now).sure : all;
    return Math.max(0.25, Math.min(2.5, Math.exp(0.25 * (all + here))));
  }

  /** Clearly wrong for a long time: such a member is only asked once in four hours, to see whether that has changed. */
  isResting(member: Member, now = Date.now()): boolean {
    return this.recordOf(member, now).sure <= -2;
  }

  /** What became of the trades the Doubter refused, and of those it let pass, after costs. */
  doubter(now = Date.now()): { refused: Track; passed: Track; binding: boolean } {
    const refused = this.read('skeptics', (c) => c.refused === true, now);
    const passed = this.read('skeptics', (c) => c.refused === false, now);
    // It keeps its veto unless the trades it stopped would clearly have earned money.
    return { refused, passed, binding: refused.sure < 2 };
  }
}
