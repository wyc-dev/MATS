// Everything the screen asks the MATS server.

import type { Lang } from '../../src/shared/languages.ts';
import type {
  AccountView,
  Candle,
  LiveData,
  LoginState,
  Market,
  Member,
  ModelInfo,
  ProviderId,
  ProvidersReply,
  ProviderStatus,
  ReportDay,
  Role,
  TelegramSettings,
  TestReply,
  TradeMode,
  TradeRecord,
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

async function ask(path: string, body?: unknown): Promise<Response> {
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
  return res;
}

async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await ask(path, body);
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

  /** `inherit`: back to the AI that is chosen for all. */
  assignModel: (role: Role, choice: { provider: string; model: string } | 'inherit') =>
    choice === 'inherit' ? post('/models/reset', { role }) : post('/models/assign', { role, ...choice }),
  examine: (role: Member) => post('/agents/exam', { role }),
  /** Back to notes the agent has used before. */
  earlierNotes: (role: Member, version: number) => post('/agents/back', { role, version }),

  lookForUpgrades: () => post('/upgrades/look'),
  acceptUpgrade: (id: number) => post('/upgrades/accept', { id }),
  takeBackUpgrade: (id: number) => post('/upgrades/back', { id }),

  account: () => call<{ account: AccountView }>('/account').then((r) => r.account),
  connectAccount: (privateKey: string) => post<{ account: AccountView }>('/account', { privateKey }).then((r) => r.account),
  /** What the wallet has to sign so that MATS may trade for this account. */
  permission: (address: string, chainId: string) => post<{ typedData: { primaryType: string } }>('/account/wallet', { address, chainId }).then((r) => r.typedData),
  givePermission: (signature: string) => post<{ account: AccountView }>('/account/wallet/finish', { signature }).then((r) => r.account),
  removeAccount: () => post('/account/remove'),
  setMode: (mode: TradeMode) => post('/trade-mode', { mode }),

  start: (language: Lang) => post('/start', { language }),
  pause: () => post('/pause'),
  lookNow: () => post('/look'),
  turnOff: () => post('/shutdown'),
  startOver: () => post('/start-over'),

  set: (change: Partial<Omit<LiveData['settings'], 'tradeMode' | 'tradingMarkets'>>) => post('/settings', change),
  markets: () => call<{ markets: Market[] }>('/markets').then((r) => r.markets),
  setMarkets: (markets: string[]) => post('/markets', { markets }),
  candles: (symbol: string, interval: string) =>
    call<{ candles: Candle[] }>(`/candles?symbol=${encodeURIComponent(symbol)}&interval=${interval}`).then((r) => r.candles),

  reports: () => call<{ days: ReportDay[]; canPrint: boolean }>('/reports'),
  /** The report of a day as a file of this page: with a token set, a plain link could not open it. */
  report: async (day: string, as: 'html' | 'pdf', language: Lang, look: 'dark' | 'light') => {
    const res = await ask(`/report?${new URLSearchParams({ day, as, language, look }).toString()}`);
    if (res.ok) return res.blob();
    const reply = (await res.json().catch(() => null)) as Failure | null;
    throw new ApiError(reply?.code ?? 'failed', reply?.error ?? `HTTP ${res.status}`);
  },

  trades: () => call<{ trades: TradeRecord[] }>('/trades').then((r) => r.trades),
  closeTrade: (symbol: string) => post('/trades/close', { symbol }),
  closeAll: () => post('/trades/close-all'),
  deleteTrade: (id: string) => post('/trades/delete', { id }),

  tellAi: (words: string) => post<{ reply: string }>('/rules', { words }).then((r) => r.reply),
  removeRule: (text: string) => post('/rules/remove', { text }),
  /** The notes in everyday words, in the same order. One question to the AI for all of them. */
  plainWords: (notes: string[], language: Lang) => post<{ notes: string[] }>('/plain-words', { notes, language }).then((r) => r.notes),

  telegram: () => call<TelegramSettings>('/telegram'),
  saveTelegram: (change: Partial<TelegramSettings>) => post<TelegramSettings>('/telegram', change),
  findTelegramChat: () => post<TelegramSettings>('/telegram/find'),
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
