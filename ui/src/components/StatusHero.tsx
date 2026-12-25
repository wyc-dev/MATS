import { Check, Play } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { api } from '../api';
import { fullName, mondayOf, pct, sameMarket, ticker, usd } from '../format';
import { howToStart } from '../plain';
import { useI18n, type TextKey } from '../i18n';
import { useApp, useNow } from '../state';
import type { LiveData, Way } from '../types';
import { Badge, Button, useBusy } from './ui';
import { SLOW_MARKETS, WayCards } from './WayPanel';

const QUICK_MARKETS = ['BTC', 'ETH', 'xyz:SP500', 'xyz:NVDA'];

/** "Bitcoin, Nvidia and gold" is easier than BTC, NVDA, GOLD. */
function useNames() {
  const { lang } = useI18n();
  return (symbols: readonly string[]) => {
    const names = symbols.slice(0, 3).map((s) => fullName(s, lang) ?? ticker(s));
    const rest = symbols.length - names.length;
    return names.join(lang === 'zh' ? '、' : ', ') + (rest > 0 ? ` +${rest}` : '');
  };
}

interface StepProps {
  n: number;
  title: string;
  text: string;
  done: boolean;
  now: boolean;
  children: ReactNode;
}

function Step({ n, title, text, done, now, children }: StepProps) {
  return (
    <li className={`step ${done ? 'step-done' : ''} ${now ? 'step-now' : ''}`} aria-current={now ? 'step' : undefined}>
      <span className="step-n" aria-hidden>
        {done ? <Check size={16} /> : n}
      </span>
      <div className="step-words">
        <h3>{title}</h3>
        <p className="muted">{text}</p>
      </div>
      <div className="step-action">{children}</div>
    </li>
  );
}

/** One question first; only then the steps that belong to the answer. */
function Setup({ onPickMarket }: { onPickMarket: () => void }) {
  const { t, why } = useI18n();
  const { chosen, setChosen, live, notify } = useApp();
  const [busy, run] = useBusy();
  const way = live?.marketAgent?.config?.way;
  const pick = (next: Way) =>
    run(async () => {
      try {
        await api.setWay(next);
        if (next === 'trend' && chosen.length === 0) setChosen(SLOW_MARKETS);
      } catch (err) {
        notify(why(err), true);
      }
    });
  return (
    <>
      <div className="hero-words">
        <h1>{t('setupTitle')}</h1>
        <p>{t('setupText', { money: usd(live?.portfolio?.initialBalance ?? 1_000).replace('.00', '') })}</p>
      </div>
      <div className="question">
        <h2>{t('wayQuestion')}</h2>
        <WayCards value={way} onPick={(next) => void pick(next)} disabled={busy !== null} />
      </div>
      {way && <Steps way={way} onPickMarket={onPickMarket} />}
    </>
  );
}

