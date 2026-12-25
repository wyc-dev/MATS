// ─── Ollama Provider ───
// Local Ollama integration as backup LLM provider

import { config } from '../config/index.ts';
import { rootLogger } from '../observability/logger.ts';
import { findCliBinary } from './cli-path.ts';
import type {
  LLMProvider,
  LLMProviderType,
  LLMRequest,
  LLMResponse,
  ProviderModelInfo,
  ProviderStatus,
} from './provider.ts';
import { maskSecret } from './provider-store.ts';

export const DEFAULT_OLLAMA_MODEL = 'glm-5.3-flash:cloud';

export const RETIRED_OLLAMA_MODELS: Readonly<Record<string, string>> = {
  'deepseek-v4-flash:0731-cloud': 'glm-5.3-flash:cloud',
  'deepseek-v4-flash:0731': 'glm-5.3-flash:cloud',
  'qwen3.5:397b-cloud': 'glm-5.3-flash:cloud',
  'qwen3.5:397b': 'glm-5.3-flash:cloud',
  'kimi-k2.5:cloud': 'kimi-k2.6:cloud',
  'kimi-k2.5': 'kimi-k2.6:cloud',
  'glm-5:cloud': 'glm-5.3-flash:cloud',
  'glm-5': 'glm-5.3-flash:cloud',
};

export function resolveActiveOllamaModel(model: string): { model: string; migratedFrom?: string } {
  const trimmed = (model ?? '').trim();
  if (!trimmed) return { model: DEFAULT_OLLAMA_MODEL };
  const replacement = RETIRED_OLLAMA_MODELS[trimmed.toLowerCase()];
  if (replacement) {
    return { model: replacement, migratedFrom: trimmed };
  }
  return { model: trimmed };
}

export function parseSuggestedReplacementModel(errorBody: string): string | null {
  const match = errorBody.match(/Try\s+([a-zA-Z0-9._:/-]+)/i);
  const candidate = match?.[1]?.replace(/[.,:;]+$/, '').trim();
  if (!candidate) return null;
  if (RETIRED_OLLAMA_MODELS[candidate.toLowerCase()]) return null;
  return candidate;
}

class OllamaHttpError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(status: number, body: string) {
    super(`Ollama API error ${status}: ${body}`);
    this.name = 'OllamaHttpError';
    this.status = status;
    this.body = body;
  }
}

export const OLLAMA_CURATED_MODELS: readonly ProviderModelInfo[] = [
  { id: 'glm-5.3-flash:cloud', label: 'GLM-5.3 Flash (Cloud)', provider: 'ollama', category: 'fast' },
  { id: 'kimi-k2.6:cloud', label: 'Kimi K2.6 (Cloud)', provider: 'ollama', category: 'default' },
  { id: 'glm-5.2:cloud', label: 'GLM-5.2 (Cloud)', provider: 'ollama', category: 'default' },
  { id: 'deepseek-v4-pro:cloud', label: 'DeepSeek V4 Pro (Cloud)', provider: 'ollama', category: 'strong' },
  { id: 'gemma4:31b-cloud', label: 'Gemma 4 31B (Cloud)', provider: 'ollama', category: 'fast' },
  { id: 'qwen3-coder:30b', label: 'Qwen 3 Coder 30B', provider: 'ollama', category: 'fast' },
];

const log = rootLogger;

const STREAM_IDLE_TIMEOUT_MS = 30_000;

