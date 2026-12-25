// ─── Google Gemini REST API Provider ───
// Sends API key via `x-goog-api-key` header (never in URL query string).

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

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const DEFAULT_MODEL = 'gemini-3.8-flash';
const MODEL_CACHE_TTL_MS = 10 * 60_000;

/** Shown until a key gives us the live list. */
export const GEMINI_CURATED_MODELS: readonly ProviderModelInfo[] = [
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', provider: 'gemini', category: 'default' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', provider: 'gemini', category: 'fast' },
  { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', provider: 'gemini', category: 'strong' },
];

/** Newer Gemini models ignore `temperature` today and may refuse it later. */
function acceptsTemperature(model: string): boolean {
  return /^gemini-(?:[12]\.|3(?:\.[0-4])?-)/i.test(model);
}

/** Room for the thinking, which counts towards `maxOutputTokens`. */
const THINKING_HEADROOM_TOKENS = 8_192;

const NOT_A_TEXT_MODEL_RE = /image|tts|audio|live|embedding|veo|imagen|lyria|robotics|computer-use/i;

function inferCategory(id: string): ProviderModelInfo['category'] {
  if (/lite|hydrogen|nano/i.test(id)) return 'fast';
  if (/pro|carbon|neon|ultra/i.test(id)) return 'strong';
  return 'default';
}

export class GeminiProvider implements LLMProvider {
  readonly name = 'Gemini API';
  readonly providerId: LLMProviderType = 'gemini';
  private modelCache: { key: string; models: ProviderModelInfo[]; ts: number } | null = null;

  private getApiKey(): string {
    return (process.env['GEMINI_API_KEY'] ?? config.providers.gemini.apiKey ?? '').trim();
  }

  getDefaultModel(): string {
    return (process.env['GEMINI_MODEL_DEFAULT'] ?? config.providers.gemini.modelDefault).trim() || DEFAULT_MODEL;
  }

  async isAvailable(): Promise<boolean> {
    return (await this.getStatus()).connected;
  }

  async verifyKey(key: string): Promise<KeyCheckResult> {
    const trimmed = key.trim();
    const result = await checkKeyByListingModels(
      `${GEMINI_BASE_URL}?pageSize=1000`,
      { 'x-goog-api-key': trimmed },
      'Google',
    );
    if (result.state === 'ready') {
      const list =
        (result.body as {
          models?: Array<{ name?: unknown; displayName?: unknown; supportedGenerationMethods?: unknown }>;
        }).models ?? [];
      const models: ProviderModelInfo[] = [];
      for (const m of list) {
        if (typeof m.name !== 'string') continue;
        const id = m.name.replace(/^models\//, '');
        const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
        if (!id.startsWith('gemini-') || NOT_A_TEXT_MODEL_RE.test(id) || !methods.includes('generateContent')) continue;
        models.push({
          id,
          label: typeof m.displayName === 'string' && m.displayName ? m.displayName : id,
          provider: 'gemini',
          category: inferCategory(id),
        });
      }
      if (models.length > 0) this.modelCache = { key: trimmed, models, ts: Date.now() };
    }
    return result;
  }

  async getStatus(): Promise<ProviderStatus> {
    const key = this.getApiKey();
    const base = {
      id: 'gemini' as const,
      label: this.name,
      authKind: 'api_key' as const,
      defaultModel: this.getDefaultModel(),
      maskedHint: maskSecret(key),
      loginCommand: null,
      helpUrl: 'https://aistudio.google.com/apikey',
    };
    if (!key) {
      return { ...base, state: 'no_key', connected: false, configured: false, accountLabel: null, detail: 'GEMINI_API_KEY not configured' };
    }
    const check = await this.verifyKey(key);
    return {
      ...base,
      state: check.state,
      connected: check.state === 'ready',
      configured: true,
      accountLabel: check.state === 'ready' ? 'Gemini API key verified' : null,
      detail: check.detail,
    };
  }

  async listModels(): Promise<ProviderModelInfo[]> {
    const key = this.getApiKey();
    if (!key) return [...GEMINI_CURATED_MODELS];
    const fresh = () =>
      this.modelCache && this.modelCache.key === key && Date.now() - this.modelCache.ts < MODEL_CACHE_TTL_MS
        ? this.modelCache.models
        : null;
    const cached = fresh();
    if (cached) return cached;
    await this.verifyKey(key);
    return fresh() ?? [...GEMINI_CURATED_MODELS];
  }

  async chat(request: LLMRequest): Promise<LLMResponse> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new Error('Gemini API key is not configured (set GEMINI_API_KEY).');
    }

    const startTime = performance.now();
    const model = request.model?.trim() || this.getDefaultModel();
    const systemParts: string[] = [];
    const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];

    for (const msg of request.messages) {
      if (msg.role === 'system') {
        systemParts.push(msg.content);
      } else {
        contents.push({
          role: msg.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: msg.content }],
        });
      }
    }
    if (contents.length === 0) {
      contents.push({ role: 'user', parts: [{ text: '' }] });
    }

    const generationConfig: Record<string, unknown> = {
      maxOutputTokens: Math.max(1, Math.floor(request.maxTokens ?? 4096)) + THINKING_HEADROOM_TOKENS,
    };
    if (acceptsTemperature(model)) {
      generationConfig['temperature'] = request.temperature;
    }
    if ((request.responseFormat ?? 'json') === 'json') {
      generationConfig['responseMimeType'] = 'application/json';
    }

    const body: Record<string, unknown> = { contents, generationConfig };
    if (systemParts.length > 0) {
      body['systemInstruction'] = { parts: [{ text: systemParts.join('\n\n') }] };
    }

    const url = `${GEMINI_BASE_URL}/${encodeURIComponent(model)}:generateContent`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs ?? 60_000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!res.ok) {
        const text = await res.text().catch(() => 'unknown');
        throw new Error(`Gemini API error ${res.status}: ${text.slice(0, 300)}`);
      }

      const data = (await res.json()) as {
        candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string }> } }>;
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
      };
      const content = (data.candidates?.[0]?.content?.parts ?? [])
        .map((p) => (typeof p.text === 'string' ? p.text : ''))
        .join('');
      const finish = data.candidates?.[0]?.finishReason;
      if (!content && finish && finish !== 'STOP') {
        throw new Error(`Gemini gave no answer (${finish})`);
      }
      return {
        content,
        model,
        provider: 'gemini',
        latencyMs: Math.round(performance.now() - startTime),
        usage: data.usageMetadata
          ? {
              promptTokens: data.usageMetadata.promptTokenCount ?? 0,
              completionTokens: data.usageMetadata.candidatesTokenCount ?? 0,
              totalTokens: data.usageMetadata.totalTokenCount ?? 0,
            }
          : undefined,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