function Steps({ way, onPickMarket }: { way: Way; onPickMarket: () => void }) {
  const { t, lang } = useI18n();
  const { ai, provider, chosen, setChosen, live, market, open, start, starting } = useApp();
  const names = useNames();
  const slow = way === 'trend';
  const aiReady = slow || provider?.state === 'ready';
  const aiChecking = !ai || provider?.state === 'checking';
  const marketReady = chosen.length > 0;
  const aiName = provider ? t(`ai_${provider.id}` as TextKey) : '';
  return (
    <>
      <ol className="steps">
        {!slow && (
          <Step
            n={1}
            title={aiReady ? t('stepAiDone', { name: aiName }) : t('stepAi')}
            text={aiChecking && !aiReady ? t('stepAiChecking') : t('stepAiText')}
            done={aiReady}
            now={!aiReady}
          >
            <Button kind={aiReady ? 'secondary' : 'primary'} busy={aiChecking && !aiReady} onClick={() => open('ai')}>
              {aiReady ? t('change') : t('stepAi')}
            </Button>
          </Step>
        )}
        <Step
          n={slow ? 1 : 2}
          title={marketReady ? names(chosen) : t('stepMarket')}
          text={t(slow ? 'stepMarketSlow' : 'stepMarketText')}
          done={marketReady}
          now={aiReady && !marketReady}
        >
          {marketReady ? (
            <Button onClick={onPickMarket}>{t('change')}</Button>
          ) : (
            <>
              {QUICK_MARKETS.filter((symbol) => market(symbol)).map((symbol) => (
                <Button key={symbol} small onClick={() => setChosen([symbol])}>
                  {fullName(symbol, lang)}
                </Button>
              ))}
              <Button small kind="quiet" onClick={onPickMarket}>
                {t('moreMarkets')}
              </Button>
            </>
          )}
        </Step>
        <Step
          n={slow ? 2 : 3}
          title={t('stepStart')}
          text={slow ? t('stepStartSlow') : t('stepStartText', { n: live?.marketAgent?.config?.cyclePeriodMinutes ?? 5 })}
          done={false}
          now={aiReady && marketReady}
        >
          <Button kind="primary" icon={Play} busy={starting} disabled={!aiReady || !marketReady} onClick={start}>
            {t('start')}
          </Button>
        </Step>
      </ol>
    </>
  );
}

/** One look goes: the analysts study, the doubter questions them, the leader decides, the safety checks. */
function phaseNow(progress: LiveData['cycleProgress']): number {
  const started = (role: string) => progress?.agentProgress.some((a) => a.agentRole === role && a.status !== 'waiting') ?? false;
  if (progress?.phase === 'voting' || (progress?.phase === 'auditing' && started('meta_agent'))) return 4;
  if (progress?.phase === 'debating' || started('meta_agent')) return 3;
  return started('skeptics') ? 2 : 1;
}

function Phases({ now }: { now: number }) {
  const { t } = useI18n();
  return (
    <ol className="phases">
      {([1, 2, 3, 4] as const).map((n) => (
        <li key={n} className={n < now ? 'phase-done' : n === now ? 'phase-now' : ''} aria-current={n === now ? 'step' : undefined}>
          {t(`phase${n}`)}
        </li>
      ))}
    </ol>
  );
}

function Thinking({ since }: { since: number | null | undefined }) {
  const { t, span } = useI18n();
  const { live, chosen } = useApp();
  const names = useNames();
  const now = useNow();
  const last = live?.status?.lastCycleDuration ?? 0;
  return (
    <>
      <div className="hero-words">
        <h1>{t('thinkingTitle', { markets: names(chosen) })}</h1>
        <p>
          {t('thinkingTime', { time: span(now - (since ?? now)) })}
          {last > 0 && ` · ${t('thinkingLast', { time: span(last) })}`}
        </p>
      </div>
      <Phases now={phaseNow(live?.cycleProgress)} />
    </>
  );
}

function Waiting() {
  const { t, span, ago, why } = useI18n();
  const { live, notify } = useApp();
  const [asked, setAsked] = useState(false);
  const now = useNow();
  const left = (live?.nextCycleAt ?? 0) - now;
  const last = live?.consensus?.timestamp;
  const lookNow = () => {
    setAsked(true);
    api.lookNow().catch((err: unknown) => {
      setAsked(false);
      notify(why(err), true);
    });
  };
  return (
    <>
      <div className="hero-words">
        <h1>{left > 500 ? t('waitingTitle', { time: span(left) }) : t('waitingSoon')}</h1>
        <p>{last ? t('waitingText', { ago: ago(last, now) }) : t('waitingFirst')}</p>
      </div>
      <Button busy={asked} onClick={lookNow}>
        {t('lookNow')}
      </Button>
    </>
  );
}

