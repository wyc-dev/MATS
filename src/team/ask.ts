// ─── A question goes out ───
// To the AI the owner has chosen for this member. When the answer cannot be
// read, the Leader and the Doubter are asked once more: without the first nothing
// is decided, without the second nothing is opened.

import { getLLMRouter } from '../llm/index.ts';
import { readJsonAnswer } from '../llm/json-answer.ts';
import type { AskAssistant } from './assistant.ts';
import type { AskAuthor } from '../upgrade/improve.ts';
import { modelFor } from './models.ts';
import type { Answer, Question } from './team.ts';
import type { Member } from './types.ts';

/** The Leader and the Doubter read more and think longer. */
const PATIENCE_MS: Partial<Record<Member, number>> = { meta_agent: 180_000, skeptics: 150_000 };
const USUAL_PATIENCE_MS = 120_000;
const ASKED_AGAIN: readonly Member[] = ['meta_agent', 'skeptics'];

export async function askMember({ member, as, system, user, temperature, patience }: Question): Promise<Answer> {
  const ask = async () => {
    const { content, model, latencyMs } = await getLLMRouter().chat({
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature,
      ...(as ?? { model: modelFor(member), agentRole: member }),
      responseFormat: 'json',
      timeoutMs: (PATIENCE_MS[member] ?? USUAL_PATIENCE_MS) * patience,
    });
    return { text: content, model, latencyMs };
  };
  const first = await ask();
  return ASKED_AGAIN.includes(member) && !readJsonAnswer(first.text, 'markets') ? ask() : first;
}

/** The Assistant speaks with the owner: it has to be quick. */
const ASSISTANT_PATIENCE_MS = 90_000;

export const askAssistant: AskAssistant = async ({ system, user, json }) => {
  const { content } = await getLLMRouter().chat({
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    temperature: 0.2,
    model: modelFor('terminal_agent'),
    agentRole: 'terminal_agent',
    responseFormat: json ? 'json' : 'text',
    timeoutMs: ASSISTANT_PATIENCE_MS,
  });
  return content;
};

/** A change of the program may be thought over for long: nobody is waiting for it. */
const AUTHOR_PATIENCE_MS = 20 * 60_000;

export const askAuthor: AskAuthor = async (messages) => {
  const { content, model } = await getLLMRouter().chat({
    messages,
    temperature: 0.3,
    maxTokens: 16_000,
    model: modelFor('terminal_agent'),
    agentRole: 'terminal_agent',
    responseFormat: 'text',
    timeoutMs: AUTHOR_PATIENCE_MS,
  });
  return { text: content, model };
};
