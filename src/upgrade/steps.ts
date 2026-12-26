// ─── The book of upgrades ───
// Every step with its reason and its end, so that nothing is tried twice and the
// owner can see, and take back, whatever MATS has changed about itself.

import { existsSync, readFileSync } from 'node:fs';
import type { LLMProviderType } from '../llm/index.ts';
import { createLogger } from '../observability/logger.ts';
import type { Member } from '../team/types.ts';
import { atomicWriteFileSafe } from '../utils/concurrency.ts';

const log = createLogger({ phase: 'upgrade' });

const KEPT = 60;

/**
 * offered: found, waits for the owner · testing: exam and tests · trial: in service, watched ·
 * kept: nothing has become worse · back: taken back · refused: never came into service
 */
type StepState = 'offered' | 'testing' | 'trial' | 'kept' | 'back' | 'refused';

/** Why a step ended as it did. The page has a sentence for each. */
export type StepWhy =
  | 'exam' // did worse in the exam
  | 'inexact' // its answers became inexact in service
  | 'silent' // too many questions without an answer
  | 'record' // the price proved it clearly wrong
  | 'owner' // the owner took it back
  | 'crash' // MATS could not start any more (written by scripts/start.mjs), or could not put a question together
  | 'gone' // the AI program no longer had the old model
  | 'update' // a new version from GitHub has replaced it (written by scripts/update.mjs)
  | 'nothing' // the AI saw nothing worth changing
  | 'unreadable' // no usable proposal
  | 'forbidden' // wanted to change what may not be changed
  | 'tests' // did not pass the tests
  | 'changed' // the owner changed the same files meanwhile
  | 'failed'; // could not be carried out

interface Common {
  id: number;
  at: number;
  state: StepState;
  why?: StepWhy;
  /** More about it, in the words of the program or of the AI. */
  detail?: string;
  /** In service since. */
  since?: number;
  /** Average exam result before and after. */
  scores?: { before: number | null; after: number };
  /** How exact the answers were before, by agent: what the time on trial is compared with. */
  exact?: Partial<Record<Member, number>>;
  /** Questions with and without an answer since it is in service. */
  heard?: number;
  lost?: number;
}

export interface ModelStep extends Common {
  kind: 'model';
  provider: LLMProviderType;
  from: string;
  to: string;
}

export interface CodeStep extends Common {
  kind: 'code';
  /** In the words of the AI that made it. */
  title: string;
  /** The AI. */
  by: string;
  branch: string;
  files: string[];
  /** The version before and after, as git names them. */
  before?: string;
  after?: string;
}

export type Step = ModelStep | CodeStep;

export class Steps {
  private readonly file: string;
  private readonly told: () => void;
  private book: { steps: Step[]; lookedAt: number; interruptedAt: number } = { steps: [], lookedAt: 0, interruptedAt: 0 };

  constructor(file: string, told: () => void = () => undefined) {
    this.file = file;
    this.told = told;
    if (!existsSync(file)) return;
    try {
      const { steps, lookedAt, interruptedAt } = JSON.parse(readFileSync(file, 'utf8')) as typeof this.book;
      // MATS ended in the middle of a test: nothing has changed yet, it can be tried again.
      const left = (Array.isArray(steps) ? steps : []).filter((s) => s.kind === 'model' || s.state !== 'testing');
      for (const step of left) if (step.state === 'testing') step.state = 'offered';
      this.book = { steps: left, lookedAt: Number(lookedAt) || 0, interruptedAt: Number(interruptedAt) || 0 };
    } catch {
      log.warn('The book of upgrades could not be read; it starts anew');
    }
  }

  private save(): void {
    atomicWriteFileSafe(this.file, JSON.stringify(this.book, null, 2));
    this.told();
  }

  /** Newest first. */
  all(): readonly Step[] {
    return this.book.steps.toReversed();
  }

  get(id: number): Step | undefined {
    return this.book.steps.find((s) => s.id === id);
  }

  begin<S extends Step>(step: Omit<S, 'id'>): S {
    const made = { ...step, id: Math.max(0, ...this.book.steps.map((s) => s.id)) + 1 } as S;
    this.book.steps = [...this.book.steps, made].slice(-KEPT);
    this.save();
    return made;
  }

  /** Interrupted before anything was known: as if it had not been tried. */
  drop(id: number): void {
    this.book.steps = this.book.steps.filter((s) => s.id !== id);
    this.save();
  }

  set(id: number, change: Partial<Omit<CodeStep, 'kind' | 'id'>>): void {
    const step = this.get(id);
    if (!step) return;
    Object.assign(step, change);
    this.save();
  }

  /** The one in service that is still being watched. One at a time: otherwise nobody could tell which of two did it. */
  onTrial(): Step | undefined {
    return this.book.steps.findLast((s) => s.state === 'trial');
  }

  /** Newer models nobody has tried yet, the oldest offer first. */
  offers(): ModelStep[] {
    return this.book.steps.filter((s): s is ModelStep => s.kind === 'model' && s.state === 'offered');
  }

  /** When the programs were last asked for new models. */
  get lookedAt(): number {
    return this.book.lookedAt;
  }

  /** When a test could not be finished. */
  get interruptedAt(): number {
    return this.book.interruptedAt;
  }

  interrupted(now: number): void {
    this.book.interruptedAt = now;
    this.save();
  }

  looked(now: number): void {
    this.book.lookedAt = now;
    this.save();
  }
}
