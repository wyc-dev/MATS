// ─── MATS becomes better by itself ───
// Three things grow without the author of this program: every agent's notes and
// limits (team/school.ts), the AI models behind the agents (newer.ts), and the
// program that joins them (improve.ts). The last two are looked after here:
//
//   once a day     is there a newer model of a kind that is in use
//   once a week    does the program need a change; also when a newer model has come
//   all the time   is what came into service still at least as good as before,
//                  and does the AI program still have the model in use
//
// One change at a time. Without the owner's switch nothing is changed: then a
// newer model is only offered. Only a model that is gone is always replaced: the
// team would fall silent without it.

import { failureOf } from '../llm/provider-health.ts';
import { createLogger } from '../observability/logger.ts';
import type { Fit } from '../team/fit.ts';
import type { Scoreboard } from '../team/scoreboard.ts';
import type { Answer, Question } from '../team/team.ts';
import { MEMBERS, type Member } from '../team/types.ts';
import { OPEN_FILES } from './edits.ts';
import { hasWeakness, improve, type AskAuthor, type Stage } from './improve.ts';
import { examineNewer, findGone, findNewer, membersWith, type Shop } from './newer.ts';
import { Steps, type CodeStep, type ModelStep, type Step, type StepWhy } from './steps.ts';
import { verdictOn } from './trial.ts';
import type { Obstacle, Workshop } from './workshop.ts';

const log = createLogger({ phase: 'upgrade' });

const DAY = 24 * 3_600_000;
const BETWEEN_CHANGES = 7 * DAY;
const AFTER_INTERRUPTION = 6 * 3_600_000;
/** Failures that say something about the model, not about the line or the account. */
const ITS_FAULT: ReadonlySet<string> = new Set(['timeout', 'unreadable', 'model', 'too_long']);

export interface Works {
  fit: Fit;
  scoreboard: Scoreboard;
  shop: Shop;
  workshop: Workshop;
  askMember: (question: Question) => Promise<Answer>;
  askAuthor: AskAuthor;
  /** Resolves when no look is running, and throws when MATS is paused. */
  free: () => Promise<void>;
  /** The owner's switch. */
  allowed: () => boolean;
  language: () => string;
  /** Saves everything and starts MATS again. */
  again: (why: string) => void;
  tell: () => void;
  /** Which exam comes next; by chance unless a test wants to know it. */
  seed?: () => number;
}

export interface UpgradesView {
  /** Newest first. */
  steps: readonly Step[];
  /** What is being done now. */
  busy: { step: number; stage: Stage; member?: Member } | null;
  /** Why MATS cannot change its own program here; null when it can. Newer models work all the same. */
  obstacle: Obstacle | null;
  lookedAt: number;
}

const say = (err: unknown) => (err instanceof Error ? err.message : String(err));

export class Upgrades {
  private readonly works: Works;
  private readonly steps: Steps;
  private busy: UpgradesView['busy'] = null;
  private obstacle: Obstacle | null = null;
  private running: Promise<void> | null = null;
  private replacing: Promise<void> | null = null;
  /** The owner has asked for a look at everything now. */
  private wanted = false;
  /** MATS is about to start again. */
  private ending = false;

  constructor(file: string, works: Works) {
    this.works = works;
    this.steps = new Steps(file, () => works.tell());
  }

  async start(): Promise<void> {
    this.obstacle = await this.works.workshop.obstacle().catch(() => 'no_git' as const);
    this.works.tell();
  }

  view(): UpgradesView {
    return { steps: this.steps.all().slice(0, 12), busy: this.busy, obstacle: this.obstacle, lookedAt: this.steps.lookedAt };
  }

  /** Every question of the team: for the one that is on trial, and to notice that a model is gone. */
  asked(failure: string | null): void {
    if (failure !== null && failureOf(failure) === 'model') void this.replaceGone();
    const step = this.steps.onTrial();
    if (!step || (failure !== null && !ITS_FAULT.has(failureOf(failure)))) return;
    this.steps.set(step.id, failure === null ? { heard: (step.heard ?? 0) + 1 } : { lost: (step.lost ?? 0) + 1 });
  }

  /**
   * A look was cut short. If that happened in a file an upgrade may change, no question could be made, and none could be
   * made at the next look either: the newest change goes back at once, on trial or not.
   */
  broke(err: unknown): void {
    if (!(err instanceof Error) || !OPEN_FILES.some((file) => err.stack?.includes(file))) return;
    const step = this.steps.all().find((s) => s.kind === 'code' && (s.state === 'trial' || s.state === 'kept'));
    if (step && !this.ending) void this.takeBack(step, 'crash', err.message.slice(0, 200));
  }

