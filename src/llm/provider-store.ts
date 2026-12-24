// ─── Provider Configuration Store ───
// Atomically persists non-secret multi-provider routing preferences to
// `data/evolution/provider-config.json`. API keys are NEVER written here.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ALL_PROVIDER_TYPES, type LLMProviderType } from './provider.ts';

export interface PersistedProviderConfig {
  defaultProvider: LLMProviderType;
  providerDefaultModels: Partial<Record<LLMProviderType, string>>;
  agentOverrides: Record<string, { provider: LLMProviderType; model: string }>;
  ollamaBaseUrl?: string;
  openaiBaseUrl?: string;
}

const DEFAULT_CONFIG_PATH = join(process.cwd(), 'data', 'evolution', 'provider-config.json');

export const ALLOWED_PROVIDER_API_KEYS: readonly string[] = [
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'OLLAMA_API_KEY',
] as const;

export function isValidProviderType(value: unknown): value is LLMProviderType {
  return typeof value === 'string' && (ALL_PROVIDER_TYPES as readonly string[]).includes(value);
}

/** Mask an API key or secret for UI/API display (never exposes raw secret). */
export function maskSecret(secret: string | undefined): string | null {
  if (!secret) return null;
  const trimmed = secret.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length <= 6) return '••••••';
  const prefix = trimmed.length >= 10 ? trimmed.slice(0, 3) : '';
  const suffix = trimmed.slice(-4);
  return `${prefix}••••${suffix}`;
}

/**
 * Safely update a whitelisted provider API key in process.env and (optionally)
 * persist it to `.env` with mode 0o600. Rejects newlines and `!` command prefixes.
 */
export function saveProviderApiKey(
  envKey: string,
  apiKey: string,
  persistEnvFile = true,
  envFilePath: string = join(process.cwd(), '.env'),
): void {
  if (!(ALLOWED_PROVIDER_API_KEYS as readonly string[]).includes(envKey)) {
    throw new Error(`Disallowed provider env key: ${envKey}`);
  }
  if (typeof apiKey !== 'string') {
    throw new Error('API key must be a string');
  }
  const trimmed = apiKey.trim();
  if (/[\r\n]/.test(trimmed) || trimmed.startsWith('!')) {
    throw new Error('API key contains forbidden newline or command prefix');
  }

  process.env[envKey] = trimmed;

  if (!persistEnvFile) return;
  const existing = existsSync(envFilePath) ? readFileSync(envFilePath, 'utf-8') : '';
  const lineRe = new RegExp(`^${envKey}=.*$`, 'm');
  const next = lineRe.test(existing)
    ? existing.replace(lineRe, `${envKey}=${trimmed}`)
    : `${existing}${existing.endsWith('\n') || existing.length === 0 ? '' : '\n'}${envKey}=${trimmed}\n`;
  const tmpPath = `${envFilePath}.${process.pid}.tmp`;
  writeFileSync(tmpPath, next, { encoding: 'utf-8', mode: 0o600 });
  renameSync(tmpPath, envFilePath);
}

export class ProviderConfigStore {
  private readonly filePath: string;
  private state: PersistedProviderConfig;
  private loaded = false;

