import { ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { pct } from '../format';
import { useI18n } from '../i18n';
import { useApp } from '../state';
import type { LiveData, VersionState } from '../types';
import { Button, Confirm, Fold, Panel } from './ui';

function learned(live: LiveData | null) {
  const imagined = live?.olrState?.shadowStats?.reduce((sum, s) => sum + s.totalOpened, 0) ?? 0;
  const odds = live?.olrState?.symbols.reduce((sum, s) => sum + s.longSamples + s.shortSamples, 0) ?? 0;
  return [
    ['learn_trades', live?.patternTagStats?.totalRecords ?? 0],
    ['learn_imagined', imagined],
    ['learn_odds', odds],
    ['learn_groups', live?.rilState?.patternCount ?? 0],
    ['learn_losing', live?.advancedLearning?.antiPattern?.clusterCount ?? 0],
  ] as const;
}

export function AdvancedPanel() {
  const { t } = useI18n();
  const { live, way, notify } = useApp();
  const [version, setVersion] = useState<VersionState | null>(null);
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    void api.version().then(setVersion, () => undefined);
  }, []);

  const genome = version?.activeGenome;
  const limit = live?.lossLimit;
  const rules = (
    <ul className="rules">
      {limit && (
        <li>
          <ShieldCheck size={16} aria-hidden /> {t('rule4', { a: pct(limit.dailyPct), b: pct(limit.fallPct) })}
        </li>
      )}
      {(way === 'ai' ? (['rule1', 'rule2', 'rule3'] as const) : (['rule1', 'rule2'] as const)).map((key) => (
        <li key={key}>
          <ShieldCheck size={16} aria-hidden /> {t(key)}
        </li>
      ))}
    </ul>
  );
  return (
    <Panel title={t(way === 'ai' ? 'advancedTitle' : 'rulesTitle')} text={way === 'ai' ? t('advancedText') : undefined}>
      <div className="folds">
        {way === 'ai' && (
          <Fold title={t('learnTitle')}>
            <dl className="lines">
              {learned(live).map(([key, n]) => (
                <div key={key}>
                  <dt>{t(key)}</dt>
                  <dd className="figure">{n.toLocaleString('en-US')}</dd>
                </div>
              ))}
            </dl>
          </Fold>
        )}
        {way === 'ai' && genome && (
          <Fold title={`${t('versionTitle')} · ${t('versionNow', { n: genome.version })}`}>
            <p>{t('versionTrades', { n: version.liveMonitor.trades })}</p>
            {genome.parentVersion === null ? (
              <p className="muted">{t('versionFirst')}</p>
            ) : (
              <>
                <p className="muted">{t('versionAuto', { n: version.rollbackPolicy.minLiveTrades })}</p>
                <div className="row row-end">
                  <Button small onClick={() => setAsking(true)}>
                    {t('versionBack')}
                  </Button>
                </div>
              </>
            )}
          </Fold>
        )}
        {way === 'ai' ? <Fold title={t('rulesTitle')}>{rules}</Fold> : rules}
      </div>
      {asking && (
        <Confirm
          title={t('versionBackTitle')}
          confirm={t('versionBack')}
          onConfirm={async () => {
            await api.previousVersion();
            setVersion(await api.version());
            notify(t('versionBackDone'));
          }}
          onClose={() => setAsking(false)}
        >
          <p>{t('versionBackText')}</p>
        </Confirm>
      )}
    </Panel>
  );
}
