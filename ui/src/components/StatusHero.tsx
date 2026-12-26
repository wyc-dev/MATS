import { useState, type ReactNode } from 'react';
import { api } from '../api';
import { pct } from '../format';
import { howToStart, missingAnswer, nameOf, whyNoAnswer } from '../plain';
import { useI18n, type TextKey } from '../i18n';
import { useApp, useNow } from '../state';
import type { LiveData } from '../types';
import { Setup } from './Setup';
import { Badge, Button } from './ui';

/** "Bitcoin, Nvidia and gold" is easier than BTC, NVDA, GOLD. */
function useNames() {
  const { lang } = useI18n();
  return (symbols: readonly string[]) => {
    const names = symbols.slice(0, 3).map((s) => nameOf(s, lang));
    const rest = symbols.length - names.length;
    return names.join(lang === 'zh' ? '、' : ', ') + (rest > 0 ? ` +${rest}` : '');
  };
}

/** One look goes: everybody studies, the Leader decides, the Doubter questions it, the order goes out. */
function phaseNow({ meta_agent: leader, skeptics: doubter }: LiveData['look']['progress']): number {
  if (typeof doubter === 'object') return 4;
  if (doubter) return 3;
  return leader ? 2 : 1;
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

function Thinking({ look }: { look: LiveData['look'] }) {
  const { t, span } = useI18n();
  const { chosen } = useApp();
  const names = useNames();
  const now = useNow();
  const { since, durationMs: last } = look;
  return (
    <>
      <div className="hero-words">
        <h1>{t('thinkingTitle', { markets: names(chosen) })}</h1>
        <p>
          {t('thinkingTime', { time: span(now - (since ?? now)) })}
          {last > 0 && ` · ${t('thinkingLast', { time: span(last) })}`}
        </p>
      </div>
      <Phases now={phaseNow(look.progress)} />
    </>
  );
}

function Waiting() {
  const { t, span, ago, why } = useI18n();
  const { live, notify, positions } = useApp();
  const [asked, setAsked] = useState(false);
  const now = useNow();
  const left = (live?.nextLookAt ?? 0) - now;
  const { at: last = 0, questions = 0, markets = [] } = live?.look ?? {};
  const nothingFits = positions.length === 0 && markets.length > 0 && markets.every(({ barriers: { buy, sell } }) => buy && sell);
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
        <p>{last === 0 ? t('waitingFirst') : t(questions > 0 ? 'waitingText' : nothingFits ? 'waitingClosed' : 'waitingQuiet', { ago: ago(last, now), n: questions })}</p>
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
  const limit = live?.money.limit;
  const fell = stage === 'paused' && limit?.stop === 'fall';
  // With real money nothing is opened before the two who decide have passed their exam.
  const examining = live?.look.markets.find((m) => m.barriers.buy?.rule === 'exam')?.barriers.buy;
  const unanswered = stage === 'waiting' && live ? missingAnswer(live.look) : undefined;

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
      {stage === 'thinking' && live && <Thinking look={live.look} />}
      {stage === 'waiting' && <Waiting key={live?.nextLookAt ?? 0} />}
      {unanswered && <p className="note note-warn hero-note">{t('lookFailed', { why: whyNoAnswer(unanswered, t) })}</p>}
      {(stage === 'waiting' || stage === 'thinking') && (limit?.stop === 'daily_loss' || limit?.stop === 'unknown') && (
        <p className="note note-warn hero-note">
          {limit.stop === 'unknown' ? t('limitUnknown') : t('limitDaily', { pct: pct(limit.dailyPct) })}
        </p>
      )}
      {(stage === 'waiting' || stage === 'thinking') && examining && (
        <p className="note note-warn hero-note">{t('examFirst', { who: t(examining.figures?.['member'] === 'skeptics' ? 'role_skeptics' : 'role_meta_agent') })}</p>
      )}
    </section>
  );
}
