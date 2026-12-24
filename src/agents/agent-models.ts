// ─── Agent Model Configuration (9-Agent Multi-Provider Matrix) ───
// Every one of MATS's 9 agent roles defaults to inheriting the user's primary
// AI provider and its default model, and can be individually pinned to any
// (provider, model) pair across Ollama, OpenAI, Codex CLI, Claude Code CLI,
// Anthropic API, Antigravity CLI, and Gemini API.

import type { AgentRole } from '../types/index.ts';
import {
  formatCompositeModel,
  getLLMRouter,
  isValidProviderType,
  providerConfigStore,
  type LLMProviderType,
  type ProviderModelInfo,
} from '../llm/index.ts';
import { OLLAMA_CURATED_MODELS } from '../llm/ollama-provider.ts';
import { OPENAI_CURATED_MODELS } from '../llm/openai-provider.ts';
import { ANTHROPIC_CURATED_MODELS } from '../llm/anthropic-provider.ts';
import { GEMINI_CURATED_MODELS } from '../llm/gemini-provider.ts';
import {
  ANTIGRAVITY_CURATED_MODELS,
  CLAUDE_CODE_CURATED_MODELS,
  CODEX_CURATED_MODELS,
} from '../llm/cli-providers.ts';

export interface ModelDefinition extends ProviderModelInfo {}

export interface AgentRoleMetadata {
  role: AgentRole;
  title: string;
  department: string;
  description: string;
}

/** Canonical list of the 9 selectable MATS agent roles. */
export const AGENT_ROLES_METADATA: readonly AgentRoleMetadata[] = [
  {
    role: 'fractal_momentum_sentinel',
    title: 'Fractal Momentum Sentinel',
    department: 'Signal',
    description: 'Multi-timeframe microstructure, fractal structure, and momentum acceleration.',
  },
  {
    role: 'onchain_whisperer',
    title: 'On-Chain Whisperer',
    department: 'Signal',
    description: 'On-chain flows, whale/exchange movement, and macro positioning.',
  },
  {
    role: 'rbc_sentiment_analyst',
    title: 'Regime & Sentiment Analyst',
    department: 'Signal',
    description: 'Market regime classification, sentiment extremes, and OLR features.',
  },
  {
    role: 'news_reporter',
    title: 'Shadow News Strategist',
    department: 'Signal',
    description: 'Price-news timing analysis, institutional intent, and catalyst detection.',
  },
  {
    role: 'skeptics',
    title: 'Adversarial Skeptics',
    department: 'Debate',
    description: 'Red-team logic critic, entry thesis validator, and premature-close guard.',
  },
  {
    role: 'independent_risk_auditor',
    title: 'Independent Risk Auditor',
    department: 'Risk',
    description: 'Final structural risk veto and sizing/stop sanity verification.',
  },
  {
    role: 'meta_agent',
    title: 'Meta-Agent Orchestrator',
    department: 'Executive',
    description: 'Synthesizes all sub-agent views into multi-symbol strategic decisions.',
  },
  {
    role: 'market_agent',
    title: 'Market Universe Agent',
    department: 'Operations',
    description: 'Evaluates venue liquidity, pair selection, and market universe ranking.',
  },
  {
    role: 'terminal_agent',
    title: 'System Engineer & Terminal',
    department: 'Evolution',
    description: 'Powers terminal operator assistance, direction audits, and guarded code repair.',
  },
] as const;

export const VALID_AGENT_ROLES: readonly AgentRole[] = AGENT_ROLES_METADATA.map((m) => m.role);

export interface AgentModelConfig {
  role: AgentRole;
  title: string;
  department: string;
  description: string;
  provider: LLMProviderType;
  model: string;
  label: string;
  inherited: boolean;
}

/** Curated multi-provider model catalog (no obsolete NVIDIA NIM entries). */
export const AVAILABLE_MODELS: ModelDefinition[] = [
  ...OLLAMA_CURATED_MODELS,
  ...CODEX_CURATED_MODELS,
  ...OPENAI_CURATED_MODELS,
  ...CLAUDE_CODE_CURATED_MODELS,
  ...ANTHROPIC_CURATED_MODELS,
  ...ANTIGRAVITY_CURATED_MODELS,
  ...GEMINI_CURATED_MODELS,
];

