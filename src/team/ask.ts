// ─── A question goes out ───
// To the AI the owner has chosen for this member. When the answer cannot be
// read, the Leader and the Doubter are asked once more: without the first nothing
// is decided, without the second nothing is opened.

import { getAgentModel } from '../agents/agent-models.ts';
import { getActiveProvider } from '../llm/index.ts';
import { readJsonAnswer } from '../llm/json-answer.ts';
import type { Answer, Question } from './team.ts';
import type { Member } from './types.ts';

/** The Leader and the Doubter read more and think longer. */
const PATIENCE_MS: Partial<Record<Member, number>> = { meta_agent: 180_000, skeptics: 150_000 };
const USUAL_PATIENCE_MS = 120_000;
const ASKED_AGAIN: readonly Member[] = ['meta_agent', 'skeptics'];

export async function askMember({ member, system, user, temperature, patience }: Question): Promise<Answer> {
  const ask = async () => {
    const { content, model, latencyMs } = await getActiveProvider().chat({
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature,
      model: getAgentModel(member),
      agentRole: member,
      responseFormat: 'json',
      timeoutMs: (PATIENCE_MS[member] ?? USUAL_PATIENCE_MS) * patience,
    });
    return { text: content, model, latencyMs };
  };
  const first = await ask();
  return ASKED_AGAIN.includes(member) && !readJsonAnswer(first.text, 'markets') ? ask() : first;
}
