// ─── Anthropic API Provider ───
// Uses official Messages API (https://api.anthropic.com/v1/messages).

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

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';

export const ANTHROPIC_CURATED_MODELS: readonly ProviderModelInfo[] = [
  { id: 'claude-opus-4-6', label: 'Claude Opus 4.6', provider: 'anthropic', category: 'strong' },
  { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', provider: 'anthropic', category: 'default' },
  { id: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5', provider: 'anthropic', category: 'fast' },
];

export class AnthropicProvider implements LLMProvider {
  readonly name = 'Anthropic API';
  readonly providerId: LLMProviderType = 'anthropic';

  private getApiKey(): string {
    return (process.env['ANTHROPIC_API_KEY'] ?? config.providers.anthropic.apiKey ?? '').trim();
  }

  getDefaultModel(): string {
    return (process.env['ANTHROPIC_MODEL_DEFAULT'] ?? config.providers.anthropic.modelDefault).trim() || 'claude-sonnet-4-6';
  }

  async isAvailable(): Promise<boolean> {
    return this.getApiKey().length > 0;
  }

  async getStatus(): Promise<ProviderStatus> {
    const key = this.getApiKey();
    return {
      id: 'anthropic',
      label: this.name,
      authKind: 'api_key',
      connected: key.length > 0,
      configured: key.length > 0,
      defaultModel: this.getDefaultModel(),
      maskedHint: maskSecret(key),
      accountLabel: key.length > 0 ? 'Anthropic API key configured' : null,
      loginCommand: null,
      detail: key.length > 0 ? 'Ready (API key set)' : 'ANTHROPIC_API_KEY not configured',
    };
  }

  async listModels(): Promise<ProviderModelInfo[]> {
    return [...ANTHROPIC_CURATED_MODELS];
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

    const body: Record<string, unknown> = {
      model,
      max_tokens: Math.max(1, Math.floor(request.maxTokens ?? 4096)),
      temperature: request.temperature,
      messages,
    };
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
        content?: Array<{ type?: string; text?: string }>;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const content = (data.content ?? [])
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text!)
        .join('');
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
