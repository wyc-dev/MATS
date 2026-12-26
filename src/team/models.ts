// ─── Which AI answers for whom ───
// All agents use the AI the owner has connected, unless the owner has given one
// of them another. Market watch asks nobody and is not in this list.

import { formatCompositeModel, getLLMRouter, isValidProviderType, providerConfigStore, type LLMProviderType } from '../llm/index.ts';
import { ROLES, type Role } from './handbook.ts';

export const ASKING: readonly Role[] = ROLES.filter((role) => role !== 'market_agent');

export interface Assignment {
  provider: LLMProviderType;
  model: string;
  /** The owner has not given this agent an AI of its own. */
  inherited: boolean;
}

export function assignmentOf(role: Role): Assignment {
  const own = providerConfigStore.getState().agentOverrides[role];
  if (own && isValidProviderType(own.provider) && own.model.trim()) return { provider: own.provider, model: own.model.trim(), inherited: false };
  const router = getLLMRouter();
  const provider = router.getDefaultProvider();
  return { provider, model: router.getDefaultModelForProvider(provider), inherited: true };
}

/** The same as one text, with the provider in it when it is not the usual one. */
export function modelFor(role: Role): string {
  const { provider, model } = assignmentOf(role);
  return provider === getLLMRouter().getDefaultProvider() ? model : formatCompositeModel(provider, model);
}

/** False when there is no such agent or no model was named. */
export function assign(role: string, provider: unknown, model: unknown): boolean {
  if (!ASKING.includes(role as Role) || !isValidProviderType(provider) || typeof model !== 'string' || !model.trim()) return false;
  providerConfigStore.setAgentOverride(role, provider, model.trim());
  return true;
}

export function release(role: string): void {
  if (role === 'all') providerConfigStore.clearAllAgentOverrides();
  else providerConfigStore.clearAgentOverride(role);
}

/** The newer model of the same kind takes the place of the older one, wherever it was used. */
export function replaceModel(provider: LLMProviderType, from: string, to: string): void {
  const router = getLLMRouter();
  if (router.getDefaultModelForProvider(provider) === from) {
    // An AI that MATS has found by itself becomes the chosen one: otherwise the next start would forget the model.
    if (provider === router.getDefaultProvider()) router.setDefaultProvider(provider, to);
    else router.setProviderDefaultModel(provider, to);
  }
  for (const [role, own] of Object.entries(providerConfigStore.getState().agentOverrides)) {
    if (own.provider === provider && own.model.trim() === from) providerConfigStore.setAgentOverride(role, provider, to);
  }
}

export const allAssignments = (): Array<Assignment & { role: Role }> => ASKING.map((role) => ({ role, ...assignmentOf(role) }));
