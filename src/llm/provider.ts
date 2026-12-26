// ─── LLM Provider Interface ───
// Abstract layer for all LLM providers: Ollama, OpenAI, Codex CLI,
// Claude Code CLI, Anthropic API, Antigravity CLI, and Gemini API.

export type LLMProviderType =
  | 'ollama'
  | 'openai'
  | 'codex'
  | 'claude-code'
  | 'anthropic'
  | 'antigravity'
  | 'gemini';

export const ALL_PROVIDER_TYPES: readonly LLMProviderType[] = [
  'ollama',
  'openai',
  'codex',
  'claude-code',
  'anthropic',
  'antigravity',
  'gemini',
] as const;

export type ProviderAuthKind = 'local' | 'api_key' | 'cli_oauth';

/** What a check really found out. Only `ready` means the AI can be used. */
export type ProviderConnectionState =
  | 'ready'
  | 'checking'
  | 'signed_out'
  | 'not_installed'
  | 'no_key'
  | 'key_rejected'
  | 'no_model'
  | 'offline'
  | 'unknown';

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LLMRequest {
  messages: LLMMessage[];
  temperature: number;
  maxTokens?: number;
  model?: string;
  /** Goes before everything else, also before the AI chosen for the agent. */
  provider?: LLMProviderType;
  /** Optional agent role used by LLMRouter to resolve per-agent overrides and telemetry. */
  agentRole?: string;
  /** Output format requested from provider: 'json' (default for structured agents) or 'text' (prose debate). */
  responseFormat?: 'json' | 'text';
  /** Per-chunk silence timeout when streaming (default 30_000 ms). */
  streamIdleTimeoutMs?: number;
  timeoutMs?: number;
}

export interface LLMResponse {
  content: string;
  model: string;
  provider?: LLMProviderType;
  latencyMs: number;
}

export interface ProviderModelInfo {
  id: string;
  label: string;
  provider: LLMProviderType;
  category: 'fast' | 'default' | 'strong';
}

export interface ProviderStatus {
  id: LLMProviderType;
  label: string;
  authKind: ProviderAuthKind;
  state: ProviderConnectionState;
  /** Same as `state === 'ready'`. */
  connected: boolean;
  configured: boolean;
  defaultModel: string;
  maskedHint: string | null;
  accountLabel: string | null;
  loginCommand: string | null;
  baseUrl?: string;
  detail: string;
  /** When this answer was confirmed (ms). */
  checkedAt?: number;
  /** Set when the newest check could not finish and an earlier answer is shown. */
  checkNote?: string;
  /** Where to get the program or the key. */
  helpUrl?: string;
}

export interface ProviderTelemetry {
  calls: number;
  errors: number;
  totalLatencyMs: number;
  avgLatencyMs: number;
  lastUsedAt: number | null;
  lastError: string | null;
}

export interface LLMProvider {
  readonly name: string;
  readonly providerId?: LLMProviderType;
  chat(request: LLMRequest): Promise<LLMResponse>;
  isAvailable(): Promise<boolean>;
  /** `model` is the one the user chose for this provider. */
  getStatus?(model?: string): Promise<ProviderStatus>;
  listModels?(): Promise<ProviderModelInfo[]>;
  /** Check a key before it is saved. */
  verifyKey?(key: string, address?: string): Promise<{ state: ProviderConnectionState; detail: string }>;
}
