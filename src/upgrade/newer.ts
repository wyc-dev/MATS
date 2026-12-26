// ─── A newer model of the same kind ───
// It is not believed because it is newer. It sits the exam of every agent it
// would work for, may adjust its notes like any other (training.ts), and takes
// over when it understands the jobs at least as well as the present one.

import { ALL_PROVIDER_TYPES, type LLMProviderType } from '../llm/provider.ts';
import { successorOf } from '../llm/successor.ts';
import type { Role } from '../team/handbook.ts';
import { better, PASS, train, trusted, type Training } from '../team/training.ts';
import { MEMBERS, type Member } from '../team/types.ts';
import type { ModelStep, Steps } from './steps.ts';

/** The AIs as the owner has set them up. */
export interface Shop {
  /** What answers now, for every agent that asks an AI. */
  inUse(): ReadonlyArray<{ role: Role; provider: LLMProviderType; model: string }>;
  /** The models an AI program has today. */
  offered(provider: LLMProviderType): Promise<string[]>;
  /** What answers instead of a model that its program no longer has; null while it has it. */
  instead(provider: LLMProviderType, model: string): Promise<string | null>;
  replace(provider: LLMProviderType, from: string, to: string): void;
}

/** Who decides comes first: when that fails, no further question is asked. */
const ORDER: readonly Member[] = ['meta_agent', 'skeptics', ...MEMBERS.filter((m) => m !== 'meta_agent' && m !== 'skeptics')];

export const membersWith = (shop: Shop, provider: LLMProviderType, model: string): Member[] => {
  const using = new Set<Role>(shop.inUse().flatMap((u) => (u.provider === provider && u.model === model ? [u.role] : [])));
  return ORDER.filter((m) => using.has(m));
};

type Newer = Pick<ModelStep, 'provider' | 'from' | 'to'>;

/** One that has failed or was taken back is not proposed again; the one after it is. */
export async function findNewer(shop: Shop, steps: Steps): Promise<Newer[]> {
  const over = new Set(steps.all().flatMap((s) => (s.kind === 'model' && s.state !== 'kept' ? [`${s.provider} ${s.to}`] : [])));
  const found: Newer[] = [];
  for (const provider of ALL_PROVIDER_TYPES) {
    // Only those that have an exam: for the Assistant alone the owner chooses.
    const models = [...new Set(shop.inUse().flatMap((u) => (u.provider === provider && ORDER.some((m) => m === u.role) ? [u.model] : [])))];
    if (models.length === 0) continue;
    const offered = (await shop.offered(provider)).filter((id) => !over.has(`${provider} ${id}`));
    for (const from of models) {
      const to = successorOf(from, offered);
      if (to) found.push({ provider, from, to });
    }
  }
  return found;
}

/** Models in use that their program no longer has, and what takes their place. */
export async function findGone(shop: Shop): Promise<Newer[]> {
  const used = new Map(shop.inUse().map(({ provider, model }) => [`${provider} ${model}`, { provider, from: model }]));
  const found: Newer[] = [];
  for (const { provider, from } of used.values()) {
    const to = await shop.instead(provider, from);
    if (to) found.push({ provider, from, to });
  }
  return found;
}

const mean = (values: readonly number[]) => values.reduce((sum, x) => sum + x, 0) / values.length;

type Judged = { fit: boolean; scores: { before: number | null; after: number }; detail?: string };

/** Throws when MATS is paused or the AI cannot be reached: then nothing is known, and it is tried again. */
export async function examineNewer({ provider, to }: Newer, members: readonly Member[], training: Training): Promise<Judged> {
  const { fit } = training;
  const own = { ...training, ask: (question: Parameters<Training['ask']>[0]) => training.ask({ ...question, as: { provider, model: to } }), fit: fit.with(`${provider}/${to}`) };
  const known = members.flatMap((m) => fit.of(m).exam ?? []);
  const before = known.length > 0 ? { score: mean(known.map((e) => e.score)), safe: known.every((e) => e.safe) } : null;
  const after: number[] = [];
  for (const member of members) {
    const marks = await train(member, own);
    after.push(marks.score);
    if (!trusted(marks)) return { fit: false, scores: { before: before?.score ?? null, after: mean(after) }, detail: `${member}: ${(100 * marks.score).toFixed(0)}%${marks.safe ? '' : ', not safe'}` };
  }
  const score = mean(after);
  return { fit: score >= PASS || before === null || !better(before, { score, safe: true }), scores: { before: before?.score ?? null, after: score } };
}
