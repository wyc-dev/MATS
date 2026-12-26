import { Lock } from 'lucide-react';
import { api } from '../api';
import { pct } from '../format';
import { useI18n } from '../i18n';
import { useApp, useNow } from '../state';
import type { Upgrade, UpgradeState } from '../types';
import { Badge, Button, Switch, useBusy, type BadgeProps } from './ui';

const BADGES: Record<UpgradeState, BadgeProps> = {
  offered: { strong: true },
  testing: { signal: 'good', busy: true },
  trial: { signal: 'warn' },
  kept: { signal: 'good' },
  back: {},
  refused: {},
};

function Step({ step }: { step: Upgrade }) {
  const { t, why, ago } = useI18n();
  const { notify, live } = useApp();
  const now = useNow(60_000);
  const [busy, run] = useBusy();
  const doing = (work: Promise<unknown>) => run(() => work.then(() => undefined, (err: unknown) => notify(why(err), true)));
  const { state, scores } = step;
  return (
    <li>
      <div>
        <p className="upgrades-name">
          <strong>{step.kind === 'model' ? t('upModel', { to: step.to ?? '', from: step.from ?? '' }) : step.title || t('upProgram')}</strong>
          <Badge {...BADGES[state]}>{t(`up_${state}`)}</Badge>
        </p>
        {step.kind === 'code' && step.detail && !step.why && <p>{step.detail}</p>}
        <p className="muted">
          {[ago(step.since ?? step.at, now), scores && t('upScores', { a: scores.before === null ? '—' : pct(scores.before), b: pct(scores.after) }), step.why && t(`upWhy_${step.why}`)]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </div>
      {state === 'offered' && (
        <Button small kind="primary" busy={busy !== null} disabled={live?.paused || live?.upgrades.busy !== null} onClick={() => void doing(api.acceptUpgrade(step.id))}>
          {t('upTry')}
        </Button>
      )}
      {(state === 'trial' || state === 'kept') && step.why !== 'gone' && (
        <Button small kind="quiet" busy={busy !== null} onClick={() => void doing(api.takeBackUpgrade(step.id))}>
          {t('upBack')}
        </Button>
      )}
    </li>
  );
}

/** Newer AI models, and changes MATS has made to its own program: the switch, what is going on, and the way back. */
export function Upgrades() {
  const { t, why, ago } = useI18n();
  const { live, notify } = useApp();
  const now = useNow(60_000);
  if (!live) return null;
  const { steps, busy, obstacle, lookedAt } = live.upgrades;
  const { autoUpgrade } = live.settings;
  const failed = (err: unknown) => notify(why(err), true);
  const doing = busy && (busy.member ? t('upExamOf', { who: t(`role_${busy.member}`) }) : t(`upStage_${busy.stage}`));
  return (
    <div className="upgrades stack">
      <div className="row">
        <h3>{t('upTitle')}</h3>
        <Switch bare label={t('upTitle')} checked={autoUpgrade} onChange={(on) => void api.set({ autoUpgrade: on }).catch(failed)} />
      </div>
      <p>{t('upText')}</p>
      <p className="muted upgrades-lock">
        <Lock size={16} aria-hidden /> {t('upLocked')}
      </p>
      {steps.length > 0 && (
        <ul className="days">
          {steps.map((step) => (
            <Step key={step.id} step={step} />
          ))}
        </ul>
      )}
      <div className="row">
        <p className="muted" aria-live="polite">
          {doing ?? (lookedAt ? t('upLooked', { ago: ago(lookedAt, now) }) : t('upNever'))}
          {autoUpgrade && obstacle && ` ${t(`upNo_${obstacle}`)}`}
        </p>
        <Button small busy={busy !== null} disabled={live.paused} onClick={() => void api.lookForUpgrades().catch(failed)}>
          {t('upLook')}
        </Button>
      </div>
      {autoUpgrade && <p className="muted">{t('upCost')}</p>}
    </div>
  );
}
