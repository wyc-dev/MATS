// What every panel shares: the live data, the AI in use, the account, the markets and the notices.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, listen, TOKEN_NEEDED } from './api';
import { useI18n } from './i18n';
import { sameMarket } from './format';
import { isLost, ofMode, ownNote, TEAM } from './plain';
import type { AccountView, LiveData, Market, Position, ProvidersReply, ProviderStatus, TradeMode, TradeRecord, Way } from './types';

export type DialogName = 'ai' | 'account' | 'settings' | 'off' | 'token';

/** What MATS is doing at this moment. */
export type Stage =
  | 'loading'
  | 'offline'
  | 'setup'
  | 'finishing'
  | 'paused'
  | 'account_lost'
  | 'ai_lost'
  | 'no_market'
  | 'thinking'
  | 'waiting';

export interface Notice {
  id: number;
  text: string;
  bad: boolean;
}

export interface AppState {
  live: LiveData | null;
  stage: Stage;
  mode: TradeMode;
  way: Way;
  chosen: string[];
  /** Saves the chosen markets. The screen follows at once and goes back if the server refuses. */
  setChosen: (markets: string[]) => void;
  positions: Position[];
  trades: TradeRecord[];

  ai: ProvidersReply | null;
  provider: ProviderStatus | undefined;
  refreshAi: () => Promise<void>;

  account: AccountView | null;
  setAccount: (account: AccountView | null) => void;

  markets: Market[] | null;
  marketsFailed: boolean;
  reloadMarkets: () => void;
  market: (symbol: string) => Market | undefined;

  /** The AI's words in everyday language, once they have been explained. */
  plain: (words: string) => string | undefined;
  explain: (words: string[]) => Promise<void>;
  /** Since when the last look is being explained. */
  explaining: number | null;
  /** Explains the last look by hand; missing when there is nothing left to explain. */
  explainLook: (() => void) | undefined;

  starting: boolean;
  start: () => void;
  pause: () => void;

  dialog: DialogName | null;
  open: (dialog: DialogName | null) => void;
  notices: Notice[];
  notify: (text: string, bad?: boolean) => void;
  dismiss: (id: number) => void;
}

const Context = createContext<AppState | null>(null);

export function useApp(): AppState {
  const value = useContext(Context);
  if (!value) throw new Error('AppProvider is missing');
  return value;
}

/** The time, again every `every` milliseconds. */
export function useNow(every = 1_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), every);
    return () => window.clearInterval(timer);
  }, [every]);
  return now;
}

/** Runs now, every `ms`, and when the user comes back to the page. */
function usePolling(run: () => void, ms: number, active: boolean): void {
  useEffect(() => {
    if (!active) return;
    run();
    const again = () => {
      if (document.visibilityState === 'visible') run();
    };
    const timer = window.setInterval(again, ms);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', again);
    };
  }, [run, ms, active]);
}

interface Known {
  way: Way;
  provider: ProviderStatus | undefined;
  chosen: string[];
  /** Real money, but Hyperliquid no longer accepts the permission MATS holds. */
  accountLost: boolean;
}

function stageOf(online: boolean | null, live: LiveData | null, { way, provider, chosen, accountLost }: Known): Stage {
  if (online === false) return 'offline';
  if (!live?.status) return 'loading';
  // The slow way needs no AI, and its look takes a second.
  const busy = way === 'ai' && live.status.cycleInProgress;
  if (live.systemPaused) {
    if (!live.everStarted) return 'setup';
    return busy ? 'finishing' : 'paused';
  }
  if (accountLost) return 'account_lost';
  if (way === 'ai' && isLost(provider)) return 'ai_lost';
  if (chosen.length === 0) return 'no_market';
  return busy ? 'thinking' : 'waiting';
}

