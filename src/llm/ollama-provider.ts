// ─── Ollama ───
// Models on this computer, or in Ollama's cloud by way of the Ollama on this
// computer. The answer comes piece by piece, so that a long one is never taken
// for a dead line.
//
// Earlier versions asked some other model when the chosen one was missing or
// busy, and told nobody. The notes, the limits and the record of an agent belong
// to one model, so that is gone. Only a cloud model that Ollama has ended is
// replaced, by the one Ollama names for it.

import { config } from '../config/index.ts';
import { rootLogger } from '../observability/logger.ts';
import { AsyncSemaphore } from '../utils/concurrency.ts';
import { findCliBinary } from './cli-path.ts';
import type { LLMProvider, LLMProviderType, LLMRequest, LLMResponse, ProviderModelInfo, ProviderStatus } from './provider.ts';
import { maskSecret } from './provider-store.ts';

const log = rootLogger;

export const DEFAULT_OLLAMA_MODEL = 'deepseek-v4.1-flash:cloud';
const CLOUD_LIST = 'https://ollama.com/api/tags';
const LIST_KEPT_MS = 10 * 60_000;

/** Cloud models that have ended, with what Ollama names instead: https://docs.ollama.com/cloud/model-lifecycle (26 December 2026). */
const ENDED = new Map([
  ['deepseek-v4-flash:0731-cloud', 'deepseek-v4.1-flash:cloud'],
  ['deepseek-v4-flash:cloud', 'deepseek-v4.1-flash:cloud'],
  ['deepseek-v3.2:cloud', 'deepseek-v4.1-flash:cloud'],
  ['deepseek-v3.1:671b-cloud', 'deepseek-v4.1-flash:cloud'],
  ['qwen3.5:397b-cloud', 'glm-5.3:cloud'],
  ['qwen3.5:cloud', 'glm-5.3:cloud'],
  ['glm-5.1:cloud', 'glm-5.2:cloud'],
  ['glm-5:cloud', 'glm-5.2:cloud'],
  ['glm-4.7:cloud', 'glm-5.2:cloud'],
  ['kimi-k2.5:cloud', 'kimi-k2.6:cloud'],
  ['kimi-k2-thinking:cloud', 'kimi-k2.6:cloud'],
  ['minimax-m2.5:cloud', 'minimax-m3:cloud'],
  ['minimax-m2:cloud', 'minimax-m3:cloud'],
]);

/** Shown when the lists cannot be loaded, and first when they can. */
const WELL_KNOWN: readonly ProviderModelInfo[] = [
  { id: 'deepseek-v4.1-flash:cloud', label: 'DeepSeek V4.1 Flash (Cloud)', provider: 'ollama', category: 'default' },
  { id: 'glm-5.3-flash:cloud', label: 'GLM-5.3 Flash (Cloud)', provider: 'ollama', category: 'fast' },
  { id: 'glm-5.4:cloud', label: 'GLM-5.4 (Cloud)', provider: 'ollama', category: 'strong' },
  { id: 'kimi-k3:cloud', label: 'Kimi K3 (Cloud)', provider: 'ollama', category: 'strong' },
  { id: 'gemma4:31b-cloud', label: 'Gemma 4 31B (Cloud)', provider: 'ollama', category: 'fast' },
];

const USUAL_PATIENCE_MS = 90_000;
/** Between two pieces of an answer. Before the first one a model may think as long as it is given. */
const SILENCE_MS = 60_000;
const AT_ONCE = 6;
const ANSWER_TOKENS = 8_192;
/** A model on this computer is loaded anew for every other size, so there are few. */
const CONTEXTS = [8_192, 16_384, 32_768, 65_536, 131_072] as const;

const isCloudModel = (model: string): boolean => /[:-]cloud$/i.test(model);

/** The model that answers to this name today. */
export function activeOllamaModel(name: string): string {
  let model = name.trim() || DEFAULT_OLLAMA_MODEL;
  for (let steps = 0; steps < ENDED.size && ENDED.has(model.toLowerCase()); steps++) model = ENDED.get(model.toLowerCase())!;
  return model;
}

