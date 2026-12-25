// Everything the screen asks the MATS server.

import type {
  AccountView,
  Candle,
  LiveData,
  LoginState,
  Market,
  ModelInfo,
  ProviderId,
  ProvidersReply,
  ProviderStatus,
  Risk,
  RoleModel,
  TelegramSettings,
  TestReply,
  TradeMode,
  VersionState,
  Way,
} from './types';

const TOKEN_KEY = 'mats_api_token';
export const TOKEN_NEEDED = 'mats:token-needed';

export function readToken(): string {
  try {
    return sessionStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveToken(token: string): void {
  try {
    if (token.trim()) sessionStorage.setItem(TOKEN_KEY, token.trim());
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // Private windows may refuse storage; the token then lasts until the page closes.
  }
}

/** `code` is a short word from the server ("needs_account") that the screen puts into plain language. */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface Failure {
  success?: boolean;
  code?: string;
  error?: string;
  errors?: string[];
  detail?: string;
  message?: string;
}

async function call<T>(path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  const token = readToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError('offline', 'MATS did not answer');
  }
  if (res.status === 401) {
    window.dispatchEvent(new Event(TOKEN_NEEDED));
    throw new ApiError('token', 'MATS asks for its access token');
  }
  const reply = (await res.json().catch(() => null)) as (T & Failure) | null;
  // Vite answers 500 without JSON while the MATS server behind it is down.
  if (!reply) throw new ApiError('offline', 'MATS did not answer');
  if (!res.ok || reply.success === false) {
    const why = reply.error ?? reply.errors?.join(', ') ?? reply.detail ?? reply.message;
    throw new ApiError(reply.code ?? 'failed', why || `HTTP ${res.status}`);
  }
  return reply;
}

const post = <T = unknown>(path: string, body: unknown = {}) => call<T>(path, body);
const forProvider = (path: string, id: ProviderId) => `/providers/${path}?provider=${encodeURIComponent(id)}`;

export const api = {
  providers: () => call<ProvidersReply>('/providers'),
  models: (id: ProviderId) => call<{ models: ModelInfo[] }>(forProvider('models', id)).then((r) => r.models),
  chooseProvider: (provider: ProviderId, defaultModel?: string) => post('/providers/default', { provider, defaultModel }),
  checkProvider: (provider: ProviderId) => post<{ status: ProviderStatus }>('/providers/check', { provider }).then((r) => r.status),
  /** A failed test is an answer too, so it does not throw. */
  testProvider: (provider: ProviderId) =>
    post<TestReply>('/providers/test', { provider }).catch((err: unknown) => {
      if (err instanceof ApiError && err.code === 'failed') return { ok: false, detail: err.message } as TestReply;
      throw err;
    }),
  configureProvider: (provider: ProviderId, change: { apiKey?: string; baseUrl?: string; defaultModel?: string }) =>
    post<{ status: ProviderStatus }>('/providers/configure', { provider, ...change }).then((r) => r.status),
  startLogin: (provider: ProviderId) => post<{ login: LoginState }>('/providers/login', { provider }).then((r) => r.login),
  login: (id: ProviderId) => call<{ login: LoginState | null }>(forProvider('login', id)).then((r) => r.login),
  cancelLogin: (provider: ProviderId) => post('/providers/login/cancel', { provider }),
  sendLoginCode: (provider: ProviderId, code: string) => post('/providers/login/code', { provider, code }),

  roleModels: () => call<{ assignments: RoleModel[] }>('/models').then((r) => r.assignments),
  assignModel: (role: string, provider: ProviderId, model: string) => post('/models/assign', { role, provider, model }),
  resetModel: (role: string) => post('/models/reset', { role }),

  account: () => call<{ account: AccountView }>('/account').then((r) => r.account),
  connectAccount: (privateKey: string) => post<{ account: AccountView }>('/account', { privateKey }).then((r) => r.account),
  /** What the wallet has to sign so that MATS may trade for this account. */
  permission: (address: string, chainId: string) => post<{ typedData: unknown }>('/account/wallet', { address, chainId }).then((r) => r.typedData),
  givePermission: (signature: string) => post<{ account: AccountView }>('/account/wallet/finish', { signature }).then((r) => r.account),
  removeAccount: () => post('/account/remove'),
  setMode: (mode: TradeMode) => post('/market-agent/trade-mode', { mode }),

  setWay: (way: Way) => post('/way', { way }),
  setRisk: (risk: Risk) => post('/way', { risk }),

  start: () => post('/resume'),
  pause: () => post('/pause'),
  lookNow: () => post('/cycle/trigger'),
  turnOff: () => post('/shutdown'),

  markets: () => call<{ symbols: Market[] }>('/market-agent/all-symbols').then((r) => r.symbols),
  setMarkets: (markets: string[]) => post('/market-agent/trading-markets', { markets }),
  candles: (symbol: string, interval: string) =>
    call<{ candles: Candle[] }>(`/candles?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=200`).then((r) => r.candles),
  setPeriod: (minutes: number) => post('/market-agent/cycle-period', { minutes }),
  setSize: (pct: number) => post('/market-agent/position-size', { pct }),
  setLeverage: (leverage: number) => post('/market-agent/leverage', { leverage }),
  setLimit: (pct: number) => post('/market-agent/max-portion', { pct }),

  closeTrade: (symbol: string) => post('/positions/close', { symbol }),
  closeAll: () => post<{ closed: number; errors?: string[] }>('/positions/close-all'),
  deleteTrade: (tradeId: string) => post('/trades/delete', { tradeId }),

  tellAi: (input: string, currentPrompt: string) => post<{ prompt: string }>('/terminal-agent/input', { input, currentPrompt }),
  /** The notes in everyday words, in the same order. One question to the AI for all of them. */
  plainWords: (notes: string[], language: 'en' | 'zh') => post<{ notes: string[] }>('/plain-words', { notes, language }).then((r) => r.notes),
  clearInstructions: () => post('/terminal-agent/sync-prompt', { prompt: '' }),

  settings: () => call<{ settings: Record<string, string> }>('/settings/env').then((r) => r.settings),
  saveSettings: (settings: Record<string, string>) => post('/settings/env', { settings }),
  telegram: () => call<TelegramSettings>('/tg-signal'),
  saveTelegram: (change: Partial<TelegramSettings>) => post<TelegramSettings>('/tg-signal', change),
  findTelegramChat: () => post<TelegramSettings>('/tg-signal/discover'),

  version: () => call<VersionState>('/evolution/state'),
  previousVersion: () => post('/evolution/rollback', { reason: 'Chosen by the user in the dashboard' }),
  forgetEverything: () => post('/evolution/reset-trade-history').then(() => post('/paper/reset-trades')),
};

/** One connection to the live data, until it breaks. (EventSource cannot send the access token.) */
async function follow(onData: (data: LiveData) => void, signal: AbortSignal): Promise<void> {
  const token = readToken();
  const res = await fetch('/api/events', { signal, headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (res.status === 401) window.dispatchEvent(new Event(TOKEN_NEEDED));
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    const parts = (text + decoder.decode(value, { stream: true })).split('\n\n');
    text = parts.pop() ?? '';
    // Every message holds everything, so after a pause only the newest one counts.
    const newest = parts.findLast((part) => part.startsWith('data: '));
    if (newest) onData(JSON.parse(newest.slice(6)) as LiveData);
  }
}

/** Live data, pushed by the server. Connects again by itself. */
export function listen(onData: (data: LiveData) => void, onOnline: (online: boolean) => void): () => void {
  const over = new AbortController();
  void (async () => {
    for (let wait = 1_000; !over.signal.aborted; wait = Math.min(8_000, wait * 1.6)) {
      await follow((data) => {
        wait = 1_000;
        onData(data);
        onOnline(true);
      }, over.signal).catch(() => undefined);
      if (over.signal.aborted) return;
      onOnline(false);
      await new Promise((again) => setTimeout(again, wait));
    }
  })();
  return () => over.abort();
}
