// ─── LLM Provider Factory ───
// Initializes the unified multi-provider LLMRouter (Ollama, OpenAI API,
// Codex CLI, Claude Code CLI, Anthropic API, Antigravity CLI, Gemini API).

import { rootLogger } from '../observability/logger.ts';
import { config } from '../config/index.ts';
import type { LLMProvider, LLMProviderType } from './provider.ts';
import { providerConfigStore } from './provider-store.ts';
import { LLMRouter } from './router.ts';
import { CliLoginManager } from './cli-login.ts';

const log = rootLogger;

export { CliLoginManager } from './cli-login.ts';
export type { LoginSnapshot } from './cli-login.ts';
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
let loginManager: CliLoginManager | null = null;

/** Without a choice from the user, prefer an account they already have over a key that bills per call. */
const FIRST_CHOICE: readonly LLMProviderType[] = [
  'antigravity',
  'codex',
  'claude-code',
  'ollama',
  'gemini',
  'openai',
  'anthropic',
];

export function getCliLoginManager(): CliLoginManager {
  loginManager ??= new CliLoginManager((id) => {
    getLLMRouter().forgetProvider(id);
    return getLLMRouter().checkProvider(id);
  });
  return loginManager;
}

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

/**
 * An AI the user picked stays picked. A slow or failed check at start must
 * never move them to another AI (which could also be one that costs money).
 */
export async function chooseProviderForThisRun(router: LLMRouter, chosen: LLMProviderType | undefined): Promise<void> {
  if (chosen) {
    if (router.getDefaultProvider() !== chosen) router.useForThisRun(chosen);
    const status = await router.checkProvider(chosen);
    if (status.connected) {
      log.info(`✓ AI provider: ${chosen} (${status.defaultModel})`);
    } else {
      log.warn(`⚠️ Your AI "${chosen}" is not ready: ${status.detail}. Open the dashboard to connect it or choose another.`);
    }
    return;
  }
  log.info('No AI chosen yet. Looking for one that is ready on this computer...');
  const statuses = await router.getAllProviderStatuses();
  const ready = FIRST_CHOICE.find((id) => statuses.some((s) => s.id === id && s.connected));
  if (!ready) {
    log.warn('⚠️ No AI is connected yet. Open the dashboard and connect one.');
    return;
  }
  router.useForThisRun(ready);
  log.info(`✓ AI provider for this run: ${ready} (${router.getDefaultModelForProvider(ready)})`);
}

export async function initializeLLM(preferred?: LLMProviderType): Promise<{
  provider: LLMProvider;
  type: LLMProviderType;
}> {
  const router = getLLMRouter();
  const saved = providerConfigStore.hasPersistedFile() ? providerConfigStore.getState().defaultProvider : undefined;
  await chooseProviderForThisRun(router, preferred ?? saved ?? config.providers.preferred);

  activeRouter = router;
  return { provider: router, type: router.getDefaultProvider() };
}
