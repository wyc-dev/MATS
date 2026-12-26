import { price, sameMarket } from '../format';
import { useI18n } from '../i18n';
import { nameOf } from '../plain';
import { useApp } from '../state';
import { Chart } from './Chart';
import { Change, Panel } from './ui';

/** The market that was chosen from the list, with the lines of its open trade. */
export function MarketChart() {
  const { lang } = useI18n();
  const { shown, market, positions } = useApp();
  return <Chart symbol={shown} name={nameOf(shown, lang)} last={market(shown)?.price} position={positions.find((p) => sameMarket(p.symbol, shown))} />;
}

/** On a wide screen it stands beside the list, so that a click is seen at once. */
export function ChartPanel() {
  const { lang } = useI18n();
  const { shown, market } = useApp();
  const now = market(shown);
  return (
    <Panel
      title={nameOf(shown, lang)}
      aside={
        now && (
          <span className="chart-now">
            <span className="figure">{price(now.price)}</span>
            <Change value={now.priceChangePercent} unit="pct" />
          </span>
        )
      }
    >
      <MarketChart />
    </Panel>
  );
}
