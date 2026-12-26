// What every panel shares: the live data, the AI in use, the account, the markets and the notices.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, listen, TOKEN_NEEDED } from './api';
import { sameMarket } from './format';
import { useI18n } from './i18n';
import { isLost } from './plain';
import type { AccountView, LiveData, Market, Position, ProvidersReply, ProviderStatus, TradeMode, TradeRecord } from './types';

type DialogName = 'ai' | 'account' | 'settings' | 'off' | 'token';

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

interface Notice {
  id: number;
  text: string;
  bad: boolean;
}

interface AppState {
  live: LiveData | null;
  stage: Stage;
  mode: TradeMode;
  chosen: string[];
  /** Saves the chosen markets. The screen follows at once and goes back if the server refuses. */
  setChosen: (markets: string[]) => void;
  /** The market in the chart. */
  shown: string;
  show: (symbol: string) => void;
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

  /** Words from earlier versions in everyday language, once they have been explained. */
  plain: (words: string) => string | undefined;
  explain: (words: string[]) => Promise<void>;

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
  provider: ProviderStatus | undefined;
  chosen: string[];
  /** Real money, but Hyperliquid no longer accepts the permission MATS holds. */
  accountLost: boolean;
}

function stageOf(online: boolean | null, live: LiveData | null, { provider, chosen, accountLost }: Known): Stage {
  if (online === false) return 'offline';
  if (!live) return 'loading';
  const busy = live.look.since !== null;
  if (live.paused) {
    if (!live.everStarted) return 'setup';
    return busy ? 'finishing' : 'paused';
  }
  if (accountLost) return 'account_lost';
  if (isLost(provider)) return 'ai_lost';
  if (chosen.length === 0) return 'no_market';
  return busy ? 'thinking' : 'waiting';
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export function AppProvider({ children }: { children: ReactNode }) {
  const { why, lang, standIn } = useI18n();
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

  const saved = live?.settings.tradingMarkets;
  useEffect(() => {
    if (!wanted) return;
    if (saved && same(wanted, saved)) return setWanted(null);
    // After ten seconds the server has had its chance: show what it says.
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
  const mode = live?.settings.tradeMode ?? 'paper';
  const accountLost = mode === 'real' && account?.state === 'refused';
  const stage = stageOf(online, live, { provider, chosen, accountLost });

  // The server tells the new state within a second; until then the button shows that it was pressed.
  const running = live ? !live.paused : undefined;
  useEffect(() => setStarting(false), [running]);
  const start = useCallback(() => {
    setStarting(true);
    api.start(lang).catch((err: unknown) => {
      setStarting(false);
      complain(err);
    });
  }, [complain, lang]);
  const pause = useCallback(() => {
    setStarting(true);
    api.pause().catch((err: unknown) => {
      setStarting(false);
      complain(err);
    });
  }, [complain]);

  // The team writes its reasons in the language of the page.
  const written = live?.settings.language;
  const told = useRef<string | null>(null);
  useEffect(() => {
    if (!written || !connected || standIn || told.current === lang) return;
    told.current = lang;
    if (written === lang) return;
    // Told again when MATS is back.
    api.set({ language: lang }).catch(() => (told.current = null));
  }, [written, lang, connected, standIn]);

  const positions = useMemo(() => (live?.open ?? []).toSorted((a, b) => b.openedAt - a.openedAt), [live]);
  // Closed trades can be thousands: they are asked for only when something has been added.
  const [trades, setTrades] = useState<TradeRecord[]>([]);
  const stamp = live?.closedStamp;
  useEffect(() => {
    if (stamp === undefined) return;
    let late = false;
    const load = (tries: number): void =>
      void api.trades().then(
        (list) => !late && setTrades(list.toSorted((a, b) => b.closedAt - a.closedAt)),
        () => !late && tries > 0 && window.setTimeout(load, 2_000, tries - 1),
      );
    load(5);
    return () => {
      late = true;
    };
  }, [stamp]);

  const [plainWords, setPlainWords] = useState<ReadonlyMap<string, string>>(new Map());
  const [picked, show] = useState<string | null>(null);
  const isIn = (list: readonly string[], symbol: string) => list.some((s) => sameMarket(s, symbol));
  // Until one is picked: the one with an open trade, else the first.
  const shown = picked && isIn(chosen, picked) ? picked : (chosen.find((s) => isIn(positions.map((p) => p.symbol), s)) ?? chosen[0] ?? 'BTC');

  const plain = useCallback((words: string) => plainWords.get(`${lang}|${words}`), [plainWords, lang]);
  const explain = useCallback(
    async (words: string[]) => {
      const simple = await api.plainWords(words, lang);
      setPlainWords((known) => new Map([...known, ...words.map((w, i) => [`${lang}|${w}`, simple[i]!] as const)]));
    },
    [lang],
  );

  const value: AppState = {
    live,
    stage,
    mode,
    chosen,
    setChosen,
    shown,
    show,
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
