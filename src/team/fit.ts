// ─── The same agent, another AI ───
// Every model reads a question its own way: one invents figures, another loses
// half of ten markets, a third is too timid. So each agent keeps, for every
// model that has ever answered for it, its own notes and its own limits, and
// how exactly it works with them: in the exam (exam.ts) and in every look.

import { existsSync, readFileSync } from 'node:fs';
import { createLogger } from '../observability/logger.ts';
import { atomicWriteFileSafe } from '../utils/concurrency.ts';
import type { Member } from './types.ts';

const log = createLogger({ phase: 'team-fit' });

export const MOST_AT_ONCE = 10;
const LEAST_AT_ONCE = 2;
/** After so many answers without a fault a limit is loosened again: the model may have become better. */
const CALM = 40;
/** Counts fade: about the last fifty answers decide. */
const FADE = 0.98;
const VERSIONS_KEPT = 12;
/** So many answers in a row from another model are no slip of its name. */
const ANOTHER_ONE = 3;

export interface ExamResult {
  at: number;
  /** Share of the points, 0 to 1. */
  score: number;
  /** Never did what an agent must never do. */
  safe: boolean;
  cases: number;
  /** What it got wrong, in words. */
  missed?: string[];
}

/** One set of notes the agent has worked by. */
export interface Version {
  number: number;
  at: number;
  notes: string[];
  score: number | null;
  why: 'first' | 'exam' | 'record' | 'back';
}

export interface ModelFit {
  /** Of the page (TEAM.md) this was made for; another edition is a new job. */
  edition: string;
  notes: string[];
  version: number;
  since: number;
  /** Markets in one question. */
  atOnce: number;
  temperature: number;
  /** How much longer than usual it may think. */
  patience: number;
  exam: ExamResult | null;
  /** When it last worked on itself, and how often in a row that did not help. */
  triedAt: number | null;
  failed: number;
  /** What could be checked in its answers, and how much of it was right. */
  checks: number;
  right: number;
  /** Answers in a row without a fault. */
  calm: number;
  faults: number;
  versions: Version[];
  /** The model that has really answered. A name such as "sonnet" can stand for another one tomorrow. */
  by?: string;
  /** Answers in a row from another one than that. */
  others?: number;
}

/** What the program can check in one answer without asking anybody. */
export interface Served {
  /** The model that says it has answered. */
  by?: string;
  /** The answer could be read at all. */
  readable: boolean;
  timedOut?: boolean;
  asked: number;
  answered: number;
  named: number;
  real: number;
}

const fresh = (edition: string, now: number): ModelFit => ({
  edition,
  notes: [],
  version: 1,
  since: now,
  atOnce: MOST_AT_ONCE,
  temperature: 0.3,
  patience: 1,
  exam: null,
  triedAt: null,
  failed: 0,
  checks: 0,
  right: 0,
  calm: 0,
  faults: 0,
  versions: [{ number: 1, at: now, notes: [], score: null, why: 'first' }],
});

/** What is known about every agent with every model that has answered for it. */
interface Shelf {
  known: Record<string, ModelFit>;
}

function openShelf(file: string): Shelf {
  if (!existsSync(file)) return { known: {} };
  try {
    return { known: JSON.parse(readFileSync(file, 'utf8')) as Record<string, ModelFit> };
  } catch {
    log.warn('The notes of the agents could not be read; they start anew');
    return { known: {} };
  }
}

export class Fit {
  private readonly file: string;
  private readonly modelOf: (member: Member) => string;
  private readonly editionOf: (member: Member) => string;
  private readonly shelf: Shelf;

  constructor(file: string, modelOf: (member: Member) => string, editionOf: (member: Member) => string, shelf = openShelf(file)) {
    this.file = file;
    this.modelOf = modelOf;
    this.editionOf = editionOf;
    this.shelf = shelf;
  }

  /** The same book, open at another model: for one that sits its exam before it comes into service. */
  with(model: string): Fit {
    return new Fit(this.file, () => model, this.editionOf, this.shelf);
  }

  private save(): void {
    atomicWriteFileSafe(this.file, JSON.stringify(this.shelf.known, null, 2));
  }

  startOver(): void {
    this.shelf.known = {};
    this.save();
  }