  constructor(filePath: string = DEFAULT_CONFIG_PATH) {
    this.filePath = filePath;
    this.state = {
      defaultProvider: 'ollama',
      providerDefaultModels: {},
      agentOverrides: {},
    };
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (!existsSync(this.filePath)) return;
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf-8')) as Partial<PersistedProviderConfig>;
      const defaultProvider = isValidProviderType(parsed.defaultProvider) ? parsed.defaultProvider : 'ollama';
      const providerDefaultModels: Partial<Record<LLMProviderType, string>> = {};
      if (parsed.providerDefaultModels && typeof parsed.providerDefaultModels === 'object') {
        for (const [k, v] of Object.entries(parsed.providerDefaultModels)) {
          if (isValidProviderType(k) && typeof v === 'string' && v.trim().length > 0) {
            providerDefaultModels[k] = v.trim();
          }
        }
      }
      const agentOverrides: Record<string, { provider: LLMProviderType; model: string }> = {};
      if (parsed.agentOverrides && typeof parsed.agentOverrides === 'object') {
        for (const [role, entry] of Object.entries(parsed.agentOverrides)) {
          if (
            entry &&
            typeof entry === 'object' &&
            isValidProviderType((entry as { provider?: unknown }).provider) &&
            typeof (entry as { model?: unknown }).model === 'string' &&
            (entry as { model: string }).model.trim().length > 0
          ) {
            agentOverrides[role] = {
              provider: (entry as { provider: LLMProviderType }).provider,
              model: (entry as { model: string }).model.trim(),
            };
          }
        }
      }
      this.state = {
        defaultProvider,
        providerDefaultModels,
        agentOverrides,
        ollamaBaseUrl: typeof parsed.ollamaBaseUrl === 'string' && parsed.ollamaBaseUrl.trim() ? parsed.ollamaBaseUrl.trim() : undefined,
        openaiBaseUrl: typeof parsed.openaiBaseUrl === 'string' && parsed.openaiBaseUrl.trim() ? parsed.openaiBaseUrl.trim() : undefined,
      };
    } catch {
      // Corrupt state file falls back to clean defaults
    }
  }

  private persist(): void {
    try {
      const dir = dirname(this.filePath);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      const tmp = `${this.filePath}.${process.pid}.tmp`;
      // Strip any accidental secret fields by copying only the known non-secret schema
      const safe: PersistedProviderConfig = {
        defaultProvider: this.state.defaultProvider,
        providerDefaultModels: { ...this.state.providerDefaultModels },
        agentOverrides: { ...this.state.agentOverrides },
        ...(this.state.ollamaBaseUrl ? { ollamaBaseUrl: this.state.ollamaBaseUrl } : {}),
        ...(this.state.openaiBaseUrl ? { openaiBaseUrl: this.state.openaiBaseUrl } : {}),
      };
      writeFileSync(tmp, JSON.stringify(safe, null, 2), 'utf-8');
      renameSync(tmp, this.filePath);
    } catch {
      // Non-fatal in read-only test contexts
    }
  }

  hasPersistedFile(): boolean {
    return existsSync(this.filePath);
  }

  getState(): PersistedProviderConfig {
    this.ensureLoaded();
    return {
      defaultProvider: this.state.defaultProvider,
      providerDefaultModels: { ...this.state.providerDefaultModels },
      agentOverrides: { ...this.state.agentOverrides },
      ollamaBaseUrl: this.state.ollamaBaseUrl,
      openaiBaseUrl: this.state.openaiBaseUrl,
    };
  }

  setDefaultProvider(provider: LLMProviderType): void {
    this.ensureLoaded();
    this.state.defaultProvider = provider;
    this.persist();
  }

  setProviderDefaultModel(provider: LLMProviderType, model: string): void {
    this.ensureLoaded();
    this.state.providerDefaultModels[provider] = model.trim();
    this.persist();
  }

  setBaseUrl(provider: 'ollama' | 'openai', baseUrl: string): void {
    this.ensureLoaded();
    const cleaned = baseUrl.trim().replace(/\/+$/, '');
    if (provider === 'ollama') this.state.ollamaBaseUrl = cleaned;
    else this.state.openaiBaseUrl = cleaned;
    this.persist();
  }

  setAgentOverride(role: string, provider: LLMProviderType, model: string): void {
    this.ensureLoaded();
    this.state.agentOverrides[role] = { provider, model: model.trim() };
    this.persist();
  }

  clearAgentOverride(role: string): void {
    this.ensureLoaded();
    if (role in this.state.agentOverrides) {
      delete this.state.agentOverrides[role];
      this.persist();
    }
  }

  clearAllAgentOverrides(): void {
    this.ensureLoaded();
    this.state.agentOverrides = {};
    this.persist();
  }
}

export const providerConfigStore = new ProviderConfigStore();
