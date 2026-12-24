import type {
  APIData,
  ArchitectureResponse,
  EvolutionStateResponse,
  LLMProviderType,
  ModelsResponse,
  ProviderStatus,
  ProvidersResponse,
} from '../types';

const TOKEN_STORAGE_KEY = 'mats_api_token';

export function getStoredToken(): string {
  try {
    return sessionStorage.getItem(TOKEN_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setStoredToken(token: string): void {
  try {
    const trimmed = token.trim();
    if (trimmed) sessionStorage.setItem(TOKEN_STORAGE_KEY, trimmed);
    else sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // sessionStorage unavailable
  }
}

export class ApiAuthError extends Error {
  constructor() {
    super('Unauthorized (401)');
    this.name = 'ApiAuthError';
  }
}

async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
  onUnauthorized?: () => void,
): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const res = await fetch(path, { ...options, headers });
  if (res.status === 401) {
    onUnauthorized?.();
    throw new ApiAuthError();
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!res.ok) {
    throw new Error(data.error ?? data.message ?? `HTTP ${res.status}`);
  }
  return data;
}

export function fetchProviders(onUnauth?: () => void): Promise<ProvidersResponse> {
  return apiRequest<ProvidersResponse>('/api/providers', {}, onUnauth);
}

export function setDefaultProvider(
  provider: LLMProviderType,
  defaultModel?: string,
  onUnauth?: () => void,
): Promise<{ success: boolean; defaultProvider: LLMProviderType; defaultModel: string }> {
  return apiRequest(
    '/api/providers/default',
    { method: 'POST', body: JSON.stringify({ provider, ...(defaultModel ? { defaultModel } : {}) }) },
    onUnauth,
  );
}

export function configureProvider(
  payload: { provider: LLMProviderType; apiKey?: string; baseUrl?: string; defaultModel?: string },
  onUnauth?: () => void,
): Promise<{ success: boolean; status: ProviderStatus }> {
  return apiRequest('/api/providers/configure', { method: 'POST', body: JSON.stringify(payload) }, onUnauth);
}

export function testProvider(
  provider: LLMProviderType,
  onUnauth?: () => void,
): Promise<{ success: boolean; ok: boolean; latencyMs: number; detail: string; status: ProviderStatus }> {
  return apiRequest('/api/providers/test', { method: 'POST', body: JSON.stringify({ provider }) }, onUnauth);
}

export function fetchModels(onUnauth?: () => void): Promise<ModelsResponse> {
  return apiRequest<ModelsResponse>('/api/models', {}, onUnauth);
}

export function assignAgentModel(
  role: string,
  provider: LLMProviderType,
  model: string,
  onUnauth?: () => void,
): Promise<{ success: boolean; assignments: ModelsResponse['assignments'] }> {
  return apiRequest(
    '/api/models/assign',
    { method: 'POST', body: JSON.stringify({ role, provider, model }) },
    onUnauth,
  );
}

export function resetAgentModel(
  role?: string,
  onUnauth?: () => void,
): Promise<{ success: boolean; assignments: ModelsResponse['assignments'] }> {
  return apiRequest(
    '/api/models/reset',
    { method: 'POST', body: JSON.stringify({ role: role ?? 'all' }) },
    onUnauth,
  );
}

export function fetchArchitecture(onUnauth?: () => void): Promise<ArchitectureResponse> {
  return apiRequest<ArchitectureResponse>('/api/architecture', {}, onUnauth);
}

export function fetchEvolutionState(onUnauth?: () => void): Promise<EvolutionStateResponse> {
  return apiRequest<EvolutionStateResponse>('/api/evolution/state', {}, onUnauth);
}

export function triggerEvolutionRollback(
  reason: string,
  onUnauth?: () => void,
): Promise<{ success: boolean; rolledBack: boolean; fromVersion: number; toVersion: number; reason: string; state: EvolutionStateResponse }> {
  return apiRequest(
    '/api/evolution/rollback',
    { method: 'POST', body: JSON.stringify({ reason }) },
    onUnauth,
  );
}

export function postControl(action: 'pause' | 'resume' | 'cycle', onUnauth?: () => void): Promise<unknown> {
  const path = action === 'cycle' ? '/api/cycle/trigger' : `/api/${action}`;
  return apiRequest(path, { method: 'POST' }, onUnauth);
}

export function connectEventStream(
  onData: (data: APIData) => void,
  onConnectionChange: (connected: boolean) => void,
): () => void {
  let closed = false;
  let retryMs = 1500;
  let timer: number | undefined;
  let source: EventSource | null = null;

  const open = () => {
    if (closed) return;
    source = new EventSource('/api/events');
    source.onopen = () => {
      retryMs = 1500;
      onConnectionChange(true);
    };
    source.onmessage = (ev) => {
      try {
        onData(JSON.parse(ev.data) as APIData);
      } catch {
        // Ignore malformed SSE payload
      }
    };
    source.onerror = () => {
      onConnectionChange(false);
      source?.close();
      if (!closed) {
        timer = window.setTimeout(open, retryMs);
        retryMs = Math.min(15_000, Math.round(retryMs * 1.6));
      }
    };
  };

  open();
  return () => {
    closed = true;
    if (timer !== undefined) window.clearTimeout(timer);
    source?.close();
  };
}
