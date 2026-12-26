// Ollama: what is asked, what is made of the answer, and which model gives it.

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activeOllamaModel, contextFor, DEFAULT_OLLAMA_MODEL, namedInstead, OllamaProvider } from '../src/llm/ollama-provider.ts';
import { failureOf } from '../src/llm/provider-health.ts';
import { ProviderConfigStore } from '../src/llm/provider-store.ts';

interface Asked {
  url: string;
  body: { model: string; format?: string; options: { num_ctx?: number; num_predict: number } };
}
let asked: Asked[] = [];
const line = (value: unknown) => `${JSON.stringify(value)}\n`;
const says = (...lines: unknown[]) => new Response(lines.map(line).join(''), { status: 200 });

/** Whoever asks gets the next answer; the last one again and again. */
function answers(...replies: Array<() => Response | Promise<Response>>) {
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    asked.push({ url, body: JSON.parse(String(init?.body ?? '{}')) as Asked['body'] });
    const reply = replies.length > 1 ? replies.shift()! : replies[0]!;
    return reply();
  });
}
const ollama = () => new OllamaProvider({ baseUrl: 'http://127.0.0.1:11434/' });
const question = { messages: [{ role: 'user' as const, content: 'hi' }], temperature: 0.2 };

beforeEach(() => {
  asked = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a question to Ollama', () => {
  it('asks for JSON unless the answer is to be read by people', async () => {
    answers(() => says({ model: 'm', message: { content: 'ok' }, done: true }));
    await ollama().chat(question);
    await ollama().chat({ ...question, responseFormat: 'text' });
    expect(asked.map((a) => a.body.format)).toEqual(['json', undefined]);
    expect(asked[0]!.url).toBe('http://127.0.0.1:11434/api/chat');
  });

  it('puts the pieces together, wherever they are cut, and names the model that answered', async () => {
    const all = new TextEncoder().encode(line({ model: 'deepseek-v4.1-flash', message: { content: '{"a":"漲' } }) + line({ message: { content: '了"}' }, done: true }));
    answers(() => new Response(new ReadableStream({ start: (c) => { for (let i = 0; i < all.length; i += 7) c.enqueue(all.slice(i, i + 7)); c.close(); } })));
    expect(await ollama().chat(question)).toMatchObject({ content: '{"a":"漲了"}', model: 'deepseek-v4.1-flash' });
  });

  it('finds the answer in the thoughts of a model that leaves the answer empty', async () => {
    answers(() => says({ message: { thinking: 'So I say {"view":"up"} then.' }, done: true }));
    expect((await ollama().chat(question)).content).toBe('{"view":"up"}');
  });

  it('gives up when the time is over, and does not wait for a model that has fallen silent', async () => {
    vi.stubGlobal('fetch', async (_url: string, { signal }: RequestInit) => {
      asked.push({ url: '', body: {} as never });
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode(line({ message: { content: 'x' } })));
            signal!.addEventListener('abort', () => c.error(signal!.reason));
          },
        }),
      );
    });
    const words = (more: object) => ollama().chat({ ...question, ...more }).catch((err: Error) => err.message);
    expect(failureOf(String(await words({ timeoutMs: 60 })))).toBe('timeout');
    vi.useFakeTimers();
    asked = [];
    const silent = words({ streamIdleTimeoutMs: 500 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await silent).toMatch('fell silent');
    expect(asked).toHaveLength(3);
  });

  it('asks once more when Ollama is busy or says nothing, but the same model', async () => {
    vi.useFakeTimers();
    answers(() => new Response('busy', { status: 503 }), () => says({ done: true }), () => says({ message: { content: '{}' }, done: true }));
    const answer = ollama().chat({ ...question, model: 'glm-5.4:cloud' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await answer).content).toBe('{}');
    expect(asked.map((a) => a.body.model)).toEqual(['glm-5.4:cloud', 'glm-5.4:cloud', 'glm-5.4:cloud']);
  });

  it('does not ask again after a refusal', async () => {
    for (const status of [400, 401, 403, 404]) {
      asked = [];
      answers(() => new Response('no', { status }));
      await expect(ollama().chat({ ...question, model: 'some-model' })).rejects.toThrow(`Ollama API error ${status}`);
      expect(asked).toHaveLength(1);
    }
  });

  it('reports an error that comes in the middle of an answer', async () => {
    vi.useFakeTimers();
    answers(() => says({ message: { content: '{' } }, { error: 'out of memory' }));
    const failed = ollama().chat(question).catch((err: Error) => err.message);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await failed).toMatch('out of memory');
  });

  it('gives a model on this computer enough room for the whole question', () => {
    const long = (n: number, letter = 'x') => ({ messages: [{ role: 'user' as const, content: letter.repeat(n) }] });
    expect(contextFor('gemma4:12b', long(2_000))).toBe(8_192);
    expect(contextFor('gemma4:12b', long(30_000))).toBe(16_384);
    expect(contextFor('gemma4:12b', long(30_000, '漲'))).toBe(65_536);
    expect(contextFor('gemma4:12b', long(9_000_000))).toBe(131_072);
    expect(contextFor('glm-5.4:cloud', long(30_000))).toBeUndefined();
  });
});

