import { Bot, Check, CircleAlert, Turtle, UserRound, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { api } from '../api';
import { roundUsd } from '../format';
import { useI18n } from '../i18n';
import { useApp } from '../state';
import type { LiveData, Risk, Way } from '../types';
import { Controls } from './Controls';
import { Button, Confirm, Fold, Panel, Segmented } from './ui';

const WAYS: ReadonlyArray<{ way: Way; icon: LucideIcon; needs: LucideIcon }> = [
  { way: 'trend', icon: Turtle, needs: Check },
  { way: 'ai', icon: Bot, needs: UserRound },
];
const RISKS = ['calm', 'balanced', 'bold'] as const satisfies readonly Risk[];

/** What the slow way was tested with. */
export const SLOW_MARKETS = ['xyz:SP500', 'BTC'];

/** The two ways side by side, each with what it needs and what is known about it. */
export function WayCards({ value, onPick, disabled }: { value: Way | undefined; onPick: (way: Way) => void; disabled?: boolean }) {
  const { t } = useI18n();
  return (
    <div className="ways">
      {WAYS.map(({ way, icon: Icon, needs: Needs }) => (
        <button key={way} type="button" className="way" aria-pressed={way === value} disabled={disabled} onClick={() => onPick(way)}>
          <span className="way-icon">
            <Icon size={26} aria-hidden />
          </span>
          <span className="way-name">
            <strong>{t(`way_${way}`)}</strong>
            <span>{t(`wayText_${way}`)}</span>
          </span>
          <span className="way-facts muted">
            <span>
              <Needs size={15} aria-hidden /> {t(`wayNeeds_${way}`)}
            </span>
            <span>
              <CircleAlert size={15} aria-hidden /> {t(`wayProof_${way}`)}
            </span>
          </span>
        </button>
      ))}
    </div>
  );
}

const TREND_STOP = 0.1;
const AI_STOP = 0.05;
const BOLDNESS: Record<Risk, number> = { calm: 0.5, balanced: 1, bold: 1.5 };

/** The most one wrong trade costs, as a share of the account. The slow rule makes trades smaller where prices swing more. */
export function worstLoss(live: LiveData | null, markets: number): number {
  const config = live?.marketAgent?.config;
  if (config?.way !== 'trend') return (config?.positionSizePct ?? 0) * AI_STOP;
  const most = Math.min(0.5, 1 / Math.max(1, markets));
  return most * BOLDNESS[config.risk ?? 'balanced'] * TREND_STOP;
}

function WayDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const { way, positions, notify } = useApp();
  const [picked, setPicked] = useState<Way>(way);
  const go = async () => {
    if (positions.length > 0) await api.closeAll();
    await api.setWay(picked);
    notify(t('wayChanged', { way: t(`way_${picked}`) }));
  };
  return (
    <Confirm
      title={t('wayChangeTitle')}
      confirm={t('wayUse', { way: t(`way_${picked}`) })}
      disabled={picked === way}
      onConfirm={go}
      onClose={onClose}
    >
      <WayCards value={picked} onPick={setPicked} />
      {picked !== way && positions.length > 0 && <p className="note note-warn">{t('wayChangeClose', { n: positions.length })}</p>}
    </Confirm>
  );
}

export function WayPanel() {
  const { t, why } = useI18n();
  const { live, way, chosen, notify } = useApp();
  const [changing, setChanging] = useState(false);
  const config = live?.marketAgent?.config;
  if (!config) return null;
  const equity = live.status?.equity ?? 0;
  const risk = config.risk ?? (way === 'trend' ? 'balanced' : undefined);
  const loss = equity * worstLoss(live, chosen.length);
  const Icon = way === 'trend' ? Turtle : Bot;
  return (
    <Panel title={t('wayTitle')} aside={<Button onClick={() => setChanging(true)}>{t('change')}</Button>}>
      <div className="way-now">
        <span className="way-icon">
          <Icon size={26} aria-hidden />
        </span>
        <span className="way-name">
          <strong>{t(`way_${way}`)}</strong>
          <span>{t(`wayText_${way}`)}</span>
        </span>
      </div>
      <div className="risk">
        <div className="row">
          <h3>{t('risk')}</h3>
          <Segmented
            label={t('risk')}
            value={risk ?? ''}
            options={RISKS.map((value) => ({ value, label: t(`risk_${value}`) }))}
            onChange={(next) => {
              api.setRisk(next as Risk).catch((err: unknown) => notify(t('notSaved', { why: why(err) }), true));
            }}
          />
        </div>
        <p className="muted">
          {!risk && `${t('riskOwn')} `}
          {loss > 0 && t('riskLoss', { money: roundUsd(loss) })}
        </p>
      </div>
      {way === 'ai' && (
        <Fold title={t('riskSelf')}>
          <Controls equity={equity} />
        </Fold>
      )}
      {changing && <WayDialog onClose={() => setChanging(false)} />}
    </Panel>
  );
}
