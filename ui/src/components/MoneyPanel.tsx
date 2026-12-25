import { useState } from 'react';
import { usd } from '../format';
import { useI18n } from '../i18n';
import { useApp } from '../state';
import type { TradeMode } from '../types';
import { ModeDialog } from './AccountDialog';
import { Change, Panel, Segmented, Stat } from './ui';

export function MoneyPanel() {
  const { t } = useI18n();
  const { live, mode, account, open, positions, trades } = useApp();
  const [switchTo, setSwitchTo] = useState<TradeMode | null>(null);
  const status = live?.status;
  const equity = status?.equity ?? null;
  const free = status?.balance ?? null;
  const real = mode === 'real';

  // Hyperliquid tells the balance but not the result, so a real result is added up from the trades.
  const began = live?.portfolio?.initialBalance;
  const result = real
    ? trades.reduce((sum, trade) => sum + trade.pnl, 0) + positions.reduce((sum, p) => sum + p.unrealizedPnl, 0)
    : equity !== null && began
      ? equity - began
      : 0;

  const pick = (next: TradeMode) => (next === 'real' && account?.state !== 'ready' ? open('account') : setSwitchTo(next));

  return (
    <Panel
      title={t(real ? 'realAccount' : 'practiceAccount')}
      aside={
        <Segmented
          label={t('moneyKind')}
          value={mode}
          options={[
            { value: 'paper', label: t('practice') },
            { value: 'real', label: t('realMoney') },
          ]}
          onChange={pick}
        />
      }
    >
      <p className="balance figure">{equity === null ? '—' : usd(equity)}</p>
      {real && equity === null && <p className="note note-warn">{t('balanceUnknown')}</p>}
      <dl className="stats stats-3">
        <Stat label={t('freeToUse')}>
          <span className="figure">{free === null ? '—' : usd(free)}</span>
        </Stat>
        <Stat label={t('inTrades')}>
          <span className="figure">{free === null || equity === null ? '—' : usd(Math.max(0, equity - free))}</span>
        </Stat>
        <Stat label={t('resultSoFar')}>
          <Change value={result} />
        </Stat>
      </dl>
      {switchTo && <ModeDialog to={switchTo} onClose={() => setSwitchTo(null)} />}
    </Panel>
  );
}
