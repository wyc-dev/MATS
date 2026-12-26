// ─── When the desk is quiet ───
// Between two looks the agents work on themselves. Each of them, for the model
// behind it:
//   - sits the exam when model or page are new, or when its answers have become
//     inexact, and trains until it passes (training.ts);
//   - rewrites its notes when the market has proved it wrong for weeks, and goes
//     back to the old ones when the new ones do not do better.
//
// Never while a look is running, never while MATS is paused, and never often:
// a member that does not improve is left alone for longer and longer.

import { createLogger } from '../observability/logger.ts';
import type { Fit, ModelFit } from './fit.ts';
import type { Scoreboard } from './scoreboard.ts';
import type { Answer, Question } from './team.ts';
import { learnFromRecord, passed, train, type Training } from './training.ts';
import { ANALYSTS, type Member } from './types.ts';

const log = createLogger({ phase: 'school' });

const DAY = 24 * 3_600_000;
const LONGEST_REST = 8 * DAY;
/** Below this share of exact answers in service the exam is sat again. */
const EXACT = 0.9;
const LEAST_CHECKS = 200;
/** So many judged views are needed before notes are changed because of them, or judged themselves. */
const ENOUGH_VIEWS = 40;
const WEEK = 7 * DAY;
/** Who decides comes first: with real money nothing is opened before these two have passed. */
const ORDER: readonly Member[] = ['meta_agent', 'skeptics', ...ANALYSTS, 'independent_risk_auditor'];

export type Lesson = 'exam' | 'record' | 'back';

/** What this member should work on now; null when nothing. */
export function lessonFor(member: Member, fit: ModelFit, scoreboard: Scoreboard, now: number): Lesson | null {
  const rest = Math.min(LONGEST_REST, DAY * 2 ** fit.failed);
  if (fit.exam === null) return fit.triedAt === null || now - fit.triedAt >= rest ? 'exam' : null;
  if (fit.versions.find((v) => v.number === fit.version)?.why === 'record') {
    const since = scoreboard.recordSince(member, fit.since, now);
    if (since.judged >= ENOUGH_VIEWS && since.sure <= -1) return 'back';
  }
  if (fit.triedAt !== null && now - fit.triedAt < rest) return null;
  if (!passed(fit.exam) || (fit.checks >= LEAST_CHECKS / 4 && fit.right / fit.checks < EXACT)) return 'exam';
  const record = scoreboard.recordSince(member, fit.since, now);
  return record.judged >= ENOUGH_VIEWS && record.sure <= -2 && now - fit.since >= WEEK ? 'record' : null;
}

export interface SchoolState {
  member: Member;
  /** Since when. */
  at: number;
}

export class School {
  /** Who is at it now; for the page. */
  now: SchoolState | null = null;
  private running: Promise<void> | null = null;
  private readonly training: Training;
  private readonly scoreboard: Scoreboard;
  private readonly changed: () => void;

  /** `free` resolves when no look is running, and throws when MATS is paused. */
  constructor(ask: (question: Question) => Promise<Answer>, fit: Fit, scoreboard: Scoreboard, free: () => Promise<void>, changed: () => void = () => undefined) {
    this.training = { ask, fit, free };
    this.scoreboard = scoreboard;
    this.changed = changed;
  }

  /** One member after the other; a second call while one is running does nothing. */
  open(now = Date.now()): Promise<void> {
    this.running ??= this.teach(now).finally(() => {
      this.running = null;
      this.now = null;
      this.changed();
    });
    return this.running;
  }

  /** The owner wants to see this member's exam now. */
  examine(member: Member): void {
    this.training.fit.forgetExam(member);
    void this.open();
  }

  private async teach(now: number): Promise<void> {
    const { fit } = this.training;
    for (const member of ORDER) {
      const lesson = lessonFor(member, fit.of(member), this.scoreboard, now);
      if (!lesson) continue;
      this.now = { member, at: Date.now() };
      this.changed();
      try {
        if (lesson === 'back') {
          const before = fit.of(member).versions.at(-2);
          if (before) fit.goBack(member, before.number);
          log.info(`${member}: the notes made from its record did not help, the earlier ones are back`);
        } else if (lesson === 'exam') {
          const marks = await train(member, this.training);
          fit.tried(member, passed(marks));
          log.info(`${member}: exam ${(100 * marks.score).toFixed(0)}%${marks.safe ? '' : ', NOT SAFE'}`);
        } else {
          const better = await learnFromRecord(member, this.scoreboard, this.training);
          fit.tried(member, better);
          log.info(`${member}: ${better ? 'new notes from its record' : 'no better notes found in its record'}`);
        }
      } catch (err) {
        // Paused, no quota, signed out: the lesson is not lost, it comes again.
        log.info(`${member}: the lesson was interrupted: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
    }
  }
}
