// ─── Who has been right lately? ───
// Every view is held against the price four hours later, whether MATS traded or
// not. That costs nothing, and after some days it shows who reads which kind of
// market well. A good record gets a louder voice, a bad one is put to rest and
// tried again from time to time.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { HOUR } from './conditions.ts';
import type { Condition, Judged, View } from './types.ts';

export const JUDGED_AFTER = 4 * HOUR;
const KEPT_MS = 60 * 24 * HOUR;
/** After this time a result counts half: markets change. */
const HALF_LIFE = 14 * 24 * HOUR;
/** Every record starts with so many results that average zero and scatter by one probable move: a few lucky ones prove nothing. */
const DOUBT = 20;
const LARGEST = 3;

export interface Call {
  at: number;
  symbol: string;
  member: Judged;
  view: View;
  /** For the sceptic: was the trade refused? */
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
/** A trade the sceptic let pass or stopped would also have cost its fees; a view costs nothing. */
const valueOf = (c: Call) => c.result! - (c.member === 'skeptics' ? c.cost / c.expected : 0);

export class Scoreboard {
  private readonly file: string;
  private calls: Call[] = [];

  constructor(file: string) {
    this.file = file;
    if (!existsSync(file)) return;
    try {
      const saved: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (Array.isArray(saved)) this.calls = saved as Call[];
    } catch {
      /* A damaged file starts a new record. */
    }
  }

  private save(now: number): void {
    this.calls = this.calls.filter((c) => now - c.at < KEPT_MS);
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.calls));
  }

  /** One call per member, market and four hours: repeating a view within that time proves nothing new. */
  note(calls: readonly Call[], now = Date.now()): void {
    for (const call of calls) {
      if (call.view === 'none' || !(call.price > 0) || !(call.expected > 0)) continue;
      const known = this.calls.some((c) => c.member === call.member && c.symbol === call.symbol && blockOf(c.at) === blockOf(call.at));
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
      const move = (price / call.price - 1) * (call.view === 'up' ? 1 : -1);
      call.result = Math.max(-LARGEST, Math.min(LARGEST, move / call.expected));
    }
    this.save(now);
  }

  private read(member: Judged, only: (c: Call) => boolean, now: number): Track {
    let weight = 0;
    let sum = 0;
    let squares = 0;
    let judged = 0;
    let right = 0;
    for (const c of this.calls) {
      if (c.member !== member || c.result === undefined || !only(c)) continue;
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

  recordOf(member: Judged, now = Date.now()): Track {
    return this.read(member, () => true, now);
  }

  recordIn(member: Judged, condition: Condition, now = Date.now()): Track {
    return this.read(member, (c) => c.condition === condition, now);
  }

  /** How loud a member's voice is in this condition: 1 without a record, up to 2.5, down to 0.25. */
  weightOf(member: Judged, condition: Condition | null, now = Date.now()): number {
    const all = this.recordOf(member, now).sure;
    const here = condition ? this.recordIn(member, condition, now).sure : all;
    return Math.max(0.25, Math.min(2.5, Math.exp(0.25 * (all + here))));
  }

  /** Clearly wrong for a long time: such a member is only asked once in four hours, to see whether that has changed. */
  isResting(member: Judged, now = Date.now()): boolean {
    return this.recordOf(member, now).sure <= -2;
  }

  /** What became of the trades the sceptic refused, and of those it let pass, after costs. */
  sceptic(now = Date.now()): { refused: Track; passed: Track; binding: boolean } {
    const refused = this.read('skeptics', (c) => c.refused === true, now);
    const passed = this.read('skeptics', (c) => c.refused === false, now);
    // It keeps its veto unless the trades it stopped would clearly have earned money.
    return { refused, passed, binding: refused.sure < 2 };
  }
}