/** The words of the last look that are worth explaining. A failed answer explains itself. */
function wordsOfLook(live: LiveData | null, chosen: readonly string[]): string[] {
  const verdicts = live?.consensus?.perSymbolConsensus?.filter((v) => chosen.some((c) => sameMarket(c, v.symbol))) ?? [];
  const team = live?.agentThoughts?.filter((a) => TEAM.some((role) => role === a.agentRole) && !a.metadata?.fallback) ?? [];
  const words = [...verdicts.map((v) => v.rationale ?? ''), ...team.map((a) => a.thought)];
  return [...new Set(words.filter((w) => w.trim()))].slice(0, 20);
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export function AppProvider({ children }: { children: ReactNode }) {
  const { t, list, why, lang } = useI18n();
  const [online, setOnline] = useState<boolean | null>(null);
  const [live, setLive] = useState<LiveData | null>(null);
  const [ai, setAi] = useState<ProvidersReply | null>(null);
  const [account, setAccount] = useState<AccountView | null>(null);
  const [markets, setMarkets] = useState<Market[] | null>(null);
  const [marketsFailed, setMarketsFailed] = useState(false);
  const [dialog, open] = useState<DialogName | null>(null);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [starting, setStarting] = useState(false);
  const [wanted, setWanted] = useState<string[] | null>(null);
  const noticeId = useRef(0);

  const notify = useCallback((text: string, bad = false) => {
    const id = ++noticeId.current;
    setNotices((all) => [...all.slice(-2), { id, text, bad }]);
    window.setTimeout(() => setNotices((all) => all.filter((n) => n.id !== id)), bad ? 9_000 : 4_000);
  }, []);
  const dismiss = useCallback((id: number) => setNotices((all) => all.filter((n) => n.id !== id)), []);
  const complain = useCallback((err: unknown) => notify(why(err), true), [notify, why]);

  useEffect(() => listen(setLive, setOnline), []);

  // Half-open connections say nothing, so a minute of silence counts as gone.
  const lastWord = useRef(Date.now());
  useEffect(() => {
    lastWord.current = Date.now();
  }, [live]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (Date.now() - lastWord.current > 60_000) setOnline(false);
    }, 5_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const ask = () => open('token');
    window.addEventListener(TOKEN_NEEDED, ask);
    return () => window.removeEventListener(TOKEN_NEEDED, ask);
  }, []);

  const connected = online === true;
  const refreshAi = useCallback(() => api.providers().then(setAi, () => undefined), []);
  usePolling(refreshAi, 60_000, connected);
  // The first answer comes before the slow checks have finished: ask again until they have.
  const checking = ai?.providers.some((p) => p.state === 'checking') ?? false;
  usePolling(refreshAi, 1_500, connected && checking);

  const loadAccount = useCallback(() => void api.account().then(setAccount, () => undefined), []);
  usePolling(loadAccount, 60_000, connected);
  usePolling(loadAccount, 3_000, connected && (account?.state === 'checking' || account?.state === 'unreachable'));

  const reloadMarkets = useCallback(() => {
    api.markets().then(
      (list) => {
        setMarkets(list);
        setMarketsFailed(false);
      },
      () => setMarketsFailed(true),
    );
  }, []);
  usePolling(reloadMarkets, 15_000, connected);
  const bySymbol = useMemo(() => new Map(markets?.map((m) => [m.symbol.toLowerCase(), m])), [markets]);
  const market = useCallback((symbol: string) => bySymbol.get(symbol.toLowerCase()), [bySymbol]);

  const saved = live?.tradingMarkets;
  useEffect(() => {
    if (!wanted) return;
    if (saved && same(wanted, saved)) return setWanted(null);
    // The server takes one change every three seconds. After ten it has had its chance: show what it says.
    const timer = window.setTimeout(() => setWanted(null), 10_000);
    return () => window.clearTimeout(timer);
  }, [wanted, saved]);
  const chosen = useMemo(() => wanted ?? saved ?? [], [wanted, saved]);
  const setChosen = useCallback(
    (next: string[]) => {
      setWanted(next);
      api.setMarkets(next).catch((err: unknown) => {
        setWanted(null);
        complain(err);
      });
    },
    [complain],
  );

  const provider = ai?.providers.find((p) => p.id === ai.defaultProvider);
  const way = live?.marketAgent?.config?.way ?? 'ai';
  const mode = live?.marketAgent?.config?.tradeMode ?? 'paper';
  const accountLost = mode === 'real' && account?.state === 'refused';
  const stage = stageOf(online, live, { way, provider, chosen, accountLost });

  // The server tells the new state within a second; until then the button shows that it was pressed.
  const running = live ? !live.systemPaused : undefined;
  useEffect(() => setStarting(false), [running]);
  const start = useCallback(() => {
    setStarting(true);
    api.start().catch((err: unknown) => {
      setStarting(false);
      complain(err);
    });
  }, [complain]);
  const pause = useCallback(() => {
    setStarting(true);
    api.pause().catch((err: unknown) => {
      setStarting(false);
      complain(err);
    });
  }, [complain]);

  const positions = useMemo(() => {
    const all = ofMode(Object.values(live?.portfolio?.positions ?? {}), mode);
    return all.sort((a, b) => b.openedAt - a.openedAt);
  }, [live, mode]);
  const trades = useMemo(() => {
    const closed = (live?.tradeRecords ?? []).filter((t) => t.status !== 'open' && t.closedAt > 0);
    return ofMode(closed, mode).sort((a, b) => b.closedAt - a.closedAt);
  }, [live, mode]);

  const [plainWords, setPlainWords] = useState<ReadonlyMap<string, string>>(new Map());
  const [explaining, setExplaining] = useState<number | null>(null);
  const plain = useCallback(
    (words: string) => ownNote(words, { t, list }) ?? plainWords.get(`${lang}|${words}`),
    [plainWords, lang, t, list],
  );
  const explain = useCallback(
    async (words: string[]) => {
      const simple = await api.plainWords(words, lang);
      setPlainWords((known) => new Map([...known, ...words.map((w, i) => [`${lang}|${w}`, simple[i]!] as const)]));
    },
    [lang],
  );

  // Everything the team said in the last look, explained with one question to the AI.
  const said = useMemo(() => wordsOfLook(live, chosen), [live, chosen]);
  const unexplained = said.filter((words) => !plain(words));
  const pending = unexplained.join('\u0000');
  const [explainFailed, setExplainFailed] = useState(false);
  const explainAll = useCallback(
    (quiet: boolean) => {
      if (!pending) return;
      setExplaining(Date.now());
      explain(pending.split('\u0000'))
        .then(
          () => setExplainFailed(false),
          (err: unknown) => {
            setExplainFailed(true);
            if (!quiet) complain(err);
          },
        )
        .finally(() => setExplaining(null));
    },
    [pending, explain, complain],
  );
  // By itself only while MATS runs: Pause promises that no quota is used.
  const looked = live?.consensus?.timestamp;
  const mayAsk = way === 'ai' && stage === 'waiting' && provider?.state === 'ready';
  const asked = useRef('');
  useEffect(() => {
    const look = `${lang}|${looked}`;
    if (!mayAsk || !looked || !pending || asked.current === look) return;
    asked.current = look;
    explainAll(true);
  }, [mayAsk, looked, lang, pending, explainAll]);
  const willAsk = mayAsk && asked.current !== `${lang}|${looked}`;
  const canExplain = pending !== '' && explaining === null && provider?.state === 'ready' && (explainFailed || !willAsk);

  const value: AppState = {
    live,
    stage,
    mode,
    way,
    chosen,
    setChosen,
    positions,
    trades,
    ai,
    provider,
    refreshAi,
    account,
    setAccount,
    markets,
    marketsFailed,
    reloadMarkets,
    market,
    plain,
    explain,
    explaining,
    explainLook: canExplain ? () => explainAll(false) : undefined,
    starting,
    start,
    pause,
    dialog,
    open,
    notices,
    notify,
    dismiss,
  };
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
