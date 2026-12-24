// ─── OpenAI API Provider ───
// Supports official OpenAI REST API and compatible endpoints (baseUrl configurable).

import { config } from '../config/index.ts';
import { maskSecret } from './provider-store.ts';
import type {
  LLMProvider,
  LLMProviderType,
  LLMRequest,
  LLMResponse,
  ProviderModelInfo,
  ProviderStatus,
} from './provider.ts';

export const OPENAI_CURATED_MODELS: readonly ProviderModelInfo[] = [
  { id: 'gpt-5.4', label: 'GPT-5.4', provider: 'openai', category: 'strong' },
  { id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', provider: 'openai', category: 'fast' },
  { id: 'o3', label: 'o3 (Reasoning)', provider: 'openai', category: 'strong' },
  { id: 'o4-mini', label: 'o4-mini (Reasoning)', provider: 'openai', category: 'default' },
  { id: 'gpt-4.1', label: 'GPT-4.1', provider: 'openai', category: 'default' },
  { id: 'gpt-4.1-mini', label: 'GPT-4.1 Mini', provider: 'openai', category: 'fast' },
];

const MODEL_CACHE_TTL_MS = 60_000;

function isReasoningModel(model: string): boolean {
  return /^(?:o1|o3|o4)(?:[-.]|$)/i.test(model);
}

export class OpenAIProvider implements LLMProvider {
  readonly name = 'OpenAI API';
  readonly providerId: LLMProviderType = 'openai';
  private baseUrlOverride?: string;
  private modelCache: { models: ProviderModelInfo[]; ts: number } | null = null;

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
    return (process.env['OPENAI_MODEL_DEFAULT'] ?? config.providers.openai.modelDefault).trim() || 'gpt-5.4-mini';
  }

  async isAvailable(): Promise<boolean> {
    return this.getApiKey().length > 0;
  }

  async getStatus(): Promise<ProviderStatus> {
    const key = this.getApiKey();
    const baseUrl = this.getBaseUrl();
    if (!key) {
      return {
        id: 'openai',
        label: this.name,
        authKind: 'api_key',
        connected: false,
        configured: false,
        defaultModel: this.getDefaultModel(),
        maskedHint: null,
        accountLabel: null,
        loginCommand: null,
        baseUrl,
        detail: 'OPENAI_API_KEY not configured',
      };
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      try {
        const res = await fetch(`${baseUrl}/models`, {
          headers: { Authorization: `Bearer ${key}` },
          signal: controller.signal,
        });
        if (!res.ok) {
          return {
            id: 'openai',
            label: this.name,
            authKind: 'api_key',
            connected: false,
            configured: true,
            defaultModel: this.getDefaultModel(),
            maskedHint: maskSecret(key),
            accountLabel: null,
            loginCommand: null,
            baseUrl,
            detail: `API returned HTTP ${res.status}`,
          };
        }
        return {
          id: 'openai',
          label: this.name,
          authKind: 'api_key',
          connected: true,
          configured: true,
          defaultModel: this.getDefaultModel(),
          maskedHint: maskSecret(key),
          accountLabel: 'OpenAI API key verified',
          loginCommand: null,
          baseUrl,
          detail: 'Connected',
        };
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      return {
        id: 'openai',
        label: this.name,
        authKind: 'api_key',
        connected: false,
        configured: true,
        defaultModel: this.getDefaultModel(),
        maskedHint: maskSecret(key),
        accountLabel: null,
        loginCommand: null,
        baseUrl,
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async listModels(): Promise<ProviderModelInfo[]> {
    const key = this.getApiKey();
    if (!key) return [...OPENAI_CURATED_MODELS];
    if (this.modelCache && Date.now() - this.modelCache.ts < MODEL_CACHE_TTL_MS) {
      return this.modelCache.models;
    }

    const merged = new Map<string, ProviderModelInfo>();
    for (const m of OPENAI_CURATED_MODELS) merged.set(m.id, m);

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      try {
        const res = await fetch(`${this.getBaseUrl()}/models`, {
          headers: { Authorization: `Bearer ${key}` },
          signal: controller.signal,
        });
        if (res.ok) {
          const data = (await res.json()) as { data?: Array<{ id?: string }> };
          for (const entry of data.data ?? []) {
            const id = entry.id;
            if (typeof id !== 'string') continue;
            if (!/^(?:gpt-|o1|o3|o4|codex)/i.test(id)) continue;
            if (!merged.has(id)) {
              merged.set(id, {
                id,
                label: id,
                provider: 'openai',
                category: isReasoningModel(id) ? 'strong' : id.includes('mini') ? 'fast' : 'default',
              });
            }
          }
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Keep curated fallback list
    }

    const result = Array.from(merged.values());
    this.modelCache = { models: result, ts: Date.now() };
    return result;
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

    if (isReasoningModel(model)) {
      if (request.maxTokens !== undefined) {
        body['max_completion_tokens'] = Math.max(1, Math.floor(request.maxTokens));
      }
    } else {
      body['temperature'] = request.temperature;
      if (request.maxTokens !== undefined) {
        body['max_tokens'] = Math.max(1, Math.floor(request.maxTokens));
      }
    }

    if ((request.responseFormat ?? 'json') === 'json') {
      body['response_format'] = { type: 'json_object' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs ?? 60_000);
    try {
      const res = await fetch(`${this.getBaseUrl()}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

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
