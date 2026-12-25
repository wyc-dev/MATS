import { fullName, sameMarket, ticker } from '../format';
import { useI18n } from '../i18n';
import { closeReason } from '../plain';
import { useApp } from '../state';
import type { TradeRecord } from '../types';
import { Change, Empty, Panel, Stat } from './ui';

const sum = (trades: readonly TradeRecord[]) => trades.reduce((total, trade) => total + trade.pnl, 0);

/** Total won or lost since the first trade. Drawn only when there is a line to see. */
function ResultLine({ trades }: { trades: readonly TradeRecord[] }) {
  const { t } = useI18n();
  let total = 0;
  const points = [0, ...trades.toReversed().map((trade) => (total += trade.pnl))];
  const low = Math.min(...points);
  const high = Math.max(...points);
  const y = (value: number) => 4 + ((high - value) / (high - low || 1)) * 72;
  const x = (i: number) => (i / (points.length - 1)) * 100;
  return (
    <svg className="result-line" viewBox="0 0 100 80" preserveAspectRatio="none" role="img" aria-label={t('resultLine', { n: trades.length })}>
      <line className="zero" x1={0} x2={100} y1={y(0)} y2={y(0)} vectorEffect="non-scaling-stroke" />
      <polyline points={points.map((value, i) => `${x(i)},${y(value)}`).join(' ')} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Losses({ title, trades, nameOf }: { title: string; trades: readonly TradeRecord[]; nameOf: (trade: TradeRecord) => string }) {
  const { t } = useI18n();
  const groups = new Map<string, { lost: number; n: number }>();
  for (const trade of trades) {
    const name = nameOf(trade);
    const group = groups.get(name) ?? { lost: 0, n: 0 };
    groups.set(name, { lost: group.lost + trade.pnl, n: group.n + 1 });
  }
  const rows = [...groups].sort((a, b) => a[1].lost - b[1].lost).slice(0, 5);
  const worst = rows[0]?.[1].lost ?? 0;
  return (
    <div>
      <h4>{title}</h4>
      <ul className="losses">
        {rows.map(([name, { lost, n }]) => (
          <li key={name}>
            <span>{name}</span>
            <span className="losses-n muted">{n === 1 ? t('tradesOne') : t('tradesN', { n })}</span>
            <Change value={lost} />
            <span className="losses-bar" aria-hidden>
              <span style={{ width: `${worst ? (lost / worst) * 100 : 0}%` }} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ResultsPanel() {
  const { t, lang } = useI18n();
  const { trades, chosen } = useApp();
  if (trades.length === 0) {
    return (
      <Panel title={t('resultsTitle')}>
        <Empty title={t('resultsNone')}>{t('resultsNoneText')}</Empty>
      </Panel>
    );
  }
  const won = trades.filter((trade) => trade.pnl > 0);
  const lost = trades.filter((trade) => trade.pnl < 0);
  const averageWin = won.length ? sum(won) / won.length : null;
  const averageLoss = lost.length ? sum(lost) / lost.length : null;
  const payoff = averageWin && averageLoss ? averageWin / -averageLoss : null;
  const marketName = (trade: TradeRecord) => {
    const symbol = chosen.find((s) => sameMarket(s, trade.symbol)) ?? trade.symbol;
    return fullName(symbol, lang) ?? ticker(symbol);
  };
  return (
    <Panel title={t('resultsTitle')}>
      <p className="muted">{t('totalResult')}</p>
      <p className="balance">
        <Change value={sum(trades)} />
      </p>
      {trades.length > 2 && <ResultLine trades={trades} />}
      <dl className="stats stats-3">
        <Stat label={t('winners')}>
          <span className="figure">{t('winnersValue', { a: won.length, b: trades.length })}</span>
        </Stat>
        <Stat label={t('avgWin')}>{averageWin === null ? '—' : <Change value={averageWin} />}</Stat>
        <Stat label={t('avgLoss')}>{averageLoss === null ? '—' : <Change value={averageLoss} />}</Stat>
      </dl>
      {payoff !== null && <p className="muted">{t('payoffGood', { x: payoff.toFixed(payoff < 0.1 ? 2 : 1) })}</p>}
      <h3>{t('whyLost')}</h3>
      {lost.length === 0 ? (
        <p className="muted">{t('noLoss')}</p>
      ) : (
        <div className="loss-groups">
          <Losses title={t('byReason')} trades={lost} nameOf={(trade) => t(closeReason(trade))} />
          <Losses title={t('byMarket')} trades={lost} nameOf={marketName} />
        </div>
      )}
    </Panel>
  );
}