  /** Between two looks, when the agents have done their own lessons. A second call while one is running does nothing. */
  work(now = Date.now()): Promise<void> {
    return this.alone(() => this.round(now)) ?? this.running!;
  }

  /** The owner wants to know now. */
  lookNow(): void {
    this.wanted = true;
    void this.work();
  }

  /** The owner wants the newer model that was offered. False when something else is being done. */
  accept(id: number): boolean {
    const step = this.steps.get(id);
    if (step?.kind !== 'model' || step.state !== 'offered') return false;
    return this.alone(async () => void (await this.test(step))) !== null;
  }

  /** The owner does not want it any more. */
  async back(id: number): Promise<boolean> {
    const step = this.steps.get(id);
    return step !== undefined && step.why !== 'gone' && (step.state === 'trial' || step.state === 'kept') && this.takeBack(step, 'owner', '');
  }

  /** One thing at a time; null when another one is being done. */
  private alone(task: () => Promise<void>): Promise<void> | null {
    if (this.running || this.ending) return this.ending ? Promise.resolve() : null;
    this.running = task()
      // Paused, no quota, signed out: nothing is lost, it comes again, but not every few minutes.
      .catch((err: unknown) => {
        this.steps.interrupted(Date.now());
        log.info(`The work on upgrades was interrupted: ${say(err)}`);
      })
      .finally(() => {
        this.running = null;
        this.busy = null;
        this.works.tell();
      });
    return this.running;
  }

  // ─── One round ───

  private async round(now: number): Promise<void> {
    const wanted = this.wanted;
    this.wanted = false;
    const step = this.steps.onTrial();
    if (step) {
      const concerned = this.concerned(step);
      // The owner has chosen another AI meanwhile: there is nothing left to watch.
      const verdict = concerned.length > 0 ? verdictOn(step, this.works, now, concerned) : ({ state: 'kept' } as const);
      if (!verdict) return;
      if (verdict.state === 'back') return void (await this.takeBack(step, verdict.why, verdict.detail));
      this.steps.set(step.id, { state: 'kept' });
    }
    if (!wanted && now - this.steps.interruptedAt < AFTER_INTERRUPTION) return;
    if (wanted || now - this.steps.lookedAt >= DAY) await this.lookForModels(now);
    if (!this.works.allowed()) return;
    for (const offer of this.steps.offers()) if (await this.test(offer)) return;
    if (this.isDue(wanted, now)) await this.improve(now);
  }

  private concerned(step: Step): readonly Member[] {
    return step.kind === 'model' ? membersWith(this.works.shop, step.provider, step.to) : MEMBERS;
  }

  /** How exact the answers are now, to compare the time on trial with. */
  private exactness(members: readonly Member[]): Partial<Record<Member, number>> {
    return Object.fromEntries(members.flatMap((m) => (this.works.fit.accuracyOf(m) === null ? [] : [[m, this.works.fit.accuracyOf(m)!]])));
  }

  // ─── Models ───

  /** The program of an AI no longer has a model that is in use. Its agents sit the exam anew, and real money waits for that. */
  private replaceGone(): Promise<void> {
    const work = async () => {
      try {
        for (const { provider, from, to } of await findGone(this.works.shop)) {
          this.works.shop.replace(provider, from, to);
          this.steps.begin<ModelStep>({ kind: 'model', at: Date.now(), state: 'kept', why: 'gone', provider, from, to });
          log.warn(`${provider} no longer has ${from}: ${to} works instead`);
        }
      } catch (err) {
        log.warn(`Nobody could say whether the models in use still exist: ${say(err)}`);
      } finally {
        this.replacing = null;
      }
    };
    return (this.replacing ??= work());
  }

  private async lookForModels(now: number): Promise<void> {
    const { shop } = this.works;
    await this.replaceGone();
    for (const offer of this.steps.offers()) if (membersWith(shop, offer.provider, offer.from).length === 0) this.steps.drop(offer.id);
    for (const found of await findNewer(shop, this.steps)) {
      this.steps.begin<ModelStep>({ kind: 'model', at: now, state: 'offered', ...found });
      log.info(`${found.provider}: ${found.to} is newer than ${found.from}`);
    }
    this.steps.looked(now);
  }

