import { Bot, ChartCandlestick, ReceiptText, TrendingUp, X, type LucideIcon } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AccountDialog } from './components/AccountDialog';
import { AdvancedPanel } from './components/AdvancedPanel';
import { AiDialog } from './components/AiDialog';
import { DecisionPanel } from './components/DecisionPanel';
import { Header } from './components/Header';
import { HistoryPanel } from './components/HistoryPanel';
import { MarketPanel } from './components/MarketPanel';
import { MoneyPanel } from './components/MoneyPanel';
import { OpenTrades } from './components/OpenTrades';
import { ResultsPanel } from './components/ResultsPanel';
import { OffDialog, SettingsDialog, TokenDialog } from './components/SettingsDialog';
import { StatusHero } from './components/StatusHero';
import { TeamPanel } from './components/TeamPanel';
import { TellAI } from './components/TellAI';
import { TrendPanel } from './components/TrendPanel';
import { WayPanel } from './components/WayPanel';
import { useI18n, type TextKey } from './i18n';
import { useApp } from './state';

type Tab = 'trade' | 'ai' | 'results';

const tabsOf = (slow: boolean): ReadonlyArray<{ tab: Tab; text: TextKey; icon: LucideIcon }> => [
  { tab: 'trade', text: 'tabTrade', icon: ChartCandlestick },
  slow ? { tab: 'ai', text: 'tabTrend', icon: TrendingUp } : { tab: 'ai', text: 'tabAi', icon: Bot },
  { tab: 'results', text: 'tabResults', icon: ReceiptText },
];

const wide = window.matchMedia('(min-width: 1024px)');
const useWide = () =>
  useSyncExternalStore(
    (tell) => {
      wide.addEventListener('change', tell);
      return () => wide.removeEventListener('change', tell);
    },
    () => wide.matches,
  );

/** Two columns, as before: left what you set, right what comes of it. */
function Desktop({ slow }: { slow: boolean }) {
  return (
    <div className="columns">
      <div className="column">
        <MoneyPanel />
        <WayPanel />
        <MarketPanel />
        {!slow && <TellAI />}
      </div>
      <div className="column">
        <OpenTrades />
        {slow ? <TrendPanel /> : <DecisionPanel />}
        {!slow && <TeamPanel />}
        <ResultsPanel />
        <HistoryPanel />
        <AdvancedPanel />
      </div>
    </div>
  );
}

function Phone({ slow, tab, onTab }: { slow: boolean; tab: Tab; onTab: (tab: Tab) => void }) {
  const { t } = useI18n();
  const pages: Record<Tab, ReactNode> = {
    trade: (
      <>
        <MoneyPanel />
        <OpenTrades />
        <WayPanel />
        <MarketPanel />
      </>
    ),
    ai: slow ? (
      <TrendPanel />
    ) : (
      <>
        <DecisionPanel />
        <TellAI />
        <TeamPanel />
      </>
    ),
    results: (
      <>
        <ResultsPanel />
        <HistoryPanel />
        <AdvancedPanel />
      </>
    ),
  };
  const tabs = tabsOf(slow);
  return (
    <>
      {tabs.map(({ tab: id }) => (
        // Hidden, not removed: what someone typed stays.
        <div key={id} className="column" hidden={id !== tab}>
          {pages[id]}
        </div>
      ))}
      <nav className="tabbar">
        {tabs.map(({ tab: id, text, icon: Icon }) => (
          <button key={id} type="button" aria-current={id === tab ? 'page' : undefined} onClick={() => onTab(id)}>
            <Icon size={20} aria-hidden />
            {t(text)}
          </button>
        ))}
      </nav>
    </>
  );
}

function Notices() {
  const { t } = useI18n();
  const { notices, dismiss } = useApp();
  return (
    <div className="notices" role="status">
      {notices.map((n) => (
        <div key={n.id} className={n.bad ? 'notice notice-bad' : 'notice'}>
          <p>{n.text}</p>
          <button type="button" aria-label={t('close')} onClick={() => dismiss(n.id)}>
            <X size={16} aria-hidden />
          </button>
        </div>
      ))}
    </div>
  );
}

export function App() {
  const { t } = useI18n();
  const { dialog, stage, way, live } = useApp();
  const isWide = useWide();
  const [tab, setTab] = useState<Tab>('trade');
  const [scrollToMarkets, setScrollToMarkets] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const setup = stage === 'setup';

  // The market list may first have to become visible, so the page scrolls after the change.
  useEffect(() => {
    if (!scrollToMarkets) return;
    setScrollToMarkets(false);
    const list = document.getElementById('add-market');
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    list?.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'center' });
    list?.querySelector('input')?.focus({ preventScroll: true });
  }, [scrollToMarkets]);

  const pickMarket = () => {
    setBrowsing(true);
    setTab('trade');
    setScrollToMarkets(true);
  };
  const goTo = (next: Tab) => {
    setTab(next);
    window.scrollTo({ top: 0 });
  };

  return (
    <>
      <Header />
      <main className={`page ${setup ? 'page-setup' : ''} ${stage === 'offline' && live ? 'page-stale' : ''}`}>
        <StatusHero onPickMarket={pickMarket} />
        {/* Before the first start there is one thing to do, so nothing else is on the page. */}
        {live && setup && browsing && <MarketPanel />}
        {live && !setup && (isWide ? <Desktop slow={way === 'trend'} /> : <Phone slow={way === 'trend'} tab={tab} onTab={goTo} />)}
        <footer className="foot muted">{t('footer')}</footer>
      </main>
      {dialog === 'ai' && <AiDialog />}
      {dialog === 'account' && <AccountDialog />}
      {dialog === 'settings' && <SettingsDialog />}
      {dialog === 'off' && <OffDialog />}
      {dialog === 'token' && <TokenDialog />}
      <Notices />
    </>
  );
}
