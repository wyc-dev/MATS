import { ShieldCheck } from 'lucide-react';
import { pct } from '../format';
import { useI18n } from '../i18n';
import { useApp } from '../state';
import { Fold, Panel } from './ui';
import { Upgrades } from './Upgrades';

/** How the team gets better, and what no agent can change. */
export function AdvancedPanel() {
  const { t } = useI18n();
  const { live } = useApp();
  if (!live) return null;
  const { limit } = live.money;
  const judged = live.team.reduce((sum, a) => sum + (a.record?.judged ?? 0), 0);
  const passed = live.team.filter((a) => a.exam?.safe && a.exam.score >= 0.8).length;
  const improved =
    live.team.reduce((sum, a) => sum + a.versions.filter((v) => v.why === 'exam' || v.why === 'record').length, 0) + live.upgrades.steps.filter((s) => s.state === 'trial' || s.state === 'kept').length;
  return (
    <Panel title={t('advancedTitle')} text={t('advancedText')}>
      <dl className="stats stats-3">
        <Stat3 label={t('judgedViews')} value={judged.toLocaleString('en-US')} />
        <Stat3 label={t('examsPassed')} value={t('winnersValue', { a: passed, b: 7 })} />
        <Stat3 label={t('notesImproved')} value={improved.toLocaleString('en-US')} />
      </dl>
      <Upgrades />
      <div className="folds">
        <Fold title={t('betterTitle')}>
          <ol className="points">
            {(['better1', 'better2', 'better3'] as const).map((key) => (
              <li key={key}>{t(key)}</li>
            ))}
          </ol>
        </Fold>
        <Fold title={t('rulesTitle')}>
          <ul className="rules">
            <li>
              <ShieldCheck size={16} aria-hidden /> {t('rule4', { a: pct(limit.dailyPct), b: pct(limit.fallPct) })}
            </li>
            {(['rule1', 'rule2', 'rule3', 'rule5'] as const).map((key) => (
              <li key={key}>
                <ShieldCheck size={16} aria-hidden /> {t(key)}
              </li>
            ))}
          </ul>
        </Fold>
      </div>
    </Panel>
  );
}

function Stat3({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <dt>{label}</dt>
      <dd className="figure">{value}</dd>
    </div>
  );
}
