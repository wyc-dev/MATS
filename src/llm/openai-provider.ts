// ─── OpenAI API Provider ───
// Supports official OpenAI REST API and compatible endpoints (baseUrl configurable).

import { config } from '../config/index.ts';
import { checkKeyByListingModels, type KeyCheckResult } from './provider-health.ts';
import { maskSecret } from './provider-store.ts';
import type {
  LLMProvider,
  LLMProviderType,
  LLMRequest,
  LLMResponse,
  ProviderModelInfo,
  ProviderStatus,
} from './provider.ts';

const DEFAULT_MODEL = 'gpt-6-luna';

/** Shown until a key gives us the live list. */
export const OPENAI_CURATED_MODELS: readonly ProviderModelInfo[] = [
  { id: 'gpt-6-luna', label: 'GPT-6 Luna', provider: 'openai', category: 'fast' },
  { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', provider: 'openai', category: 'default' },
  { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', provider: 'openai', category: 'strong' },
  { id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', provider: 'openai', category: 'fast' },
];

const MODEL_CACHE_TTL_MS = 10 * 60_000;

/** Models that refuse `temperature` and want `max_completion_tokens`. */
function isReasoningModel(model: string): boolean {
  return /^(?:o\d|gpt-(?:[6-9]|\d{2}))(?:[-.]|$)/i.test(model);
}

function isLegacyReasoningModel(model: string): boolean {
  return /^o\d/i.test(model);
}

/** Room for the thinking, which counts towards the limit. */
const THINKING_HEADROOM_TOKENS = 8_192;

const TEXT_MODEL_RE = /^(?:gpt-|o\d|codex)/i;
const NOT_A_TEXT_MODEL_RE = /image|audio|realtime|transcribe|tts|search|embedding|moderation|instruct/i;

function inferCategory(id: string): ProviderModelInfo['category'] {
  if (/mini|nano|luna/i.test(id)) return 'fast';
  if (/astra|pro\b|^o\d/i.test(id)) return 'strong';
  return 'default';
}

export class OpenAIProvider implements LLMProvider {
  readonly name = 'OpenAI API';
  readonly providerId: LLMProviderType = 'openai';
  private baseUrlOverride?: string;
  private modelCache: { key: string; models: ProviderModelInfo[]; ts: number } | null = null;
  /** Models that told us they refuse `temperature` or `max_tokens`. */
  private readonly strictModels = new Set<string>();

  constructor(options?: { baseUrl?: string }) {
    if (options?.baseUrl) this.baseUrlOverride = options.baseUrl.replace(/\/+$/, '');
  }

  getBaseUrl(): string {
    const raw = this.baseUrlOverride ?? process.env['OPENAI_BASE_URL'] ?? config.providers.openai.baseUrl;
    return raw.trim().replace(/\/+$/, '');
  }

  setBaseUrl(url: string): void {
    this.baseUrlOverride = url.trim().replace(/\/+$/, '');
    this.modelCache = null;
  }

  private getApiKey(): string {
    return (process.env['OPENAI_API_KEY'] ?? config.providers.openai.apiKey ?? '').trim();
  }

  getDefaultModel(): string {
    return (process.env['OPENAI_MODEL_DEFAULT'] ?? config.providers.openai.modelDefault).trim() || DEFAULT_MODEL;
  }

  async isAvailable(): Promise<boolean> {
    return (await this.getStatus()).connected;
  }

  async verifyKey(key: string, address?: string): Promise<KeyCheckResult> {
    const trimmed = key.trim();
    const baseUrl = address ?? this.getBaseUrl();
    const official = /(?:^|\.)openai\.com$/i.test(new URL(baseUrl).hostname);
    const result = await checkKeyByListingModels(
      `${baseUrl}/models`,
      { Authorization: `Bearer ${trimmed}` },
      official ? 'OpenAI' : new URL(baseUrl).host,
    );
    if (result.state === 'ready') {
      const data = (result.body as { data?: Array<{ id?: unknown }> }).data ?? [];
      const known = new Map(OPENAI_CURATED_MODELS.map((m) => [m.id, m]));
      const models = data
        .map((m) => m.id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0)
        // Another server with the same API may name its models as it likes.
        .filter((id) => !official || (TEXT_MODEL_RE.test(id) && !NOT_A_TEXT_MODEL_RE.test(id)))
        .map((id): ProviderModelInfo => known.get(id) ?? { id, label: id, provider: 'openai', category: inferCategory(id) });
      if (models.length > 0) this.modelCache = { key: `${baseUrl}|${trimmed}`, models, ts: Date.now() };
    }
    return result;
  }

  async getStatus(): Promise<ProviderStatus> {
    const key = this.getApiKey();
    const base = {
      id: 'openai' as const,
      label: this.name,
      authKind: 'api_key' as const,
      defaultModel: this.getDefaultModel(),
      maskedHint: maskSecret(key),
      loginCommand: null,
      baseUrl: this.getBaseUrl(),
      helpUrl: 'https://platform.openai.com/api-keys',
    };
    if (!key) {
      return { ...base, state: 'no_key', connected: false, configured: false, accountLabel: null, detail: 'OPENAI_API_KEY not configured' };
    }
    const check = await this.verifyKey(key);
    return {
      ...base,
      state: check.state,
      connected: check.state === 'ready',
      configured: true,
      accountLabel: check.state === 'ready' ? 'OpenAI API key verified' : null,
      detail: check.detail,
    };
  }

  async listModels(): Promise<ProviderModelInfo[]> {
    const key = this.getApiKey();
    if (!key) return [...OPENAI_CURATED_MODELS];
    const cacheKey = `${this.getBaseUrl()}|${key}`;
    const fresh = () =>
      this.modelCache && this.modelCache.key === cacheKey && Date.now() - this.modelCache.ts < MODEL_CACHE_TTL_MS
        ? this.modelCache.models
        : null;
    const cached = fresh();
    if (cached) return cached;
    await this.verifyKey(key);
    return fresh() ?? [...OPENAI_CURATED_MODELS];
  }

  async chat(request: LLMRequest): Promise<LLMResponse> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new Error('OpenAI API key is not configured (set OPENAI_API_KEY).');
    }

    const startTime = performance.now();
    const model = request.model?.trim() || this.getDefaultModel();
    const body: Record<string, unknown> = {
      model,
      messages: request.messages.map((m) => ({ role: m.role, content: m.content })),
    };

    const applyLimits = (strict: boolean) => {
      delete body['temperature'];
      delete body['max_tokens'];
      delete body['max_completion_tokens'];
      const limit = request.maxTokens === undefined ? undefined : Math.max(1, Math.floor(request.maxTokens));
      if (strict) {
        if (limit !== undefined) body['max_completion_tokens'] = isLegacyReasoningModel(model) ? limit : limit + THINKING_HEADROOM_TOKENS;
      } else {
        body['temperature'] = request.temperature;
        if (limit !== undefined) body['max_tokens'] = limit;
      }
    };
    applyLimits(isReasoningModel(model) || this.strictModels.has(model));

    if ((request.responseFormat ?? 'json') === 'json') {
      body['response_format'] = { type: 'json_object' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs ?? 60_000);
    try {
      const send = () =>
        fetch(`${this.getBaseUrl()}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

      let res = await send();
      if (res.status === 400 && 'temperature' in body) {
        const text = await res.text().catch(() => '');
        if (/\b(?:temperature|max_tokens)\b/.test(text)) {
          // A newer model than this file knows about: ask again the way it wants.
          this.strictModels.add(model);
          applyLimits(true);
          res = await send();
        } else {
          throw new Error(`OpenAI API error 400: ${text.slice(0, 300)}`);
        }
      }

      if (!res.ok) {
        const text = await res.text().catch(() => 'unknown');
        throw new Error(`OpenAI API error ${res.status}: ${text.slice(0, 300)}`);
      }

      const data = (await res.json()) as {
        model?: string;
        choices?: Array<{ message?: { content?: string | null } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      };
      const content = data.choices?.[0]?.message?.content ?? '';
      return {
        content,
        model: data.model ?? model,
        provider: 'openai',
        latencyMs: Math.round(performance.now() - startTime),
        usage: data.usage
          ? {
              promptTokens: data.usage.prompt_tokens ?? 0,
              completionTokens: data.usage.completion_tokens ?? 0,
              totalTokens: data.usage.total_tokens ?? 0,
            }
          : undefined,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
