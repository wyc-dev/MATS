import { api } from '../api';
import { roundUsd } from '../format';
import { useI18n } from '../i18n';
import { useApp } from '../state';
import type { LiveData, Risk } from '../types';
import { Controls } from './Controls';
import { Fold, Panel, Segmented } from './ui';

const RISKS = ['calm', 'balanced', 'bold'] as const satisfies readonly Risk[];

/** No stop-loss is further away than this share of the price. */
const WIDEST_STOP = 0.05;

/** The most one wrong trade costs, as a share of the account. */
export const worstLoss = (live: LiveData | null): number => (live?.marketAgent?.config?.positionSizePct ?? 0) * WIDEST_STOP;

export function RiskPanel() {
  const { t, why } = useI18n();
  const { live, notify } = useApp();
  const config = live?.marketAgent?.config;
  if (!config) return null;
  const equity = live.status?.equity ?? 0;
  const loss = equity * worstLoss(live);
  const change = (risk: Risk) => {
    api.setRisk(risk).catch((err: unknown) => notify(t('notSaved', { why: why(err) }), true));
  };
  return (
    <Panel
      title={t('risk')}
      aside={
        <Segmented label={t('risk')} value={config.risk} options={RISKS.map((value) => ({ value, label: t(`risk_${value}`) }))} onChange={change} />
      }
    >
      <p>
        {!config.risk && `${t('riskOwn')} `}
        {loss > 0 && t('riskLoss', { money: roundUsd(loss) })}
      </p>
      <Fold title={t('riskSelf')}>
        <Controls equity={equity} />
      </Fold>
    </Panel>
  );
}