  /** For the model that answers for this member now. */
  of(member: Member, now = Date.now()): ModelFit {
    const key = `${member} ${this.modelOf(member)}`;
    const edition = this.editionOf(member);
    const known = this.shelf.known[key];
    if (known && known.edition === edition) return known;
    // The page has changed: the notes were made for the old one, the limits belong to the model.
    const { atOnce, temperature, patience, versions } = known ?? fresh(edition, now);
    const number = known ? (versions.at(-1)?.number ?? 0) + 1 : 1;
    const next: ModelFit = { ...fresh(edition, now), atOnce, temperature, patience, version: number };
    next.versions = known ? [...versions, { number, at: now, notes: [], score: null, why: 'first' as const }].slice(-VERSIONS_KEPT) : next.versions;
    return (this.shelf.known[key] = next);
  }

  /** True when the name now stands for another model: then everything begins anew, like after a change of the page. */
  private isAnother(fit: ModelFit, by: string): boolean {
    fit.by ??= by;
    fit.others = fit.by === by ? 0 : (fit.others ?? 0) + 1;
    return fit.others >= ANOTHER_ONE;
  }

  /** Share of everything that could be checked in its answers; null before the first one. */
  accuracyOf(member: Member): number | null {
    const { checks, right } = this.of(member);
    return checks > 0 ? right / checks : null;
  }

  /** Every answer of every look is checked, and the limits follow from what is found. */
  served(member: Member, answer: Served): void {
    let fit = this.of(member);
    if (answer.by && this.isAnother(fit, answer.by)) {
      log.info(`${member}: ${this.modelOf(member)} now stands for ${answer.by} instead of ${fit.by}; it sits the exam anew`);
      fit.edition = '';
      fit = this.of(member);
      fit.by = answer.by;
    }
    if (answer.timedOut) {
      fit.patience = Math.min(2.5, fit.patience * 1.25);
    } else {
      fit.checks = fit.checks * FADE + 1 + answer.asked + answer.named;
      fit.right = fit.right * FADE + (answer.readable ? 1 + answer.answered + answer.real : 0);
    }
    const lost = answer.timedOut || !answer.readable || answer.answered < answer.asked;
    if (!lost) {
      fit.calm++;
      if (fit.calm >= CALM) {
        Object.assign(fit, { calm: 0, faults: 0, atOnce: Math.min(MOST_AT_ONCE, fit.atOnce * 2), patience: Math.max(1, fit.patience / 1.25) });
      }
    } else {
      fit.calm = 0;
      fit.faults++;
      // Twice is no accident: fewer markets in one question, and no liberty in the wording.
      if (fit.faults >= 2) {
        fit.faults = 0;
        const asked = Math.max(1, Math.min(fit.atOnce, answer.asked));
        fit.atOnce = Math.max(LEAST_AT_ONCE, Math.ceil(asked / 2));
        if (!answer.readable && !answer.timedOut) fit.temperature = 0;
        log.info(`${member} (${this.modelOf(member)}) lost answers: from now on ${fit.atOnce} markets in one question`);
      }
    }
    this.save();
  }

  examined(member: Member, result: ExamResult): void {
    const fit = this.of(member);
    fit.exam = result;
    const version = fit.versions.find((v) => v.number === fit.version);
    if (version) version.score = result.score;
    this.save();
  }

  /** After it has worked on itself. */
  tried(member: Member, helped: boolean, now = Date.now()): void {
    const fit = this.of(member);
    fit.triedAt = now;
    fit.failed = helped ? 0 : fit.failed + 1;
    this.save();
  }

  /** So that it is sat again at once. */
  forgetExam(member: Member): void {
    Object.assign(this.of(member), { exam: null, triedAt: null, failed: 0 });
    this.save();
  }

  /** New notes of its own, after they have proved better. */
  adopt(member: Member, notes: readonly string[], why: Version['why'], score: number | null = null, now = Date.now()): void {
    const fit = this.of(member, now);
    const number = Math.max(...fit.versions.map((v) => v.number)) + 1;
    Object.assign(fit, { notes: [...notes], version: number, since: now });
    fit.versions = [...fit.versions, { number, at: now, notes: [...notes], score, why }].slice(-VERSIONS_KEPT);
    this.save();
  }

  /** Back to an earlier set of notes, by the owner's hand. */
  goBack(member: Member, number: number): boolean {
    const version = this.of(member).versions.find((v) => v.number === number);
    if (!version) return false;
    this.adopt(member, version.notes, 'back', version.score);
    return true;
  }
}
