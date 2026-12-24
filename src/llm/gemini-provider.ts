// ─── Google Gemini REST API Provider ───
// Sends API key via `x-goog-api-key` header (never in URL query string).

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

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

export const GEMINI_CURATED_MODELS: readonly ProviderModelInfo[] = [
  { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', provider: 'gemini', category: 'strong' },
  { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', provider: 'gemini', category: 'default' },
  { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite', provider: 'gemini', category: 'fast' },
];

export class GeminiProvider implements LLMProvider {
  readonly name = 'Gemini API';
  readonly providerId: LLMProviderType = 'gemini';

  private getApiKey(): string {
    return (process.env['GEMINI_API_KEY'] ?? config.providers.gemini.apiKey ?? '').trim();
  }

  getDefaultModel(): string {
    return (process.env['GEMINI_MODEL_DEFAULT'] ?? config.providers.gemini.modelDefault).trim() || 'gemini-2.5-flash';
  }

  async isAvailable(): Promise<boolean> {
    return this.getApiKey().length > 0;
  }

  async getStatus(): Promise<ProviderStatus> {
    const key = this.getApiKey();
    return {
      id: 'gemini',
      label: this.name,
      authKind: 'api_key',
      connected: key.length > 0,
      configured: key.length > 0,
      defaultModel: this.getDefaultModel(),
      maskedHint: maskSecret(key),
      accountLabel: key.length > 0 ? 'Gemini API key configured' : null,
      loginCommand: null,
      detail: key.length > 0 ? 'Ready (API key set)' : 'GEMINI_API_KEY not configured',
    };
  }

  async listModels(): Promise<ProviderModelInfo[]> {
    return [...GEMINI_CURATED_MODELS];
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
      temperature: request.temperature,
      maxOutputTokens: Math.max(1, Math.floor(request.maxTokens ?? 4096)),
    };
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
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
      };
      const content = (data.candidates?.[0]?.content?.parts ?? [])
        .map((p) => (typeof p.text === 'string' ? p.text : ''))
        .join('');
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
