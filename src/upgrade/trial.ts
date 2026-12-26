// ─── On trial ───
// An exam shows whether an agent understands its job, not whether it earns
// money. So whatever has come into service by itself is watched for a week, by
// the same measures as before, and taken back when one of them shows harm.

import type { Fit } from '../team/fit.ts';
import type { Scoreboard } from '../team/scoreboard.ts';
import { MEMBERS, type Member } from '../team/types.ts';
import type { Step, StepWhy } from './steps.ts';

const DAY = 24 * 3_600_000;
const WEEK = 7 * DAY;
/** Who hardly trades will not have asked much after a week. */
const LONGEST = 21 * DAY;
const ENOUGH_ANSWERS = 30;

const ENOUGH_QUESTIONS = 8;
const ENOUGH_CHECKS = 50;
const EXACT = 0.9;
const CLEARLY_LESS = 0.03;
const ENOUGH_VIEWS = 40;

export type Verdict = { state: 'kept' } | { state: 'back'; why: StepWhy; detail: string };

const pct = (x: number) => `${(100 * x).toFixed(0)}%`;

/** `members`: those the step concerns. Null: too early to say. */
export function verdictOn(step: Step, { fit, scoreboard }: { fit: Fit; scoreboard: Scoreboard }, now: number, members: readonly Member[] = MEMBERS): Verdict | null {
  const { since = step.at, heard = 0, lost = 0, exact = {} } = step;
  if (heard + lost >= ENOUGH_QUESTIONS && lost > heard) return { state: 'back', why: 'silent', detail: `${lost} of ${heard + lost} questions had no answer` };
  for (const member of members) {
    const { checks, right } = fit.of(member);
    const now_ = checks > 0 ? right / checks : 1;
    const before = exact[member] ?? 1;
    if (heard >= ENOUGH_QUESTIONS && checks >= ENOUGH_CHECKS && now_ < EXACT && now_ < before - CLEARLY_LESS) {
      return { state: 'back', why: 'inexact', detail: `${member}: ${pct(before)} → ${pct(now_)}` };
    }
    const record = scoreboard.recordSince(member, since, now);
    if (record.judged >= ENOUGH_VIEWS && record.sure <= -2) return { state: 'back', why: 'record', detail: `${member}: right in ${record.right} of ${record.judged}` };
  }
  const age = now - since;
  return age >= LONGEST || (age >= WEEK && heard >= ENOUGH_ANSWERS) ? { state: 'kept' } : null;
}