// v2.0.77: Model-aware context window (num_ctx) sent to Ollama.
// Ollama allocates this many tokens of KV cache per request. Setting it too
// low truncates the prompt; too high wastes memory on small models. Map each
// model to its documented max context so cloud models get their full window.
//
// Reference (as of 2026-06):
//   glm-5.2:cloud       → 1,048,576 (1M)  ← user requested full 1M
//   kimi-k2.6/k2.5      → 262,144   (256K)
//   qwen3.5:397b        → 262,144   (256K)
//   qwen3-coder:30b     → 262,144   (256K)
//   glm-5:cloud         → 131,072   (128K)
//   deepseek-v4-flash/pro → 131,072 (128K)
//   gemma4:31b-cloud    → 131,072   (128K)
//   local/small models  → 8,192     (conservative)
//   unknown             → 262,144   (assume cloud-capable default)
const MODEL_NUM_CTX: Record<string, number> = {
  'glm-5.3-flash:cloud': 262_144,
  'glm-5.2:cloud': 1_048_576,
  'glm-5:cloud': 131_072,
  'kimi-k2.6:cloud': 262_144,
  'kimi-k2.5:cloud': 262_144,
  'qwen3.5:397b-cloud': 262_144,
  'qwen3-coder:30b': 262_144,
  'deepseek-v4-flash:0731-cloud': 131_072,
  'deepseek-v4-flash:cloud': 131_072,
  'deepseek-v4-pro:cloud': 131_072,
  'gemma4:31b-cloud': 131_072,
};

/** Resolve the num_ctx (context window) for a given model. */
function getNumCtxForModel(model: string): number {
  // Exact match against the known map.
  if (MODEL_NUM_CTX[model]) return MODEL_NUM_CTX[model];
  // Heuristic: cloud models (':cloud' suffix) are server-side and memory-rich —
  // default to 256k so context isn't the bottleneck.
  if (model.includes(':cloud')) return 262_144;
  // Local models (no :cloud) run on the user's GPU — keep 8192 to avoid OOM.
  return 8_192;
}

interface OllamaMessage {
  role: string;
  content: string;
  /** Cloud models (glm-5.3-flash:cloud, kimi-k2.6:cloud) put reasoning here */
  thinking?: string;
  /** Some cloud variants use response instead of content */
  response?: string;
}

interface OllamaChatResponse {
  model: string;
  created_at: string;
  message: OllamaMessage;
  done: boolean;
  total_duration?: number;
  prompt_eval_count?: number;
  eval_count?: number;
}

export class OllamaProvider implements LLMProvider {
  readonly name = 'Ollama';
  readonly providerId: LLMProviderType = 'ollama';
  private baseUrl: string;
  private readonly defaultModel: string;
  private available = false;
  private retiredModelRemap = new Map<string, string>();
  private warnedMigrations = new Set<string>();
  /** Track active connections to avoid ephemeral port exhaustion.
   *  v2.0.20: raised from 2 to 4 — with 8 agents thinking in parallel (staggered),
   *  2 slots caused chronic 'slot acquisition timed out' errors whenever two
   *  requests ran long. Ollama's local HTTP server handles 4 concurrent
   *  requests comfortably on typical hardware.
   *  v2.0.770: raised from 4 to 6 — SE (System Engineer) now runs on every loss
   *  and competes with the 8 trading agents for slots. 6 slots gives enough
   *  headroom for SE + 4-5 agents to run concurrently without slot starvation. */
  /** Per-request slot map keyed by opaque symbol token so out-of-order completions
   *  never pop another active request's timestamp. */
  private activeSlots = new Map<symbol, number>();
  private readonly maxConcurrentRequests = 6;

  // ── Circuit breaker ──
  // When Ollama repeatedly times out (e.g. during HL WS reconnect storms that
  // starve the local event loop, or when the local Ollama daemon is overloaded),
  // we trip the breaker so subsequent calls fail-fast instead of each waiting
  // the full 120s. This keeps HACP cycles responsive and lets the caller
  // degrade gracefully to HOLD.
  private consecutiveFailures = 0;
  private breakerOpenedAt = 0;
  /** Number of consecutive failures before the breaker opens (fail-fast). */
  private static readonly BREAKER_THRESHOLD = 3;
  /** How long the breaker stays open before allowing a half-open probe. */
  private static readonly BREAKER_OPEN_MS = 30_000;
  /** Max time to wait for a concurrency slot before failing fast.
   *  v2.0.20: reduced from 15s to 8s — with 4 slots now available, an 8s wait
   *  is enough headroom; failing faster lets the HACP deadline race degrade
   *  the agent to HOLD instead of piling up waiting requests. */
  private static readonly SLOT_ACQUIRE_TIMEOUT_MS = 8_000;