  /** True when it has come into service: then nothing else is changed for now. */
  private async test(step: ModelStep): Promise<boolean> {
    const { shop, fit, askMember: ask, free, tell, seed } = this.works;
    const members = membersWith(shop, step.provider, step.from);
    this.steps.set(step.id, { state: 'testing' });
    this.busy = { step: step.id, stage: 'exam' };
    const judged = await examineNewer(step, members, {
      ask,
      fit,
      free,
      seed,
      tell: (member) => {
        this.busy = { step: step.id, stage: 'exam', member };
        tell();
      },
    }).catch((err: unknown) => {
      // A model that is on the list but not in this account is no use, however good it may be.
      const refused = failureOf(say(err)) === 'model';
      this.steps.set(step.id, refused ? { state: 'refused', why: 'failed', detail: say(err).slice(0, 300) } : { state: 'offered' });
      if (refused) return null;
      throw err;
    });
    if (!judged) return false;
    const { scores, detail } = judged;
    if (!judged.fit) {
      log.info(`${step.to} did not do as well as ${step.from} in the exam`);
      this.steps.set(step.id, { state: 'refused', why: 'exam', scores, detail });
      return false;
    }
    // The owner has chosen another AI, or gone back to an older model, while the exam ran.
    if (membersWith(shop, step.provider, step.from).length === 0) {
      this.steps.drop(step.id);
      return false;
    }
    const exact = this.exactness(members);
    shop.replace(step.provider, step.from, step.to);
    this.steps.set(step.id, { state: 'trial', since: Date.now(), scores, exact, heard: 0, lost: 0 });
    log.info(`${step.to} has passed the exam and works instead of ${step.from}, on trial for a week`);
    return true;
  }

  // ─── The program ───

  private isDue(wanted: boolean, now: number): boolean {
    const [last] = this.steps.all().filter((s) => s.kind === 'code');
    if (wanted) return true;
    if (last && now - last.at < BETWEEN_CHANGES) return false;
    const smarter = this.steps.all().some((s) => s.kind === 'model' && s.state === 'kept' && (s.since ?? 0) > (last?.at ?? 0));
    return smarter || hasWeakness(this.works.fit, this.works.scoreboard, now);
  }

  private async improve(now: number): Promise<void> {
    const { workshop, language, again, tell, fit, scoreboard, askMember, askAuthor, free, seed } = this.works;
    this.obstacle = await workshop.obstacle();
    if (this.obstacle) return;
    const branch = `mats/upgrade-${new Date(now).toISOString().slice(0, 10)}`;
    const step = this.steps.begin<CodeStep>({ kind: 'code', at: now, state: 'testing', title: '', by: '', branch, files: [] });
    const refuse = (why: StepWhy, detail: string, more: Partial<CodeStep> = {}) => this.steps.set(step.id, { state: 'refused', why, detail, ...more });
    const bench = await workshop.open(branch);
    try {
      const made = await improve(
        {
          ask: askMember,
          askAuthor,
          fit,
          scoreboard,
          free,
          seed,
          language: language(),
          stage: (stage) => {
            this.busy = { step: step.id, stage };
            tell();
          },
        },
        this.steps.all(),
        bench,
      );
      if ('refused' in made) {
        log.info(`No upgrade of the program: ${made.refused} ${made.detail.slice(0, 200)}`);
        return refuse(made.refused, made.detail, { title: made.title ?? '', by: made.by ?? '' });
      }
      const { title, by, files, detail, scores } = made;
      await bench.commit(files, title, `${detail}\n\nProposed by ${by}. Tested, examined and merged by MATS.`);
      await free();
      const merged = await workshop.merge(bench, title);
      if (!merged) return refuse('changed', '', { title, by, files });
      const exact = this.exactness(MEMBERS);
      this.steps.set(step.id, { state: 'trial', since: Date.now(), title, by, files, detail, scores, exact, before: bench.base, after: merged, heard: 0, lost: 0 });
      this.ending = true;
      log.info(`Merged ${branch}: ${title}. MATS starts again with it.`);
      again('an upgrade of its own');
    } catch (err) {
      this.steps.drop(step.id);
      throw err;
    } finally {
      await workshop.close(bench);
    }
  }

  // ─── Back ───

  private async takeBack(step: Step, why: StepWhy, detail: string): Promise<boolean> {
    if (step.kind === 'model') {
      this.works.shop.replace(step.provider, step.to, step.from);
      this.steps.set(step.id, { state: 'back', why, detail });
      log.info(`${step.from} works again instead of ${step.to}: ${why} ${detail}`);
      return true;
    }
    if (!step.after || (await this.works.workshop.obstacle()) || !(await this.works.workshop.takeBack(step.after))) return false;
    this.steps.set(step.id, { state: 'back', why, detail });
    this.ending = true;
    log.info(`Taken back: ${step.title}: ${why} ${detail}. MATS starts again without it.`);
    this.works.again('an upgrade that was taken back');
    return true;
  }
}
