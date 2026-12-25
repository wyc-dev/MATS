// ─── Unified Multi-Provider LLM Router ───
// Routes every chat() call to the correct provider + model using priority:
//   1. explicit request.provider
//   2. per-agent override from ProviderConfigStore (request.agentRole)
//   3. composite model ID "<provider>::<model>"
//   4. defaultProvider + (request.model or provider's default model)

import { config } from '../config/index.ts';
import {
  ALL_PROVIDER_TYPES,
  type LLMProvider,
  type LLMProviderType,
  type LLMRequest,
  type LLMResponse,
  type ProviderModelInfo,
  type ProviderStatus,
  type ProviderTelemetry,
} from './provider.ts';
import {
  ProviderConfigStore,
  isValidProviderType,
  providerConfigStore,
} from './provider-store.ts';
import { DEFAULT_OLLAMA_MODEL, OllamaProvider, resolveActiveOllamaModel } from './ollama-provider.ts';
import { OpenAIProvider } from './openai-provider.ts';
import { AnthropicProvider } from './anthropic-provider.ts';
import { GeminiProvider } from './gemini-provider.ts';
import {
  AntigravityCliProvider,
  ClaudeCodeCliProvider,
  CodexCliProvider,
} from './cli-providers.ts';

export const BUILTIN_PROVIDER_DEFAULT_MODELS: Record<LLMProviderType, string> = {
  ollama: DEFAULT_OLLAMA_MODEL,
  openai: 'gpt-5.4-mini',
  codex: 'gpt-5.4',
  'claude-code': 'sonnet',
  anthropic: 'claude-sonnet-4-6',
  antigravity: 'gemini-4-hydrogen-medium',
  gemini: 'gemini-2.5-flash',
};

export function parseCompositeModel(
  model: string | undefined,
): { provider?: LLMProviderType; model?: string } {
  if (!model) return {};
  const sepIdx = model.indexOf('::');
  if (sepIdx <= 0) return { model };
  const candidateProvider = model.slice(0, sepIdx);
  const candidateModel = model.slice(sepIdx + 2).trim();
  if (isValidProviderType(candidateProvider)) {
    return { provider: candidateProvider, model: candidateModel || undefined };
  }
  return { model };
}

export function formatCompositeModel(provider: LLMProviderType, model: string): string {
  return `${provider}::${model}`;
}

function emptyTelemetry(): ProviderTelemetry {
  return {
    calls: 0,
    errors: 0,
    totalLatencyMs: 0,
    avgLatencyMs: 0,
    lastUsedAt: null,
    lastError: null,
  };
}

export interface RouterTestResult {
  ok: boolean;
  provider: LLMProviderType;
  latencyMs: number;
  detail: string;
  status: ProviderStatus;
}

export class LLMRouter implements LLMProvider {
  readonly name = 'LLMRouter';
  private readonly providers = new Map<LLMProviderType, LLMProvider>();
  private readonly store: ProviderConfigStore;
  private readonly providerTelemetry = new Map<LLMProviderType, ProviderTelemetry>();
  private readonly roleTelemetry = new Map<string, ProviderTelemetry>();

  constructor(options?: {
    store?: ProviderConfigStore;
    providers?: Partial<Record<LLMProviderType, LLMProvider>>;
  }) {
    this.store = options?.store ?? providerConfigStore;
    const saved = this.store.getState();

    const defaults: Record<LLMProviderType, LLMProvider> = {
      ollama: new OllamaProvider({ baseUrl: saved.ollamaBaseUrl }),
      openai: new OpenAIProvider({ baseUrl: saved.openaiBaseUrl }),
      codex: new CodexCliProvider(),
      'claude-code': new ClaudeCodeCliProvider(),
      anthropic: new AnthropicProvider(),
      antigravity: new AntigravityCliProvider(),
      gemini: new GeminiProvider(),
    };

    for (const id of ALL_PROVIDER_TYPES) {
      this.providers.set(id, options?.providers?.[id] ?? defaults[id]);
      this.providerTelemetry.set(id, emptyTelemetry());
    }
  }

  getProvider(id: LLMProviderType): LLMProvider | undefined {
    return this.providers.get(id);
  }

  getDefaultProvider(): LLMProviderType {
    return this.store.getState().defaultProvider;
  }

