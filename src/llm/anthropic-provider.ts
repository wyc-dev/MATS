// ─── Anthropic API Provider ───
// Uses the official Messages API (https://api.anthropic.com/v1/messages) and
// the Models API (https://api.anthropic.com/v1/models) to check a key.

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

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_MODELS_URL = 'https://api.anthropic.com/v1/models?limit=100';
const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MODEL = 'claude-sonnet-5-6';
const MODEL_CACHE_TTL_MS = 10 * 60_000;

/** Shown until a key gives us the live list. */
export const ANTHROPIC_CURATED_MODELS: readonly ProviderModelInfo[] = [
  { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6', provider: 'anthropic', category: 'default' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', provider: 'anthropic', category: 'fast' },
  { id: 'claude-opus-5-6', label: 'Claude Opus 5.6', provider: 'anthropic', category: 'strong' },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', provider: 'anthropic', category: 'strong' },
];

/**
 * Claude 4.7 and later think before they answer and refuse `temperature`.
 * Up to 4.6 a request without `thinking` runs without it.
 */
export function claudeThinksByDefault(model: string): boolean {
  const match = /^claude-(?:opus|sonnet|haiku|fable|mythos)-(\d{1,2})(?:-(\d{1,2}))?(?:-|$)/i.exec(model);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2] ?? 0);
  return major > 4 || (major === 4 && minor >= 7);
}

/** Room for the thinking, which counts towards `max_tokens`. */
const THINKING_HEADROOM_TOKENS = 16_000;

function inferCategory(id: string): ProviderModelInfo['category'] {
  if (/haiku/i.test(id)) return 'fast';
  if (/opus|fable|mythos/i.test(id)) return 'strong';
  return 'default';
}

export class AnthropicProvider implements LLMProvider {
  readonly name = 'Anthropic API';
  readonly providerId: LLMProviderType = 'anthropic';
  private modelCache: { key: string; models: ProviderModelInfo[]; ts: number } | null = null;

  private getApiKey(): string {
    return (process.env['ANTHROPIC_API_KEY'] ?? config.providers.anthropic.apiKey ?? '').trim();
  }

  getDefaultModel(): string {
    return (process.env['ANTHROPIC_MODEL_DEFAULT'] ?? config.providers.anthropic.modelDefault).trim() || DEFAULT_MODEL;
  }

  async isAvailable(): Promise<boolean> {
    return (await this.getStatus()).connected;
  }

  async verifyKey(key: string): Promise<KeyCheckResult> {
    const trimmed = key.trim();
    const result = await checkKeyByListingModels(
      ANTHROPIC_MODELS_URL,
      { 'x-api-key': trimmed, 'anthropic-version': ANTHROPIC_VERSION },
      'Anthropic',
    );
    if (result.state === 'ready') {
      const data = (result.body as { data?: Array<{ id?: unknown; display_name?: unknown }> }).data ?? [];
      const models = data
        .filter((m): m is { id: string; display_name?: unknown } => typeof m.id === 'string' && m.id.length > 0)
        .map((m): ProviderModelInfo => ({
          id: m.id,
          label: typeof m.display_name === 'string' && m.display_name ? m.display_name : m.id,
          provider: 'anthropic',
          category: inferCategory(m.id),
        }));
      if (models.length > 0) this.modelCache = { key: trimmed, models, ts: Date.now() };
    }
    return result;
  }

  async getStatus(): Promise<ProviderStatus> {
    const key = this.getApiKey();
    const base = {
      id: 'anthropic' as const,
      label: this.name,
      authKind: 'api_key' as const,
      defaultModel: this.getDefaultModel(),
      maskedHint: maskSecret(key),
      loginCommand: null,
      helpUrl: 'https://platform.claude.com/settings/keys',
    };
    if (!key) {
      return { ...base, state: 'no_key', connected: false, configured: false, accountLabel: null, detail: 'ANTHROPIC_API_KEY not configured' };
    }
    const check = await this.verifyKey(key);
    return {
      ...base,
      state: check.state,
      connected: check.state === 'ready',
      configured: true,
      accountLabel: check.state === 'ready' ? 'Anthropic API key verified' : null,
      detail: check.detail,
    };
  }

  async listModels(): Promise<ProviderModelInfo[]> {
    const key = this.getApiKey();
    if (!key) return [...ANTHROPIC_CURATED_MODELS];
    const fresh = () =>
      this.modelCache && this.modelCache.key === key && Date.now() - this.modelCache.ts < MODEL_CACHE_TTL_MS
        ? this.modelCache.models
        : null;
    const cached = fresh();
    if (cached) return cached;
    await this.verifyKey(key);
    return fresh() ?? [...ANTHROPIC_CURATED_MODELS];
  }

  async chat(request: LLMRequest): Promise<LLMResponse> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new Error('Anthropic API key is not configured (set ANTHROPIC_API_KEY).');
    }

    const startTime = performance.now();
    const model = request.model?.trim() || this.getDefaultModel();
    const systemParts: string[] = [];
    const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [];

    for (const msg of request.messages) {
      if (msg.role === 'system') {
        systemParts.push(msg.content);
      } else {
        messages.push({ role: msg.role, content: msg.content });
      }
    }
    if (messages.length === 0) {
      messages.push({ role: 'user', content: '' });
    }

    const answerTokens = Math.max(1, Math.floor(request.maxTokens ?? 4096));
    const body: Record<string, unknown> = { model, messages };
    if (claudeThinksByDefault(model)) {
      body['max_tokens'] = answerTokens + THINKING_HEADROOM_TOKENS;
      body['output_config'] = { effort: 'low' };
    } else {
      body['max_tokens'] = answerTokens;
      body['temperature'] = request.temperature;
    }
    if (systemParts.length > 0) {
      body['system'] = systemParts.join('\n\n');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs ?? 60_000);
    try {
      const res = await fetch(ANTHROPIC_API_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!res.ok) {
        const text = await res.text().catch(() => 'unknown');
        throw new Error(`Anthropic API error ${res.status}: ${text.slice(0, 300)}`);
      }

      const data = (await res.json()) as {
        model?: string;
        stop_reason?: string;
        content?: Array<{ type?: string; text?: string }>;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const content = (data.content ?? [])
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text!)
        .join('');
      if (data.stop_reason === 'refusal') {
        throw new Error('Claude declined to answer this request');
      }
      if (!content && data.stop_reason === 'max_tokens') {
        throw new Error('Claude ran out of room before it could answer');
      }
      const promptTokens = data.usage?.input_tokens ?? 0;
      const completionTokens = data.usage?.output_tokens ?? 0;
      return {
        content,
        model: data.model ?? model,
        provider: 'anthropic',
        latencyMs: Math.round(performance.now() - startTime),
        usage: data.usage
          ? { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens }
          : undefined,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
