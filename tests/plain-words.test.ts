import { describe, expect, it } from 'vitest';
import { PlainWords, readNotes } from '../src/llm/plain-words.ts';
import type { LLMRequest } from '../src/llm/provider.ts';

/** Answers every note with "plain: <note>" and remembers what it was asked. */
function fakeAi(answer?: (notes: string[]) => string) {
  const asked: string[][] = [];
  const ask = async (request: LLMRequest) => {
    const { notes } = JSON.parse(request.messages.at(-1)!.content as string) as { notes: string[] };
    asked.push(notes);
    const content = answer ? answer(notes) : `Here you are: ${JSON.stringify({ notes: notes.map((n) => `plain: ${n}`) })}`;
    return { content, model: 'fake', provider: 'ollama' as const, latencyMs: 1 };
  };
  return { asked, plain: new PlainWords(ask) };
}

describe('the AI team in plain words', () => {
  it('asks once for all notes, in order, and never twice for the same note', async () => {
    const { asked, plain } = fakeAi();
    expect(await plain.explain(['a', 'b', 'a'], 'zh-TW', 'm')).toEqual(['plain: a', 'plain: b', 'plain: a']);
    expect(await plain.explain(['b', 'c'], 'zh-TW', 'm')).toEqual(['plain: b', 'plain: c']);
    expect(asked).toEqual([['a', 'b'], ['c']]);
  });

  it('shares one question between two open pages, and asks again in another language', async () => {
    const { asked, plain } = fakeAi();
    await Promise.all([plain.explain(['a'], 'zh-TW', 'm'), plain.explain(['a'], 'zh-TW', 'm')]);
    expect(asked).toHaveLength(1);
    await plain.explain(['a'], 'en', 'm');
    expect(asked).toHaveLength(2);
  });

  it('refuses half an answer, and may ask again afterwards', async () => {
    let half = true;
    const { asked, plain } = fakeAi((notes) => JSON.stringify({ notes: half ? notes.slice(1) : notes }));
    await expect(plain.explain(['a', 'b'], 'en', 'm')).rejects.toThrow('did not explain every note');
    half = false;
    expect(await plain.explain(['a', 'b'], 'en', 'm')).toEqual(['a', 'b']);
    expect(asked).toHaveLength(2);
  });

  it('refuses an answer that is not a list of words', () => {
    expect(() => readNotes('no json', 1)).toThrow();
    expect(() => readNotes('{"notes":[""]}', 1)).toThrow();
    expect(() => readNotes('{"notes":[3]}', 1)).toThrow();
  });
});
