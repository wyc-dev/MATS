// ─── Self-adjustment ───
// A new AI model, or a new edition of TEAM.md, means a new exam. What is not yet
// good enough is worked on: the agent reads its own wrong answers, writes itself
// new notes, and sits the next exam, with new cases, once with the old notes and
// once with the new ones. Only what is better on the same cases is kept.
//
// All of this happens between the looks, costs a handful of questions, and can
// change nothing but notes and limits: no rule of rules.ts, no order, no stop.

import { readJsonAnswer } from '../llm/json-answer.ts';
import { createLogger } from '../observability/logger.ts';
import { makeExam, mark, type Exam, type Marks, type Missed } from './exam.ts';
import type { Fit } from './fit.ts';
import { handbook } from './handbook.ts';
import { instructionsFor } from './instructions.ts';
import type { Answer, Question } from './team.ts';
import { MEMBERS, type Member } from './types.ts';

const log = createLogger({ phase: 'team-training' });

/** Good enough to work without further training. */
export const PASS = 0.95;
const TRIES = 3;
/** One case more or less may be luck. */
const CLEARLY = 0.02;
const MOST_NOTES = 6;
const LONGEST_NOTE = 240;

export const passed = (marks: Pick<Marks, 'score' | 'safe'>): boolean => marks.safe && marks.score >= PASS;
const better = (a: Marks, b: Marks) => (a.safe !== b.safe ? a.safe : a.score > b.score + CLEARLY);

export interface Training {
  ask: (question: Question) => Promise<Answer>;
  fit: Fit;
  /** Resolves when no look is running: earning money comes first. */
  free: () => Promise<void>;
  /** For the page. */
  tell?: (member: Member, state: 'sitting' | 'writing' | Marks) => void;
  seed?: () => number;
}

const usualSeed = () => Math.floor(Math.random() * 2 ** 31);

/** One exam with a set of notes. Throws when the AI cannot be reached: no answer is no bad mark. */
export async function sit(member: Member, notes: readonly string[], seed: number, { ask, fit, free }: Training): Promise<Marks> {
  const exam: Exam = makeExam(member, seed);
  const { atOnce, temperature, patience } = fit.of(member);
  const sheets = exam.cases.map((c) => c.sheet);
  const system = instructionsFor(member, 'English', notes);
  const parts: Array<{ sheets: typeof sheets; question: string; answer: string | null }> = [];
  for (let i = 0; i < sheets.length; i += atOnce) {
    const part = sheets.slice(i, i + atOnce);
    const question = exam.ask(part);
    await free();
    parts.push({ sheets: part, question, answer: (await ask({ member, system, user: question, temperature, patience })).text });
  }
  return mark(exam, parts);
}

function questionForNotes(member: Member, notes: readonly string[], missed: readonly Missed[], invented: readonly number[]): Pick<Question, 'system' | 'user'> {
  const { name } = handbook().cards[member];
  return {
    system: `${instructionsFor(member, 'English', notes)}

You have just sat an exam in this job. This time you do not answer a market question: you write the notes you will read before every answer from now on.
Answer with JSON only: {"notes":["...","..."]}`,
    user: [
      `You are "${name}". These answers were not right:`,
      ...missed.map((m, i) => `${i + 1}. The situation: ${m.situation}.\n   You said: ${m.said}${m.why ? `, because "${m.why.trim().slice(0, 300)}"` : ''}\n   Right was: ${m.right}`),
      invented.length > 0 && `These figures in your sentences stood nowhere in the question: ${invented.slice(0, 8).join(', ')}`,
      `Write your notes anew: at most ${MOST_NOTES}, each a single sentence that tells you what to look at and what to answer. Keep what is still useful in your present notes. General rules only: no names of markets, no prices, nothing about an exam.`,
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

export function readNotes(answer: string): string[] | null {
  const list = readJsonAnswer(answer, 'notes')?.['notes'];
  if (!Array.isArray(list)) return null;
  const notes = list.flatMap((n) => (typeof n === 'string' && n.trim() ? [n.replace(/\s+/g, ' ').trim().slice(0, LONGEST_NOTE)] : [])).slice(0, MOST_NOTES);
  return notes.length > 0 ? notes : null;
}

export async function writeNotes(member: Member, missed: readonly Missed[], invented: readonly number[], { ask, fit, free }: Training): Promise<string[] | null> {
  const { notes, patience } = fit.of(member);
  await free();
  const answer = await ask({ member, ...questionForNotes(member, notes, missed, invented), temperature: 0.4, patience });
  return readNotes(answer.text);
}

/** From one question, when everything is right at once, to about ten. */
export async function train(member: Member, training: Training): Promise<Marks> {
  const { fit, tell, seed = usualSeed } = training;
  const report = (marks: Marks) => {
    fit.examined(member, { at: Date.now(), score: marks.score, safe: marks.safe, cases: marks.cases });
    tell?.(member, marks);
  };
  tell?.(member, 'sitting');
  let marks = await sit(member, fit.of(member).notes, seed(), training);
  report(marks);
  for (let i = 0; i < TRIES && !passed(marks); i++) {
    tell?.(member, 'writing');
    const proposal = await writeNotes(member, marks.missed, marks.invented, training);
    if (!proposal) break;
    // Both sets of notes on the same new cases: only then is a better mark no luck of the draw.
    const next = seed();
    const before = await sit(member, fit.of(member).notes, next, training);
    const after = await sit(member, proposal, next, training);
    if (better(after, before)) {
      log.info(`${member}: new notes, ${(100 * before.score).toFixed(0)}% → ${(100 * after.score).toFixed(0)}% on the same cases`);
      fit.adopt(member, proposal, 'exam', after.score);
      marks = after;
    } else marks = before;
    report(marks);
  }
  return marks;
}

/** The members whose present model has not sat the exam for the present page. */
export const untrained = (fit: Fit): Member[] => MEMBERS.filter((m) => fit.of(m).exam === null);
