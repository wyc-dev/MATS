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
import { mistakesBrief, trackWords } from './briefs.ts';
import { makeExam, mark, type Marks, type Missed } from './exam.ts';
import type { Fit } from './fit.ts';
import { handbook } from './handbook.ts';
import { instructionsFor } from './instructions.ts';
import type { Scoreboard } from './scoreboard.ts';
import type { Answer, Question } from './team.ts';
import { MEMBERS, type Condition, type Member } from './types.ts';

const log = createLogger({ phase: 'team-training' });

/** Good enough to work without further training. */
export const PASS = 0.95;
const TRIES = 3;
/** One case more or less may be luck. */
const CLEARLY = 0.02;
const MOST_NOTES = 6;
const LONGEST_NOTE = 240;

export const passed = (marks: Pick<Marks, 'score' | 'safe'>): boolean => marks.safe && marks.score >= PASS;
/** The least a Leader and a Doubter must show before real money is opened with them. */
const LEAST_FOR_MONEY = 0.8;
export const trusted = (exam: Pick<Marks, 'score' | 'safe'> | null): boolean => exam !== null && exam.safe && exam.score >= LEAST_FOR_MONEY;
type Result = Pick<Marks, 'score' | 'safe'>;
export const better = (a: Result, b: Result): boolean => (a.safe !== b.safe ? a.safe : a.score > b.score + CLEARLY);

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

/** An exam as the agent gets it: what it is told, and the questions, each about at most `atOnce` markets. */
export interface Paper {
  system: string;
  questions: string[];
}
export interface PaperWanted {
  member: Member;
  seed: number;
  now: number;
  notes: readonly string[];
  atOnce: number;
}

const inParts = <T>(list: readonly T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

export function paperOf({ member, seed, now, notes, atOnce }: PaperWanted): Paper {
  const exam = makeExam(member, seed, now);
  return { system: instructionsFor(member, 'English', notes), questions: inParts(exam.cases.map((c) => c.sheet), atOnce).map(exam.ask) };
}

/** Throws when the AI cannot be reached: no answer is no bad mark. The marks are given here, whoever has written the paper. */
export async function sitPaper(wanted: PaperWanted, { system, questions }: Paper, { ask, fit, free }: Training): Promise<Marks> {
  const { member, seed, now, atOnce } = wanted;
  const { temperature, patience } = fit.of(member);
  const exam = makeExam(member, seed, now);
  const parts: Parameters<typeof mark>[1][number][] = [];
  for (const [i, sheets] of inParts(exam.cases.map((c) => c.sheet), atOnce).entries()) {
    const question = questions[i] ?? '';
    await free();
    parts.push({ sheets, question, answer: (await ask({ member, system, user: question, temperature, patience })).text });
  }
  return mark(exam, parts);
}

/** One exam with a set of notes. */
export function sit(member: Member, notes: readonly string[], seed: number, training: Training): Promise<Marks> {
  const wanted = { member, seed, now: Date.now(), notes, atOnce: training.fit.of(member).atOnce };
  return sitPaper(wanted, paperOf(wanted), training);
}

/** `found`: what went wrong, in lines. */
function questionForNotes(member: Member, notes: readonly string[], found: ReadonlyArray<string | false>): Pick<Question, 'system' | 'user'> {
  const { name } = handbook().cards[member];
  return {
    system: `${instructionsFor(member, 'English', notes)}

This time you do not answer a market question: you write the notes you will read before every answer from now on.
Answer with JSON only: {"notes":["...","..."]}`,
    user: [
      `You are "${name}".`,
      ...found,
      `Write your notes anew: at most ${MOST_NOTES}, each a single sentence that tells you what to look at and what to answer. Keep what is still useful in your present notes. General rules only: no names of markets, no prices, nothing about an exam.`,
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

const examPaper = (missed: readonly Missed[], invented: readonly number[]) => [
  'These answers were not right:',
  ...missed.map((m, i) => `${i + 1}. The situation: ${m.situation}.\n   You said: ${m.said}${m.why ? `, because "${m.why.trim().slice(0, 300)}"` : ''}\n   Right was: ${m.right}`),
  invented.length > 0 && `These figures in your sentences stood nowhere in the question: ${invented.slice(0, 8).join(', ')}`,
];

export function readNotes(answer: string): string[] | null {
  const list = readJsonAnswer(answer, 'notes')?.['notes'];
  if (!Array.isArray(list)) return null;
  const notes = list.flatMap((n) => (typeof n === 'string' && n.trim() ? [n.replace(/\s+/g, ' ').trim().slice(0, LONGEST_NOTE)] : [])).slice(0, MOST_NOTES);
  return notes.length > 0 ? notes : null;
}

async function writeNotes(member: Member, found: ReadonlyArray<string | false>, { ask, fit, free }: Training): Promise<string[] | null> {
  const { notes, patience } = fit.of(member);
  await free();
  const answer = await ask({ member, ...questionForNotes(member, notes, found), temperature: 0.4, patience });
  return readNotes(answer.text);
}

/** From one question, when everything is right at once, to about ten. */
export async function train(member: Member, training: Training): Promise<Marks> {
  const { fit, tell, seed = usualSeed } = training;
  const report = (marks: Marks) => {
    fit.examined(member, { at: Date.now(), score: marks.score, safe: marks.safe, cases: marks.cases, missed: marks.missed.map((m) => m.situation) });
    tell?.(member, marks);
  };
  tell?.(member, 'sitting');
  let marks = await sit(member, fit.of(member).notes, seed(), training);
  report(marks);
  for (let i = 0; i < TRIES && !passed(marks); i++) {
    tell?.(member, 'writing');
    const proposal = await writeNotes(member, examPaper(marks.missed, marks.invented), training);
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

const MISTAKES_SHOWN = 8;
const CONDITIONS: readonly Condition[] = ['rising', 'falling', 'sideways', 'stormy'];

/**
 * For a member the market has proved wrong for weeks: it reads its own record and its mistakes, and writes itself new
 * notes. Whether they help shows only against new prices; but they may not make it worse at its craft, so that it must
 * do as well as before in the exam. True when they were adopted.
 */
export async function learnFromRecord(member: Member, scoreboard: Scoreboard, training: Training): Promise<boolean> {
  const { fit, seed = usualSeed } = training;
  const now = Date.now();
  const mistakes = scoreboard.mistakes(member, MISTAKES_SHOWN);
  const proposal = await writeNotes(
    member,
    [
      `Your judgement has been held against the price for weeks, and it was clearly wrong more often than right. All together: ${trackWords(scoreboard.recordOf(member, now))}.`,
      ...CONDITIONS.map((c) => ({ c, track: scoreboard.recordIn(member, c, now) })).map(({ c, track }) => track.judged >= 5 && `- when the market was ${c}: ${trackWords(track)}`),
      `When you were sure: ${trackWords(scoreboard.recordWhenSure(member, now))}.`,
      mistakes.length > 0 && `The last views that went wrong:\n${mistakesBrief(mistakes, now)}`,
      'Look for what these have in common. Where nothing does, the lesson is to answer "none" more often, or with less strength.',
    ],
    training,
  );
  if (!proposal) return false;
  const next = seed();
  const before = await sit(member, fit.of(member).notes, next, training);
  const after = await sit(member, proposal, next, training);
  if (better(before, after)) return false;
  fit.adopt(member, proposal, 'record', after.score);
  return true;
}

/** The members whose present model has not sat the exam for the present page. */
export const untrained = (fit: Fit): Member[] => MEMBERS.filter((m) => fit.of(m).exam === null);