  setDefaultProvider(provider: LLMProviderType, defaultModel?: string): void {
    this.store.setDefaultProvider(provider);
    if (defaultModel && defaultModel.trim().length > 0) {
      this.store.setProviderDefaultModel(provider, defaultModel.trim());
    }
  }

  getDefaultModelForProvider(provider: LLMProviderType): string {
    const saved = this.store.getState().providerDefaultModels[provider];
    if (saved) {
      return provider === 'ollama' ? resolveActiveOllamaModel(saved).model : saved;
    }
    switch (provider) {
      case 'ollama':
        return resolveActiveOllamaModel(
          (process.env['OLLAMA_MODEL_DEFAULT'] ?? config.ollama.modelDefault).trim() || BUILTIN_PROVIDER_DEFAULT_MODELS.ollama,
        ).model;
      case 'openai':
        return (process.env['OPENAI_MODEL_DEFAULT'] ?? config.providers.openai.modelDefault).trim() || BUILTIN_PROVIDER_DEFAULT_MODELS.openai;
      case 'codex':
        return (process.env['CODEX_MODEL_DEFAULT'] ?? config.providers.codex.modelDefault).trim() || BUILTIN_PROVIDER_DEFAULT_MODELS.codex;
      case 'claude-code':
        return (process.env['CLAUDE_CODE_MODEL_DEFAULT'] ?? config.providers.claudeCode.modelDefault).trim() || BUILTIN_PROVIDER_DEFAULT_MODELS['claude-code'];
      case 'anthropic':
        return (process.env['ANTHROPIC_MODEL_DEFAULT'] ?? config.providers.anthropic.modelDefault).trim() || BUILTIN_PROVIDER_DEFAULT_MODELS.anthropic;
      case 'antigravity':
        return (process.env['ANTIGRAVITY_MODEL_DEFAULT'] ?? config.providers.antigravity.modelDefault).trim() || BUILTIN_PROVIDER_DEFAULT_MODELS.antigravity;
      case 'gemini':
        return (process.env['GEMINI_MODEL_DEFAULT'] ?? config.providers.gemini.modelDefault).trim() || BUILTIN_PROVIDER_DEFAULT_MODELS.gemini;
    }
  }

  setProviderDefaultModel(provider: LLMProviderType, model: string): void {
    if (!model.trim()) return;
    this.store.setProviderDefaultModel(provider, model.trim());
  }

  setProviderBaseUrl(provider: 'ollama' | 'openai', baseUrl: string): void {
    const cleaned = baseUrl.trim().replace(/\/+$/, '');
    this.store.setBaseUrl(provider, cleaned);
    const inst = this.providers.get(provider);
    if (inst && 'setBaseUrl' in inst && typeof (inst as { setBaseUrl?: (u: string) => void }).setBaseUrl === 'function') {
      (inst as { setBaseUrl: (u: string) => void }).setBaseUrl(cleaned);
    }
  }

  /** Determine exact provider + model for a request without invoking it. */
  resolveTarget(request: LLMRequest): { provider: LLMProviderType; model: string } {
    const composite = parseCompositeModel(request.model);

    if (request.provider && isValidProviderType(request.provider)) {
      return {
        provider: request.provider,
        model: composite.model?.trim() || this.getDefaultModelForProvider(request.provider),
      };
    }

    if (request.agentRole) {
      const override = this.store.getState().agentOverrides[request.agentRole];
      if (override && isValidProviderType(override.provider)) {
        return {
          provider: override.provider,
          model: override.model.trim() || this.getDefaultModelForProvider(override.provider),
        };
      }
    }

    if (composite.provider) {
      return {
        provider: composite.provider,
        model: composite.model?.trim() || this.getDefaultModelForProvider(composite.provider),
      };
    }

    const defaultProvider = this.getDefaultProvider();
    return {
      provider: defaultProvider,
      model: composite.model?.trim() || this.getDefaultModelForProvider(defaultProvider),
    };
  }

  async isAvailable(): Promise<boolean> {
    const statuses = await this.getAllProviderStatuses();
    return statuses.some((s) => s.connected);
  }

  private recordTelemetry(
    bucket: Map<string, ProviderTelemetry>,
    key: string,
    latencyMs: number,
    error: string | null,
  ): void {
    const cur = bucket.get(key) ?? emptyTelemetry();
    cur.calls += 1;
    if (error) {
      cur.errors += 1;
      cur.lastError = error.slice(0, 240);
    } else {
      cur.totalLatencyMs += latencyMs;
      const okCalls = Math.max(1, cur.calls - cur.errors);
      cur.avgLatencyMs = Math.round(cur.totalLatencyMs / okCalls);
    }
    cur.lastUsedAt = Date.now();
    bucket.set(key, cur);
  }

