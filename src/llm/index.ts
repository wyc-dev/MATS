// ─── LLM Provider Factory ───
// Initializes the unified multi-provider LLMRouter (Ollama, OpenAI API,
// Codex CLI, Claude Code CLI, Anthropic API, Antigravity CLI, Gemini API).

import { rootLogger } from '../observability/logger.ts';
import { config } from '../config/index.ts';
import {
  ALL_PROVIDER_TYPES,
  type LLMProvider,
  type LLMProviderType,
} from './provider.ts';
import { providerConfigStore } from './provider-store.ts';
import { LLMRouter } from './router.ts';

const log = rootLogger;

export type {
  LLMProvider,
  LLMProviderType,
  LLMRequest,
  LLMResponse,
  LLMMessage,
  ProviderAuthKind,
  ProviderModelInfo,
  ProviderStatus,
  ProviderTelemetry,
} from './provider.ts';
export { ALL_PROVIDER_TYPES, buildSystemPrompt } from './provider.ts';
export { LLMRouter, BUILTIN_PROVIDER_DEFAULT_MODELS, parseCompositeModel, formatCompositeModel } from './router.ts';
export { ProviderConfigStore, providerConfigStore, maskSecret, saveProviderApiKey, isValidProviderType } from './provider-store.ts';

let activeRouter: LLMRouter | null = null;

export function getLLMRouter(): LLMRouter {
  if (!activeRouter) {
    activeRouter = new LLMRouter();
  }
  return activeRouter;
}

export function getActiveProvider(): LLMProvider {
  if (!activeRouter) {
    throw new Error('LLM provider not initialized. Call initializeLLM() first.');
  }
  return activeRouter;
}

export function getActiveProviderType(): LLMProviderType {
  return getLLMRouter().getDefaultProvider();
}

export async function initializeLLM(preferred?: LLMProviderType): Promise<{
  provider: LLMProvider;
  type: LLMProviderType;
}> {
  const router = getLLMRouter();
  const hasSaved = providerConfigStore.hasPersistedFile();
  const savedDefault = hasSaved ? providerConfigStore.getState().defaultProvider : undefined;
  const envPreferred = config.providers.preferred;

  const probeOrder: LLMProviderType[] = [];
  const pushUnique = (id: LLMProviderType | undefined) => {
    if (id && !probeOrder.includes(id)) probeOrder.push(id);
  };
  pushUnique(preferred);
  pushUnique(savedDefault);
  pushUnique(envPreferred);
  for (const id of ALL_PROVIDER_TYPES) pushUnique(id);

  log.info('Probing AI providers (Ollama, OpenAI/Codex, Claude Code/Anthropic, Antigravity/Gemini)...');
  const statuses = await router.getAllProviderStatuses();
  const statusMap = new Map(statuses.map((s) => [s.id, s]));

  let selected: LLMProviderType | null = null;
  for (const id of probeOrder) {
    if (statusMap.get(id)?.connected) {
      selected = id;
      break;
    }
  }

  if (selected) {
    router.setDefaultProvider(selected);
    log.info(`✓ Primary AI provider selected: ${selected} (${router.getDefaultModelForProvider(selected)})`);
  } else {
    const fallback = preferred ?? savedDefault ?? envPreferred ?? 'ollama';
    router.setDefaultProvider(fallback);
    log.warn(`⚠️ No AI provider connected yet — booting in standby mode (default="${fallback}"). Configure auth in the Provider Hub UI.`);
  }

  activeRouter = router;
  return { provider: router, type: router.getDefaultProvider() };
}
