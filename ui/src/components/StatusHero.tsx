import { useState, type ReactNode } from 'react';
import { api } from '../api';
import { fullName, pct, ticker } from '../format';
import { howToStart } from '../plain';
import { useI18n, type TextKey } from '../i18n';
import { useApp, useNow } from '../state';
import type { LiveData } from '../types';
import { Setup } from './Setup';
import { Badge, Button } from './ui';

/** "Bitcoin, Nvidia and gold" is easier than BTC, NVDA, GOLD. */
function useNames() {
  const { lang } = useI18n();
  return (symbols: readonly string[]) => {
    const names = symbols.slice(0, 3).map((s) => fullName(s, lang) ?? ticker(s));
    const rest = symbols.length - names.length;
    return names.join(lang === 'zh' ? '、' : ', ') + (rest > 0 ? ` +${rest}` : '');
  };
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
  const { stage, mode, ai, provider, positions, open, live } = useApp();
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
      {stage === 'setup' && <Setup />}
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
      {stage === 'waiting' && <Waiting key={live?.nextCycleAt ?? 0} />}
      {(stage === 'waiting' || stage === 'thinking') && (limit?.stop === 'daily_loss' || limit?.stop === 'unknown') && (
        <p className="note note-warn hero-note">
          {limit.stop === 'unknown' ? t('limitUnknown') : t('limitDaily', { pct: pct(limit.dailyPct) })}
        </p>
      )}
    </section>
  );
}