  async chat(request: LLMRequest): Promise<LLMResponse> {
    const { provider: targetId, model } = this.resolveTarget(request);
    const impl = this.providers.get(targetId);
    if (!impl) {
      throw new Error(`LLM provider "${targetId}" is not registered.`);
    }

    const started = performance.now();
    try {
      const response = await impl.chat({
        ...request,
        provider: targetId,
        model,
      });
      const latency = Math.max(0, Math.round(response.latencyMs || performance.now() - started));
      this.recordTelemetry(this.providerTelemetry as Map<string, ProviderTelemetry>, targetId, latency, null);
      if (request.agentRole) {
        this.recordTelemetry(this.roleTelemetry, request.agentRole, latency, null);
      }
      return {
        ...response,
        provider: response.provider ?? targetId,
        model: response.model || model,
        latencyMs: latency,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const latency = Math.max(0, Math.round(performance.now() - started));
      this.recordTelemetry(this.providerTelemetry as Map<string, ProviderTelemetry>, targetId, latency, msg);
      if (request.agentRole) {
        this.recordTelemetry(this.roleTelemetry, request.agentRole, latency, msg);
      }
      throw err;
    }
  }

  async getAllProviderStatuses(): Promise<ProviderStatus[]> {
    const probes = ALL_PROVIDER_TYPES.map(async (id): Promise<ProviderStatus> => {
      const impl = this.providers.get(id)!;
      const defaultModel = this.getDefaultModelForProvider(id);
      if (impl.getStatus) {
        try {
          const status = await impl.getStatus();
          return { ...status, defaultModel };
        } catch (err) {
          return {
            id,
            label: impl.name,
            authKind: 'api_key',
            connected: false,
            configured: false,
            defaultModel,
            maskedHint: null,
            accountLabel: null,
            loginCommand: null,
            detail: err instanceof Error ? err.message : String(err),
          };
        }
      }
      const connected = await impl.isAvailable().catch(() => false);
      return {
        id,
        label: impl.name,
        authKind: id === 'ollama' ? 'local' : id === 'codex' || id === 'claude-code' || id === 'antigravity' ? 'cli_oauth' : 'api_key',
        connected,
        configured: connected,
        defaultModel,
        maskedHint: null,
        accountLabel: null,
        loginCommand: null,
        detail: connected ? 'Connected' : 'Unavailable',
      };
    });
    return Promise.all(probes);
  }

  async testProvider(id: LLMProviderType): Promise<RouterTestResult> {
    const impl = this.providers.get(id);
    if (!impl) {
      throw new Error(`Unknown provider: ${id}`);
    }
    const started = performance.now();
    const status = impl.getStatus
      ? { ...(await impl.getStatus()), defaultModel: this.getDefaultModelForProvider(id) }
      : {
          id,
          label: impl.name,
          authKind: 'local' as const,
          connected: await impl.isAvailable().catch(() => false),
          configured: true,
          defaultModel: this.getDefaultModelForProvider(id),
          maskedHint: null,
          accountLabel: null,
          loginCommand: null,
          detail: 'Probed via isAvailable()',
        };
    const latencyMs = Math.round(performance.now() - started);
    return {
      ok: status.connected,
      provider: id,
      latencyMs,
      detail: status.detail,
      status,
    };
  }

  async listAllModels(): Promise<ProviderModelInfo[]> {
    const lists = await Promise.all(
      ALL_PROVIDER_TYPES.map(async (id) => {
        const impl = this.providers.get(id);
        if (!impl?.listModels) return [] as ProviderModelInfo[];
        try {
          return await impl.listModels();
        } catch {
          return [] as ProviderModelInfo[];
        }
      }),
    );
    return lists.flat();
  }

  getTelemetry(): {
    byProvider: Record<string, ProviderTelemetry>;
    byRole: Record<string, ProviderTelemetry>;
  } {
    const byProvider: Record<string, ProviderTelemetry> = {};
    for (const [k, v] of this.providerTelemetry) byProvider[k] = { ...v };
    const byRole: Record<string, ProviderTelemetry> = {};
    for (const [k, v] of this.roleTelemetry) byRole[k] = { ...v };
    return { byProvider, byRole };
  }
}