  constructor(options?: { baseUrl?: string }) {
    this.baseUrl = (options?.baseUrl ?? config.ollama.baseUrl).trim().replace(/\/+$/, '');
    this.defaultModel = resolveActiveOllamaModel(config.ollama.modelDefault).model;
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  setBaseUrl(url: string): void {
    this.baseUrl = url.trim().replace(/\/+$/, '');
  }

  getDefaultModel(): string {
    const raw = (process.env['OLLAMA_MODEL_DEFAULT'] ?? this.defaultModel).trim();
    return resolveActiveOllamaModel(raw || DEFAULT_OLLAMA_MODEL).model;
  }

  /**
   * "Running" is not enough: the chosen model must be there, and a cloud model
   * also needs an ollama.com account.
   */
  async getStatus(chosenModel?: string): Promise<ProviderStatus> {
    const model = resolveActiveOllamaModel(chosenModel?.trim() || this.getDefaultModel()).model;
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
    const notReady = (state: ProviderStatus['state'], detail: string, configured = true): ProviderStatus => ({
      ...base,
      state,
      connected: false,
      configured,
      detail,
    });

    let localModels = 0;
    try {
      const res = await fetch(`${this.baseUrl}/api/tags`, { signal: AbortSignal.timeout(5_000) });
      if (!res.ok) return notReady('unknown', `Ollama answered HTTP ${res.status}`);
      const data = (await res.json()) as { models?: unknown[] };
      localModels = data.models?.length ?? 0;
      this.available = true;
    } catch (err) {
      this.available = false;
      const slow = err instanceof Error && /timeout/i.test(`${err.name} ${err.message}`);
      if (slow) return notReady('unknown', 'Ollama did not answer in time');
      const onThisComputer = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(this.baseUrl);
      if (onThisComputer && !findCliBinary('ollama')) {
        return notReady('not_installed', 'Ollama is not installed on this computer', false);
      }
      return notReady('offline', `Ollama is not running at ${this.baseUrl}`);
    }

    const isCloud = /[:-]cloud$/i.test(model);
    if (isCloud) {
      const signedIn = await this.isSignedInToCloud();
      if (signedIn === false) return notReady('signed_out', 'Cloud models need an ollama.com account. Run `ollama signin`');
    }

    try {
      const res = await fetch(`${this.baseUrl}/api/show`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 404 || res.status === 410) return notReady('no_model', `The model ${model} is not available`);
      if (res.status === 401 || res.status === 403) return notReady('signed_out', 'Cloud models need an ollama.com account. Run `ollama signin`');
      if (!res.ok) return notReady('unknown', `Ollama answered HTTP ${res.status} for ${model}`);
    } catch {
      return notReady('unknown', `Ollama did not answer about ${model} in time`);
    }

    const label = isCloud ? 'Ollama cloud' : `${localModels} model${localModels === 1 ? '' : 's'} on this computer`;
    return { ...base, state: 'ready', connected: true, configured: true, accountLabel: label, detail: `Running (${label})` };
  }

  /** null = this Ollama is too old to say. */
  private async isSignedInToCloud(): Promise<boolean | null> {
    try {
      const res = await fetch(`${this.baseUrl}/api/me`, { method: 'POST', signal: AbortSignal.timeout(10_000) });
      if (res.ok) return true;
      if (res.status === 401 || res.status === 403) return false;
      return null;
    } catch {
      return null;
    }
  }

  async listModels(): Promise<ProviderModelInfo[]> {
    const merged = new Map<string, ProviderModelInfo>();
    for (const m of OLLAMA_CURATED_MODELS) merged.set(m.id, m);
    try {
      const res = await fetch(`${this.baseUrl}/api/tags`, { signal: AbortSignal.timeout(3000) });
      if (res.ok) {
        const data = (await res.json()) as { models?: Array<{ name: string }> };
        for (const entry of data.models ?? []) {
          const name = entry.name;
          if (!name || merged.has(name)) continue;
          merged.set(name, {
            id: name,
            label: name.replace(/:cloud$/, ' (Cloud)'),
            provider: 'ollama',
            category: 'default',
          });
        }
      }
    } catch {
      // Keep curated fallback list
    }
    return Array.from(merged.values());
  }

  /** True when the circuit breaker is open (fail-fast mode). */
  private isBreakerOpen(): boolean {
    if (this.consecutiveFailures < OllamaProvider.BREAKER_THRESHOLD) return false;
    const elapsed = Date.now() - this.breakerOpenedAt;
    if (elapsed >= OllamaProvider.BREAKER_OPEN_MS) {
      // Half-open: allow one probe through to test recovery
      log.info(`Ollama circuit breaker half-open after ${elapsed}ms — probing`);
      return false;
    }
    return true;
  }

  private recordSuccess(): void {
    if (this.consecutiveFailures > 0) {
      log.info(`Ollama circuit breaker closed — recovered after ${this.consecutiveFailures} failures`);
    }
    this.consecutiveFailures = 0;
    this.breakerOpenedAt = 0;
  }

  private recordFailure(): void {
    this.consecutiveFailures++;
    if (this.consecutiveFailures === OllamaProvider.BREAKER_THRESHOLD) {
      this.breakerOpenedAt = Date.now();
      log.warn(`Ollama circuit breaker OPENED after ${this.consecutiveFailures} consecutive failures — fail-fast for ${OllamaProvider.BREAKER_OPEN_MS}ms`);
    }
  }

  /** Wait until we're under the concurrent request limit, or fail fast after
   *  SLOT_ACQUIRE_TIMEOUT_MS. This prevents unbounded busy-wait when all slots
   *  are occupied by slow/timed-out requests.
   *  v2.0.20: before waiting, reclaim any slots held by requests that have
   *  exceeded their own timeout + a grace buffer — this guards against slot
   *  leaks where a fetch hung without the AbortController firing (rare but
   *  possible on network stalls), which would permanently occupy a slot. */
  private async acquireSlot(): Promise<symbol> {
    this.reclaimLeakedSlots();

    const deadline = Date.now() + OllamaProvider.SLOT_ACQUIRE_TIMEOUT_MS;
    while (this.activeSlots.size >= this.maxConcurrentRequests) {
      if (Date.now() >= deadline) {
        throw new Error(`Ollama slot acquisition timed out after ${OllamaProvider.SLOT_ACQUIRE_TIMEOUT_MS}ms (all ${this.maxConcurrentRequests} slots busy)`);
      }
      await new Promise(r => setTimeout(r, 500 + Math.random() * 500));
      this.reclaimLeakedSlots();
    }
    const token = Symbol('ollama-slot');
    this.activeSlots.set(token, Date.now());
    return token;
  }

  /** A slot held longer than this is considered leaked and reclaimed. */
  private static readonly SLOT_LEAK_MS = 90_000; // 90s (45s timeout + 45s grace)

  private reclaimLeakedSlots(): void {
    const now = Date.now();
    let reclaimed = 0;
    for (const [token, startedAt] of this.activeSlots) {
      if ((now - startedAt) > OllamaProvider.SLOT_LEAK_MS) {
        this.activeSlots.delete(token);
        reclaimed++;
      }
    }
    if (reclaimed > 0) {
      log.warn(`Ollama reclaimed ${reclaimed} leaked slot(s) (held > ${OllamaProvider.SLOT_LEAK_MS}ms)`);
    }
  }

  private releaseSlot(token: symbol): void {
    this.activeSlots.delete(token);
  }

  async isAvailable(): Promise<boolean> {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);

      const response = await fetch(`${this.baseUrl}/api/tags`, {
        signal: controller.signal,
      });

      clearTimeout(timeout);
      this.available = response.ok;
      return this.available;
    } catch {
      this.available = false;
      log.warn('Ollama is not available locally. Will not use as backup.');
      return false;
    }
  }

  /**
   * v2.0.870-P18-attack2 (G3): 單一 request-body 構造器。
   * 主路徑同 503 fallback 共用——根治病史:「兩份 body 各自腐爛」
   * (fallback 曾漏 `num_predict` → 平台預設(128/2048)喺停運窗口批量截斷 JSON;
   *  亦漏 `think: false` → thinking model 細 budget 回吐空 content)。
   */
  private buildChatRequestBody(request: LLMRequest, model: string): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model,
      messages: request.messages.map((m) => ({ role: m.role, content: m.content })),
      think: false,
      options: {
        temperature: request.temperature,
        num_ctx: getNumCtxForModel(model),
        num_predict: Math.max(1, Math.floor(request.maxTokens ?? 8192)),
      },
      stream: Boolean(request.stream),
    };
    // Only request JSON mode when caller expects JSON; prose debates pass responseFormat: 'text'.
    if ((request.responseFormat ?? 'json') === 'json') {
      body['format'] = 'json';
    }
    return body;
  }

  private async readStreamedResponse(
    response: Response,
    controller: AbortController,
    idleTimeoutMs: number,
  ): Promise<Record<string, unknown>> {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let thinking = '';
    let model = '';
    let doneReason: unknown = true;
    let promptEvalCount: number | undefined;
    let evalCount: number | undefined;

    let idleTimer = setTimeout(() => controller.abort(), idleTimeoutMs);
    const bumpIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => controller.abort(), idleTimeoutMs);
    };

    const consumeLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const chunk = JSON.parse(trimmed) as Record<string, unknown>;
      if (typeof chunk['model'] === 'string') model = chunk['model'];
      const msg = chunk['message'] as Record<string, unknown> | undefined;
      if (typeof msg?.['content'] === 'string') content += msg['content'];
      if (typeof msg?.['thinking'] === 'string') thinking += msg['thinking'];
      if (chunk['done_reason'] !== undefined) doneReason = chunk['done_reason'];
      if (typeof chunk['prompt_eval_count'] === 'number') promptEvalCount = chunk['prompt_eval_count'];
      if (typeof chunk['eval_count'] === 'number') evalCount = chunk['eval_count'];
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bumpIdle();
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) consumeLine(line);
      }
      buffer += decoder.decode();
      if (buffer.trim()) consumeLine(buffer);
    } finally {
      clearTimeout(idleTimer);
    }

    return {
      model,
      message: { role: 'assistant', content, ...(thinking ? { thinking } : {}) },
      done: true,
      done_reason: doneReason,
      ...(promptEvalCount !== undefined ? { prompt_eval_count: promptEvalCount } : {}),
      ...(evalCount !== undefined ? { eval_count: evalCount } : {}),
    };
  }

  private extractContentFromResponseData(data: Record<string, unknown>): string {
    const d = data as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    const msg = d.message as Record<string, unknown> | undefined;
    const m = msg as any; // eslint-disable-line @typescript-eslint/no-explicit-any

    let content: string = (m?.content as string) ?? '';
    if (!content) content = (m?.response as string) ?? '';
    if (!content) content = (d.response as string) ?? '';
    if (!content) {
      const thinking = (m?.thinking as string) ?? (m?.reasoning as string) ?? '';
      if (thinking) {
        const jsonStart = thinking.lastIndexOf('{');
        const jsonEnd = thinking.lastIndexOf('}');
        if (jsonStart !== -1 && jsonEnd > jsonStart) {
          content = thinking.slice(jsonStart, jsonEnd + 1);
        } else {
          const mdJsonMatch = thinking.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/);
          content = mdJsonMatch?.[1] ?? thinking;
        }
        log.warn(`Ollama content empty; extracted from thinking (${content.length} chars)`);
      }
    }
    return content;
  }

  private async tryFallbackModels(
    request: LLMRequest,
    failedModel: string,
    originalModel: string,
    fallbackModels: string[],
    startTime: number,
    reasonLabel: string,
    persistRemap: boolean,
  ): Promise<LLMResponse | null> {
    const seen = new Set<string>([failedModel]);
    for (const fallback of fallbackModels) {
      if (!fallback || seen.has(fallback)) continue;
      seen.add(fallback);
      log.warn(`Ollama model ${failedModel} ${reasonLabel} — trying fallback ${fallback}`);
      const fbController = new AbortController();
      const timeoutMs = request.timeoutMs ?? 30_000;
      const idleTimeoutMs = request.streamIdleTimeoutMs ?? STREAM_IDLE_TIMEOUT_MS;
      const fbTimeout = setTimeout(() => fbController.abort(), timeoutMs);
      try {
        const fallbackBody = this.buildChatRequestBody(request, fallback);
        const fbResponse = await fetch(`${this.baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(fallbackBody),
          signal: fbController.signal,
        });
        clearTimeout(fbTimeout);
        if (!fbResponse.ok) {
          const fbError = await fbResponse.text().catch(() => 'unknown');
          log.warn(`Fallback model ${fallback} also failed: ${fbResponse.status} ${fbError.slice(0, 120)}`);
          continue;
        }
        const fbData = (request.stream && fbResponse.body
          ? await this.readStreamedResponse(fbResponse, fbController, idleTimeoutMs)
          : await fbResponse.json()) as Record<string, unknown>;
        const fbContent = this.extractContentFromResponseData(fbData);
        if (!fbContent) {
          log.warn(`Fallback model ${fallback} returned empty content (done_reason=${String(fbData['done_reason'] ?? '?')}) — trying next`);
          continue;
        }
        if (persistRemap) {
          this.retiredModelRemap.set(originalModel, fallback);
          this.retiredModelRemap.set(failedModel, fallback);
          log.warn(`⚠️ Ollama model ${originalModel} unavailable (${reasonLabel}) — auto-switched to ${fallback}`);
        } else {
          log.info(`✅ Fallback model ${fallback} succeeded after ${originalModel} was overloaded`);
        }
        this.recordSuccess();
        const fbAny = fbData as any; // eslint-disable-line @typescript-eslint/no-explicit-any
        return {
          content: fbContent,
          model: (fbAny.model as string) ?? fallback,
          usage: fbAny.prompt_eval_count != null
            ? {
                promptTokens: fbAny.prompt_eval_count as number,
                completionTokens: (fbAny.eval_count as number) ?? 0,
                totalTokens: (fbAny.prompt_eval_count as number) + ((fbAny.eval_count as number) ?? 0),
              }
            : undefined,
          latencyMs: Math.round(performance.now() - startTime),
        };
      } catch (fbErr) {
        clearTimeout(fbTimeout);
        log.warn(`Fallback model ${fallback} failed: ${fbErr instanceof Error ? fbErr.message : String(fbErr)}`);
      }
    }
    return null;
  }

  async chat(request: LLMRequest): Promise<LLMResponse> {
    // Circuit breaker: fail fast when Ollama is in a known-bad state.
    // This prevents every agent from waiting the full 120s timeout during
    // a degraded period (e.g. HL WS reconnect storm starving the event loop,
    // or local Ollama daemon overload).
    if (this.isBreakerOpen()) {
      throw new Error(`Ollama circuit breaker open — failing fast (recovering in ${Math.max(0, OllamaProvider.BREAKER_OPEN_MS - (Date.now() - this.breakerOpenedAt))}ms)`);
    }

    const startTime = performance.now();
    const rawModel = (request.model ?? this.getDefaultModel()).trim() || DEFAULT_OLLAMA_MODEL;
    const cachedRemap = this.retiredModelRemap.get(rawModel);
    const resolved = cachedRemap ? { model: cachedRemap } : resolveActiveOllamaModel(rawModel);
    if (resolved.migratedFrom && !this.warnedMigrations.has(resolved.migratedFrom)) {
      this.warnedMigrations.add(resolved.migratedFrom);
      log.warn(`⚠️ Retired Ollama model "${resolved.migratedFrom}" auto-migrated to "${resolved.model}"`);
    }
    const model = resolved.model;
    const originalModel = rawModel;
    const maxRetries = 2;
    const FALLBACK_MODELS = ['glm-5.3-flash:cloud', 'kimi-k2.6:cloud', 'glm-5.2:cloud', 'gemma4:31b-cloud'];

    // Acquire concurrency slot to avoid ephemeral port exhaustion.
    const slotToken = await this.acquireSlot();

    try {
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const body = this.buildChatRequestBody(request, model);

        log.debug(`Ollama chat: model=${model} fmt=${request.responseFormat ?? 'json'} stream=${Boolean(request.stream)} think=false temp=${request.temperature}`);

        const controller = new AbortController();
        const timeoutMs = request.timeoutMs ?? 30_000;
        const idleTimeoutMs = request.streamIdleTimeoutMs ?? STREAM_IDLE_TIMEOUT_MS;
        const timeout = setTimeout(() => controller.abort(), timeoutMs);

        try {
          if (attempt > 0) {
            // Add jitter to retry backoff to avoid thundering herd
            const jitter = Math.random() * 2000;
            log.info(`Retrying Ollama request (attempt ${attempt}/${maxRetries})...`);
            await new Promise(r => setTimeout(r, 1000 * attempt + jitter));
          }

          const response = await fetch(`${this.baseUrl}/api/chat`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
            signal: controller.signal,
          });

          clearTimeout(timeout);

          if (!response.ok) {
            const errorText = await response.text().catch(() => 'unknown');
            throw new OllamaHttpError(response.status, errorText);
          }

          const data = (request.stream && response.body
            ? await this.readStreamedResponse(response, controller, idleTimeoutMs)
            : await response.json()) as Record<string, unknown>;
          const latencyMs = Math.round(performance.now() - startTime);

          // ── Content extraction ──
          // With think:false, cloud models output JSON directly in message.content.
          // Fallback to thinking/reasoning only if content is empty.
          const d = data as any; // eslint-disable-line @typescript-eslint/no-explicit-any
          const msg = d.message as Record<string, unknown> | undefined;
          const content = this.extractContentFromResponseData(data);

          if (!content) {
            log.warn('Ollama returned empty content; raw keys: ' + Object.keys(data).join(', '));
            log.warn('  Message keys: ' + Object.keys(msg ?? {}).join(', '));
          }

          // Check for truncation
          const doneReason = d.done_reason ?? d.done ?? true;
          if (content && (doneReason === 'length' || doneReason === 'max_tokens')) {
            log.warn(`Ollama response truncated (done_reason=${doneReason}). Consider increasing maxTokens.`);
          }

          if (!content && attempt < maxRetries) {
            log.warn('Empty response, will retry...');
            continue;
          }

          if (!content) {
            throw new Error('Empty response from Ollama');
          }

          // Successful response — reset the circuit breaker.
          this.recordSuccess();
          return {
            content,
            model: (d.model as string) ?? 'unknown',
            usage: d.prompt_eval_count != null
              ? {
                  promptTokens: d.prompt_eval_count as number,
                  completionTokens: (d.eval_count as number) ?? 0,
                  totalTokens: (d.prompt_eval_count as number) + ((d.eval_count as number) ?? 0),
                }
              : undefined,
            latencyMs,
          };
        } catch (err) {
          clearTimeout(timeout);
          if (err instanceof DOMException && err.name === 'AbortError') {
            this.recordFailure();
            throw new Error(`Ollama request timed out after ${timeoutMs}ms`);
          }
          // Fail fast on permanent client/auth errors (never retry)
          if (err instanceof OllamaHttpError && (err.status === 400 || err.status === 401 || err.status === 403)) {
            throw err;
          }
          // Retired (410) or missing (404) model: do NOT retry the dead model — try fallbacks once
          if (err instanceof OllamaHttpError && (err.status === 410 || err.status === 404)) {
            const suggested = parseSuggestedReplacementModel(err.body);
            const candidates = suggested ? [suggested, ...FALLBACK_MODELS] : [...FALLBACK_MODELS];
            const fbResult = await this.tryFallbackModels(
              request,
              model,
              originalModel,
              candidates,
              startTime,
              `HTTP ${err.status}`,
              true,
            );
            if (fbResult) return fbResult;
            this.recordFailure();
            throw err;
          }
          if (attempt >= maxRetries) {
            const is503 = err instanceof Error && err.message.includes('503');
            if (is503) {
              const fbResult = await this.tryFallbackModels(
                request,
                model,
                originalModel,
                FALLBACK_MODELS,
                startTime,
                'overloaded (503)',
                false,
              );
              if (fbResult) return fbResult;
            }
            this.recordFailure();
            throw err;
          }
          log.warn(`Ollama request failed on attempt ${attempt}, will retry: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } finally {
      this.releaseSlot(slotToken);
    }

    this.recordFailure();
    throw new Error('Empty response from Ollama after retries');
  }
}