describe('a model that has ended', () => {
  it('is replaced by the one Ollama names for it, in the saved choice too', () => {
    // The model of the public record of August and September 2026.
    expect(activeOllamaModel('deepseek-v4-flash:0731-cloud')).toBe('deepseek-v4.1-flash:cloud');
    expect(activeOllamaModel('glm-5.1:cloud')).toBe('glm-5.2:cloud');
    expect(activeOllamaModel('kimi-k3:cloud')).toBe('kimi-k3:cloud');
    expect(activeOllamaModel(' ')).toBe(DEFAULT_OLLAMA_MODEL);

    const file = join(mkdtempSync(join(tmpdir(), 'mats-ollama-')), 'provider-config.json');
    const saved = { defaultProvider: 'ollama', providerDefaultModels: { ollama: 'deepseek-v4-flash:0731-cloud', openai: 'gpt-6-luna' }, agentOverrides: { meta_agent: { provider: 'ollama', model: 'kimi-k2.5:cloud' } } };
    writeFileSync(file, JSON.stringify(saved));
    const { providerDefaultModels, agentOverrides } = new ProviderConfigStore(file).getState();
    expect(providerDefaultModels).toEqual({ ollama: 'deepseek-v4.1-flash:cloud', openai: 'gpt-6-luna' });
    expect(agentOverrides['meta_agent']!.model).toBe('kimi-k2.6:cloud');
  });

  it('and one that ends while MATS runs, from then on', async () => {
    answers(() => new Response(line({ error: 'some-old was retired. Try glm-5.4:cloud. (ref: 1)' }), { status: 410 }), () => says({ model: 'glm-5.4', message: { content: '{}' }, done: true }));
    expect((await ollama().chat({ ...question, model: 'some-old:cloud' })).model).toBe('glm-5.4');
    await ollama().chat({ ...question, model: 'some-old:cloud' });
    expect(asked.map((a) => a.body.model)).toEqual(['some-old:cloud', 'glm-5.4:cloud', 'glm-5.4:cloud']);
    expect(activeOllamaModel('some-old:cloud')).toBe('glm-5.4:cloud');
  });

  it('is not replaced by anything when Ollama names nothing', () => {
    expect(namedInstead('model not found')).toBeNull();
    expect(namedInstead('retired. Try glm-5.1:cloud.')).toBeNull();
    expect(namedInstead('retired. Try `glm-5.4:cloud`.')).toBe('glm-5.4:cloud');
  });
});

describe('the list of models', () => {
  const lists = (here: string[] | null, cloud: string[] | null) =>
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push({ url, body: {} as never });
      const names = url.startsWith('https://ollama.com') ? cloud : here;
      if (!names) throw new Error('fetch failed');
      return new Response(JSON.stringify({ models: names.map((name) => ({ name, capabilities: name.startsWith('clef') ? ['decision'] : ['completion'] })) }));
    });

  it('has what is on this computer and what the cloud has today, by the names to call them', async () => {
    lists(['gemma4:12b', 'glm-5.4:cloud'], ['deepseek-v4.1-flash', 'deepseek-v4.1-flash:1214', 'glm-5.4', 'clef:27b', 'kimi-k4']);
    const models = (await ollama().listModels()).map((m) => m.id);
    expect(models).toEqual(['deepseek-v4.1-flash:cloud', 'glm-5.4:cloud', 'deepseek-v4.1-flash:1214-cloud', 'kimi-k4:cloud', 'gemma4:12b']);
  });

  it('does not ask the internet when there is no Ollama here', async () => {
    lists(null, ['kimi-k4']);
    expect((await ollama().listModels()).map((m) => m.id)).toContain(DEFAULT_OLLAMA_MODEL);
    expect(asked.map((a) => a.url)).toEqual(['http://127.0.0.1:11434/api/tags']);
  });

  it('offers the well-known ones when the list of the cloud cannot be loaded', async () => {
    lists(['gemma4:12b'], null);
    const models = (await ollama().listModels()).map((m) => m.id);
    expect(models[0]).toBe(DEFAULT_OLLAMA_MODEL);
    expect(models.at(-1)).toBe('gemma4:12b');
  });
});