function findModelDef(provider: LLMProviderType, modelId: string): ModelDefinition | undefined {
  return AVAILABLE_MODELS.find((m) => m.provider === provider && m.id === modelId);
}

/** Effective provider + model assignment for a role, including inheritance status. */
export function getAgentAssignment(role: AgentRole): {
  provider: LLMProviderType;
  model: string;
  inherited: boolean;
} {
  const router = getLLMRouter();
  const override = providerConfigStore.getState().agentOverrides[role];
  if (override && isValidProviderType(override.provider) && override.model.trim().length > 0) {
    return {
      provider: override.provider,
      model: override.model.trim(),
      inherited: false,
    };
  }
  const defaultProvider = router.getDefaultProvider();
  return {
    provider: defaultProvider,
    model: router.getDefaultModelForProvider(defaultProvider),
    inherited: true,
  };
}

/**
 * Effective model string for an agent role.
 * Encodes `<provider>::<model>` when routed away from the current default
 * provider so even legacy callers without `agentRole` route accurately.
 */
export function getAgentModel(role: AgentRole): string {
  const router = getLLMRouter();
  const assignment = getAgentAssignment(role);
  if (assignment.provider === router.getDefaultProvider()) {
    return assignment.model;
  }
  return formatCompositeModel(assignment.provider, assignment.model);
}

/**
 * Pin an agent role to a specific `(provider, model)` pair.
 * Accepts both catalog models and custom model IDs for forward compatibility.
 */
export function setAgentModel(
  role: AgentRole,
  modelId: string,
  providerId?: LLMProviderType,
): boolean {
  if (!VALID_AGENT_ROLES.includes(role)) return false;
  if (typeof modelId !== 'string' || modelId.trim().length === 0) return false;
  const trimmedModel = modelId.trim();

  const resolvedProvider: LLMProviderType =
    providerId && isValidProviderType(providerId)
      ? providerId
      : AVAILABLE_MODELS.find((m) => m.id === trimmedModel)?.provider ?? getLLMRouter().getDefaultProvider();

  providerConfigStore.setAgentOverride(role, resolvedProvider, trimmedModel);
  return true;
}

/** Clear an agent's override so it inherits the active primary provider default again. */
export function resetAgentModel(role: AgentRole): void {
  providerConfigStore.clearAgentOverride(role);
}

/** Reset all 9 agents back to inheriting the active primary provider default. */
export function resetAllAgentModels(): void {
  providerConfigStore.clearAllAgentOverrides();
}

/** Return assignments for all 9 MATS agent roles. */
export function getAllAgentModels(): AgentModelConfig[] {
  return AGENT_ROLES_METADATA.map((meta) => {
    const assignment = getAgentAssignment(meta.role);
    const def = findModelDef(assignment.provider, assignment.model);
    return {
      role: meta.role,
      title: meta.title,
      department: meta.department,
      description: meta.description,
      provider: assignment.provider,
      model: assignment.model,
      label: def?.label ?? assignment.model,
      inherited: assignment.inherited,
    };
  });
}

/** Get curated models, optionally filtered by provider. */
export function getAvailableModels(provider?: LLMProviderType): ModelDefinition[] {
  if (provider) return AVAILABLE_MODELS.filter((m) => m.provider === provider);
  return [...AVAILABLE_MODELS];
}

/** Aggregate live + curated models across all 7 registered providers. */
export async function getAllAvailableModels(): Promise<ModelDefinition[]> {
  try {
    const live = await getLLMRouter().listAllModels();
    if (live.length > 0) return live;
  } catch {
    // Fallback to curated catalog
  }
  return [...AVAILABLE_MODELS];
}

/** Backward-compatible dynamic model helper (returns all-provider catalog). */
export async function getDynamicAvailableModels(
  _ollamaPlan?: string,
  _ollamaBaseUrl?: string,
): Promise<ModelDefinition[]> {
  return getAllAvailableModels();
}
