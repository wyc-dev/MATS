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
import { ProviderHealthBook, isAuthFailure } from './provider-health.ts';

export const BUILTIN_PROVIDER_DEFAULT_MODELS: Record<LLMProviderType, string> = {
  ollama: DEFAULT_OLLAMA_MODEL,
  openai: 'gpt-6-luna',
  codex: 'gpt-6.2-sol',
  'claude-code': 'sonnet',
  anthropic: 'claude-sonnet-5-6',
  antigravity: 'gemini-4-hydrogen-medium',
  gemini: 'gemini-3.8-flash',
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

function authKindOf(id: LLMProviderType): ProviderStatus['authKind'] {
  if (id === 'ollama') return 'local';
  return id === 'codex' || id === 'claude-code' || id === 'antigravity' ? 'cli_oauth' : 'api_key';
}

/** One short line for the user about a failed test question. */
export function explainCallError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/abort|timed? ?out/i.test(message)) return 'No answer in time';
  return message.slice(0, 300);
}

export interface RouterTestResult {
  ok: boolean;
  provider: LLMProviderType;
  /** The model that was asked. */
  model: string;
  /** False when the sign-in or key already failed, so no question was sent. */
  asked: boolean;
  latencyMs: number;
  detail: string;
  status: ProviderStatus;
}

const TEST_TIMEOUT_MS = 90_000;

export class LLMRouter implements LLMProvider {
  readonly name = 'LLMRouter';
  private readonly providers = new Map<LLMProviderType, LLMProvider>();
  private readonly store: ProviderConfigStore;
  private readonly providerTelemetry = new Map<LLMProviderType, ProviderTelemetry>();
  private readonly roleTelemetry = new Map<string, ProviderTelemetry>();
  private readonly health: ProviderHealthBook;
  /** Picked for this run only, when the user has not chosen an AI yet. */
  private sessionProvider: LLMProviderType | null = null;

  constructor(options?: {
    store?: ProviderConfigStore;
    providers?: Partial<Record<LLMProviderType, LLMProvider>>;
    health?: ProviderHealthBook;
  }) {
    this.store = options?.store ?? providerConfigStore;
    this.health = options?.health ?? new ProviderHealthBook();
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
    return this.sessionProvider ?? this.store.getState().defaultProvider;
  }

  /** Use a provider for this run without changing what is saved. */
  useForThisRun(provider: LLMProviderType): void {
    this.sessionProvider = provider;
  }

  /** The user's own choice: saved, and kept until the user changes it. */
  setDefaultProvider(provider: LLMProviderType, defaultModel?: string): void {
    this.sessionProvider = null;
    this.store.setDefaultProvider(provider);
    if (defaultModel) this.setProviderDefaultModel(provider, defaultModel);
  }

  /** False until the user has picked an AI themselves. */
  hasUserChoice(): boolean {
    return this.sessionProvider === null && this.store.hasPersistedFile();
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
    // For Ollama "ready" depends on the model, so the old answer is worth nothing now.
    if (provider === 'ollama') this.health.forget(provider);
  }

  getProviderBaseUrl(provider: 'ollama' | 'openai'): string {
    return (this.providers.get(provider) as OllamaProvider | OpenAIProvider).getBaseUrl();
  }