/** The slow way acts once a week; what the user wants to know is when. */
function Slowly() {
  const { t, lang } = useI18n();
  const { live, chosen } = useApp();
  const looked = live?.trend?.filter((m) => chosen.some((c) => sameMarket(c, m.symbol))) ?? [];
  const next = new Intl.DateTimeFormat(lang === 'zh' ? 'zh-TW' : 'en-GB', { weekday: 'long', month: 'long', day: 'numeric' });
  const WEEK = 7 * 86_400_000;
  return (
    <Said title={t(looked.length < chosen.length ? 'slowFirst' : 'slowTitle')}>
      <p>{t('slowText', { date: next.format((looked[0]?.week ?? mondayOf(Date.now())) + WEEK) })}</p>
    </Said>
  );
}

function Said({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <>
      <div className="hero-words">
        <h1>{title}</h1>
        {children}
      </div>
      {action}
    </>
  );
}

export function StatusHero({ onPickMarket }: { onPickMarket: () => void }) {
  const { t } = useI18n();
  const { stage, mode, way, ai, provider, positions, open, live } = useApp();
  const limit = live?.lossLimit;
  const fell = stage === 'paused' && limit?.stop === 'fall';

  const chosenAi = ai?.chosenByUser ? provider : undefined;
  const connectAi = (
    <Button kind="primary" onClick={() => open('ai')}>
      {t('aiLostButton')}
    </Button>
  );

  return (
    <section className={`hero hero-${stage}`} aria-live="polite">
      <span className="lattice" aria-hidden />
      {mode === 'real' && (
        <span className="narrow-only hero-real">
          <Badge tone="warn">{t('realBadge')}</Badge>
        </span>
      )}
      {stage === 'loading' && <Said title={t('loadingTitle')} />}
      {stage === 'offline' && (
        <Said title={t('offlineTitle')}>
          <p>{t('offlineText', { how: howToStart(t) })}</p>
        </Said>
      )}
      {stage === 'setup' && <Setup onPickMarket={onPickMarket} />}
      {stage === 'account_lost' && (
        <Said
          title={t('accountLostTitle')}
          action={
            <Button kind="primary" onClick={() => open('account')}>
              {t('accountAgain')}
            </Button>
          }
        >
          <p>{t('accountRefused')}</p>
        </Said>
      )}
      {stage === 'ai_lost' && (
        <Said title={t(chosenAi ? 'aiLostTitle' : 'aiNeededTitle')} action={connectAi}>
          <p>
            {chosenAi
              ? t('aiLostText', { name: t(`ai_${chosenAi.id}` as TextKey), state: t(`state_${chosenAi.state}`) })
              : t('stepAiText')}
          </p>
        </Said>
      )}
      {stage === 'no_market' && (
        <Said
          title={t('noMarketTitle')}
          action={
            <Button kind="primary" onClick={onPickMarket}>
              {t('stepMarket')}
            </Button>
          }
        >
          <p>{t('noMarketText')}</p>
        </Said>
      )}
      {stage === 'paused' && (
        <Said title={t(fell ? 'limitFallTitle' : 'pausedTitle')}>
          <p>{fell ? t('limitFallText', { pct: pct(limit.fallPct) }) : t('pausedText')}</p>
          {positions.length > 0 && <p>{t('pausedTrades')}</p>}
        </Said>
      )}
      {stage === 'finishing' && (
        <Said title={t('finishingTitle')}>
          <p>{t('finishingText')}</p>
        </Said>
      )}
      {stage === 'thinking' && <Thinking since={live?.status?.cycleStartedAt} />}
      {stage === 'waiting' && (way === 'trend' ? <Slowly /> : <Waiting key={live?.nextCycleAt ?? 0} />)}
      {(stage === 'waiting' || stage === 'thinking') && (limit?.stop === 'daily_loss' || limit?.stop === 'unknown') && (
        <p className="note note-warn hero-note">
          {limit.stop === 'unknown' ? t('limitUnknown') : t('limitDaily', { pct: pct(limit.dailyPct) })}
        </p>
      )}
    </section>
  );
}