/** "old-model was retired. Try new-model:cloud." */
export function namedInstead(answer: string): string | null {
  const named = /\btry\s+`?([a-z0-9._:/-]+)/i.exec(answer)?.[1]?.replace(/[.,:;]+$/, '');
  return named && !ENDED.has(named.toLowerCase()) ? named : null;
}

class Refused extends Error {
  readonly status: number;
  readonly answer: string;

  constructor(status: number, answer: string) {
    super(`Ollama API error ${status}: ${answer}`);
    this.status = status;
    this.answer = answer;
  }
}

/** Ollama cuts off what does not fit, without a word. In the cloud every model has all the room it can use. */
export function contextFor(model: string, request: Pick<LLMRequest, 'messages' | 'maxTokens'>): number | undefined {
  if (isCloudModel(model)) return undefined;
  const text = request.messages.map((m) => m.content).join('');
  const wide = text.replace(/[\x20-\x7e\s]/g, '').length;
  const needed = (text.length - wide) / 3 + 1.3 * wide + (request.maxTokens ?? 2_048);
  return CONTEXTS.find((size) => size >= needed) ?? CONTEXTS.at(-1);
}

/** Some models put everything into what they think. */
const jsonIn = (thought: string) => thought.slice(thought.indexOf('{'), thought.lastIndexOf('}') + 1);

export class OllamaProvider implements LLMProvider {
  readonly name = 'Ollama';
  readonly providerId: LLMProviderType = 'ollama';
  private baseUrl: string;
  private readonly line = new AsyncSemaphore(AT_ONCE);
  private list: { at: number; models: ProviderModelInfo[] } | null = null;

  constructor(options?: { baseUrl?: string }) {
    this.baseUrl = '';
    this.setBaseUrl(options?.baseUrl ?? config.ollama.baseUrl);
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  setBaseUrl(url: string): void {
    this.baseUrl = url.trim().replace(/\/+$/, '');
    this.list = null;
  }

  private getDefaultModel(): string {
    return activeOllamaModel(process.env['OLLAMA_MODEL_DEFAULT'] ?? config.ollama.modelDefault);
  }

  async isAvailable(): Promise<boolean> {
    return (await this.getStatus()).connected;
  }

  /** "Running" is not enough: the chosen model must be there, and a cloud model also needs an ollama.com account. */
  async getStatus(chosen?: string): Promise<ProviderStatus> {
    const model = activeOllamaModel(chosen?.trim() || this.getDefaultModel());
    const base = {
      id: 'ollama' as const,
      label: this.name,
      authKind: 'local' as const,
      defaultModel: model,
      maskedHint: maskSecret(process.env['OLLAMA_API_KEY'] ?? ''),
      accountLabel: null,
      loginCommand: 'ollama signin',
      baseUrl: this.baseUrl,
      helpUrl: 'https://ollama.com/download',
    };
    const notReady = (state: ProviderStatus['state'], detail: string, configured = true): ProviderStatus => ({ ...base, state, connected: false, configured, detail });
    const needsAccount = () => notReady('signed_out', 'Cloud models need an ollama.com account. Run `ollama signin`');

    let here = 0;
    try {
      const res = await fetch(`${this.baseUrl}/api/tags`, { signal: AbortSignal.timeout(5_000) });
      if (!res.ok) return notReady('unknown', `Ollama answered HTTP ${res.status}`);
      here = ((await res.json()) as { models?: unknown[] }).models?.length ?? 0;
    } catch (err) {
      if (err instanceof Error && /timeout/i.test(`${err.name} ${err.message}`)) return notReady('unknown', 'Ollama did not answer in time');
      const onThisComputer = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(this.baseUrl);
      if (onThisComputer && !findCliBinary('ollama')) return notReady('not_installed', 'Ollama is not installed on this computer', false);
      return notReady('offline', `Ollama is not running at ${this.baseUrl}`);
    }

    const cloud = isCloudModel(model);
    if (cloud && (await this.isSignedInToCloud()) === false) return needsAccount();
    try {
      const { status, ok } = await this.post('/api/show', { model }, AbortSignal.timeout(10_000));
      if (status === 404 || status === 410) return notReady('no_model', `The model ${model} is not available`);
      if (status === 401 || status === 403) return needsAccount();
      if (!ok) return notReady('unknown', `Ollama answered HTTP ${status} for ${model}`);
    } catch {
      return notReady('unknown', `Ollama did not answer about ${model} in time`);
    }
    const label = cloud ? 'Ollama cloud' : `${here} model${here === 1 ? '' : 's'} on this computer`;
    return { ...base, state: 'ready', connected: true, configured: true, accountLabel: label, detail: `Running (${label})` };
  }

  private post(path: string, body: unknown, signal: AbortSignal): Promise<Response> {
    return fetch(`${this.baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  }

  /** null = this Ollama is too old to say. */
  private async isSignedInToCloud(): Promise<boolean | null> {
    try {
      const { ok, status } = await fetch(`${this.baseUrl}/api/me`, { method: 'POST', signal: AbortSignal.timeout(10_000) });
      return ok ? true : status === 401 || status === 403 ? false : null;
    } catch {
      return null;
    }
  }

  /** What is on this computer, and what the cloud has today. */
  async listModels(): Promise<ProviderModelInfo[]> {
    if (this.list && Date.now() - this.list.at < LIST_KEPT_MS) return this.list.models;
    const names = async (url: string) => {
      const res = await fetch(url, { signal: AbortSignal.timeout(5_000) });
      const { models = [] } = (await res.json()) as { models?: Array<{ name: string; capabilities?: string[] }> };
      return models.filter((m) => m.name && (!m.capabilities || m.capabilities.includes('completion'))).map((m) => m.name);
    };
    const here = await names(`${this.baseUrl}/api/tags`).catch(() => null);
    // Without an Ollama on this computer nobody asks for the list of the cloud.
    const cloud = here && (await names(CLOUD_LIST).catch(() => null));
    if (!here || !cloud) return [...WELL_KNOWN.filter((m) => !here?.includes(m.id)), ...(here ?? []).map(infoOf)];
    const all = new Set([...cloud.map((name) => (name.includes(':') ? `${name}-cloud` : `${name}:cloud`)), ...here]);
    const first = WELL_KNOWN.filter((m) => all.delete(m.id));
    this.list = { at: Date.now(), models: [...first, ...[...all].map(infoOf)] };
    return this.list.models;
  }

  /** Only for a cloud model: one of this computer is missing because its owner has removed it. */
  async lacks(model: string): Promise<boolean> {
    return isCloudModel(model) && (await this.getStatus(model)).state === 'no_model';
  }

  async chat(request: LLMRequest): Promise<LLMResponse> {
    const began = performance.now();
    const patience = request.timeoutMs ?? USUAL_PATIENCE_MS;
    const signal = AbortSignal.timeout(patience);
    try {
      const answer = await this.line.run(() => this.ask(request, activeOllamaModel(request.model ?? this.getDefaultModel()), signal), signal);
      return { ...answer, provider: 'ollama', latencyMs: Math.round(performance.now() - began) };
    } catch (err) {
      throw signal.aborted ? new Error(`Ollama timed out after ${Math.round(patience / 1000)} seconds`, { cause: err }) : err;
    }
  }

  /** Once more when the line was cut or Ollama was busy; a refusal stays a refusal. */
  private async ask(request: LLMRequest, chosen: string, signal: AbortSignal): Promise<{ content: string; model: string }> {
    let model = chosen;
    for (let left = 2; ; left--) {
      try {
        return await this.once(request, model, signal);
      } catch (err) {
        if (left === 0 || signal.aborted) throw err;
        if (err instanceof Refused && err.status < 500 && err.status !== 429) {
          const instead = err.status === 404 || err.status === 410 ? namedInstead(err.answer) : null;
          if (!instead || instead === model) throw err;
          log.warn(`Ollama has ended the model ${model} and names ${instead}: from now on that one answers`);
          ENDED.set(model.toLowerCase(), instead);
          model = instead;
          continue;
        }
        log.warn(`Ollama is asked once more: ${err instanceof Error ? err.message : String(err)}`);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    }
  }

  private async once(request: LLMRequest, model: string, signal: AbortSignal): Promise<{ content: string; model: string }> {
    const silence = new AbortController();
    const res = await this.post(
      '/api/chat',
      {
        model,
        messages: request.messages.map(({ role, content }) => ({ role, content })),
        think: false,
        ...((request.responseFormat ?? 'json') === 'json' && { format: 'json' }),
        options: { temperature: request.temperature, num_ctx: contextFor(model, request), num_predict: request.maxTokens ?? ANSWER_TOKENS },
        stream: true,
      },
      AbortSignal.any([signal, silence.signal]),
    );
    if (!res.ok || !res.body) throw new Refused(res.status, (await res.text().catch(() => '')).slice(0, 1_000));

    let content = '';
    let thought = '';
    let answeredBy = model;
    const take = (line: string) => {
      if (!line.trim()) return;
      const piece = JSON.parse(line) as { model?: string; message?: { content?: string; thinking?: string }; done_reason?: string; error?: string };
      if (piece.error) throw new Refused(500, piece.error);
      content += piece.message?.content ?? '';
      thought += piece.message?.thinking ?? '';
      answeredBy = piece.model ?? answeredBy;
      if (piece.done_reason === 'length') log.warn(`${model} was cut off in the middle of its answer`);
    };
    const quiet = () => silence.abort(new Error(`Ollama fell silent for ${SILENCE_MS / 1000} seconds`));
    let timer = setTimeout(quiet, request.streamIdleTimeoutMs ?? SILENCE_MS);
    try {
      const decoder = new TextDecoder();
      let rest = '';
      for await (const bytes of res.body) {
        clearTimeout(timer);
        timer = setTimeout(quiet, request.streamIdleTimeoutMs ?? SILENCE_MS);
        const lines = (rest + decoder.decode(bytes, { stream: true })).split('\n');
        rest = lines.pop() ?? '';
        lines.forEach(take);
      }
      take(rest + decoder.decode());
    } finally {
      clearTimeout(timer);
    }
    const answer = content.trim() ? content : jsonIn(thought);
    if (!answer) throw new Error('Ollama sent an empty answer');
    return { content: answer, model: answeredBy };
  }
}

const infoOf = (id: string): ProviderModelInfo => ({ id, label: id.replace(/[:-]cloud$/, ' (Cloud)'), provider: 'ollama', category: /flash|mini|small/.test(id) ? 'fast' : 'default' });