  setProviderBaseUrl(provider: 'ollama' | 'openai', baseUrl: string): void {
    const cleaned = baseUrl.trim().replace(/\/+$/, '');
    this.store.setBaseUrl(provider, cleaned);
    this.health.forget(provider);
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
      this.health.noteSuccess(targetId);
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
      // Signed out or key refused in the middle of work: do not keep saying "ready".
      if (isAuthFailure(msg)) this.health.expire(targetId);
      this.recordTelemetry(this.providerTelemetry as Map<string, ProviderTelemetry>, targetId, latency, msg);
      if (request.agentRole) {
        this.recordTelemetry(this.roleTelemetry, request.agentRole, latency, msg);
      }
      throw err;
    }
  }

  /** Ask one provider now. Pages that ask at the same time share one check. */
  async checkProvider(id: LLMProviderType): Promise<ProviderStatus> {
    const impl = this.providers.get(id);
    if (!impl) throw new Error(`Unknown provider: ${id}`);
    const status = await this.health.check(id, () => this.probe(id, impl));
    return { ...status, defaultModel: this.getDefaultModelForProvider(id) };
  }

  /** The key, the account or the address changed: what we knew no longer holds. */
  forgetProvider(id: LLMProviderType): void {
    this.health.forget(id);
  }

  private async probe(id: LLMProviderType, impl: LLMProvider): Promise<ProviderStatus> {
    const base = {
      id,
      label: impl.name,
      authKind: authKindOf(id),
      defaultModel: this.getDefaultModelForProvider(id),
      maskedHint: null,
      accountLabel: null,
      loginCommand: null,
    };
    try {
      if (impl.getStatus) return await impl.getStatus(base.defaultModel);
      const connected = await impl.isAvailable();
      return {
        ...base,
        state: connected ? 'ready' : 'offline',
        connected,
        configured: connected,
        detail: connected ? 'Connected' : 'Unavailable',
      };
    } catch (err) {
      return {
        ...base,
        state: 'unknown',
        connected: false,
        configured: false,
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async getAllProviderStatuses(): Promise<ProviderStatus[]> {
    return Promise.all(ALL_PROVIDER_TYPES.map((id) => this.checkProvider(id)));
  }

  /**
   * For the screen: answer within `maxWaitMs` even when a check is slow. A
   * provider that has not answered yet shows its last answer, or "checking".
   */
  async getProviderStatusesQuickly(maxWaitMs = 1_200, maxAgeMs = 15_000): Promise<ProviderStatus[]> {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), maxWaitMs);
    });
    try {
      return await Promise.all(
        ALL_PROVIDER_TYPES.map(async (id): Promise<ProviderStatus> => {
          const defaultModel = this.getDefaultModelForProvider(id);
          const recent = this.health.peek(id);
          if (recent?.checkedAt && Date.now() - recent.checkedAt < maxAgeMs) return { ...recent, defaultModel };
          const done = await Promise.race([this.checkProvider(id), deadline]);
          if (done) return done;
          if (recent) return { ...recent, defaultModel };
          return {
            id,
            label: this.providers.get(id)!.name,
            authKind: authKindOf(id),
            state: 'checking',
            connected: false,
            configured: true,
            defaultModel,
            maskedHint: null,
            accountLabel: null,
            loginCommand: null,
            detail: 'Checking',
          };
        }),
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /** A true test: check the sign-in, then ask the chosen model one short question. */
  async testProvider(id: LLMProviderType): Promise<RouterTestResult> {
    const model = this.getDefaultModelForProvider(id);
    const status = await this.checkProvider(id);
    // "Could not check" is no reason to give up: the question itself will tell.
    if (!status.connected && status.state !== 'unknown') {
      return { ok: false, provider: id, model, asked: false, latencyMs: 0, detail: status.detail, status };
    }
    const started = performance.now();
    try {
      const answer = await this.chat({
        provider: id,
        messages: [{ role: 'user', content: 'Reply with the single word OK.' }],
        temperature: 0,
        maxTokens: 64,
        responseFormat: 'text',
        timeoutMs: TEST_TIMEOUT_MS,
      });
      const latencyMs = Math.round(performance.now() - started);
      const text = answer.content.trim();
      if (!text) {
        return { ok: false, provider: id, model, asked: true, latencyMs, detail: `${model} sent an empty answer`, status };
      }
      return {
        ok: true,
        provider: id,
        model,
        asked: true,
        latencyMs,
        detail: text.slice(0, 80),
        status: await this.checkProvider(id),
      };
    } catch (err) {
      return {
        ok: false,
        provider: id,
        model,
        asked: true,
        latencyMs: Math.round(performance.now() - started),
        detail: explainCallError(err),
        status: await this.checkProvider(id),
      };
    }
  }

  /** Is this key good? Nothing is saved here. */
  async verifyKeyFor(id: LLMProviderType, key: string, address?: string): Promise<{ state: ProviderStatus['state']; detail: string }> {
    const impl = this.providers.get(id);
    if (!impl?.verifyKey) return { state: 'unknown', detail: 'This provider has no key check' };
    const { state, detail } = await impl.verifyKey(key, address);
    return { state, detail };
  }

  async listModelsFor(id: LLMProviderType): Promise<ProviderModelInfo[]> {
    const impl = this.providers.get(id);
    if (!impl?.listModels) return [];
    return impl.listModels();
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
