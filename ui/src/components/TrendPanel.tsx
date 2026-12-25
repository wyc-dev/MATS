import { ArrowDown, ArrowUp, Minus } from 'lucide-react';
import { fullName, sameMarket, ticker } from '../format';
import { useI18n } from '../i18n';
import { orderRefused } from '../plain';
import { useApp } from '../state';
import type { Sign, TrendMarket } from '../types';
import { SideBadge } from './OpenTrades';
import { Badge, Button, Empty, Panel } from './ui';
import { SLOW_MARKETS } from './WayPanel';

const SPANS = ['month', 'quarter', 'year'] as const;

function Answer({ span, sign }: { span: (typeof SPANS)[number]; sign: Sign }) {
  const { t } = useI18n();
  const [Icon, text] =
    sign === 1 ? ([ArrowUp, 'trendUp'] as const) : sign === -1 ? ([ArrowDown, 'trendDown'] as const) : ([Minus, sign === 0 ? 'trendSame' : 'trendNone'] as const);
  return (
    <div className={sign === null ? 'answer muted' : 'answer'}>
      <dt>{t(`trend_${span}`)}</dt>
      <dd>
        <Icon size={16} aria-hidden /> {t(text)}
      </dd>
    </div>
  );
}

function Row({ symbol, view, holds, own }: { symbol: string; view: TrendMarket | undefined; holds: boolean; own: boolean }) {
  const { t, lang } = useI18n();
  return (
    <li className="verdict">
      <div className="verdict-head">
        <h3>{fullName(symbol, lang) ?? ticker(symbol)}</h3>
        {own ? null : !view ? (
          <span className="muted">{t('notLookedYet')}</span>
        ) : view.side ? (
          <Badge tone="accent">
            <SideBadge side={view.side} />
          </Badge>
        ) : (
          <Badge>{t('short_hold')}</Badge>
        )}
      </div>
      {view && (
        <dl className="answers">
          {SPANS.map((span) => (
            <Answer key={span} span={span} sign={view[span]} />
          ))}
        </dl>
      )}
      {own ? (
        <p className="muted">{t('ownHere')}</p>
      ) : view?.refused ? (
        <p className="note note-warn">{t('trendRefused', { why: t(orderRefused(view.refused)) })}</p>
      ) : (
        view?.side && !holds && <p className="muted">{t('trendOver')}</p>
      )}
    </li>
  );
}

/** What the slow way sees: three questions for each market. */
export function TrendPanel() {
  const { t } = useI18n();
  const { live, chosen, setChosen, positions } = useApp();
  const tested = chosen.length === SLOW_MARKETS.length && SLOW_MARKETS.every((s) => chosen.some((c) => sameMarket(c, s)));
  return (
    <Panel title={t('trendTitle')} text={t('trendText')}>
      {chosen.length === 0 ? (
        <Empty title={t('noMarketTitle')} />
      ) : (
        <ul className="verdicts">
          {chosen.map((symbol) => (
            <Row
              key={symbol}
              symbol={symbol}
              view={live?.trend?.find((m) => sameMarket(m.symbol, symbol))}
              holds={positions.some((p) => sameMarket(p.symbol, symbol))}
              own={live?.ownTrades?.some((p) => sameMarket(p.symbol, symbol)) ?? false}
            />
          ))}
        </ul>
      )}
      <p className="muted">{t('trendRule')}</p>
      {!tested && chosen.length > 0 && (
        <div className="note note-warn stack">
          <p>{t('trendUntested')}</p>
          <div className="row row-end">
            <Button small onClick={() => setChosen(SLOW_MARKETS)}>
              {t('trendUseTested')}
            </Button>
          </div>
        </div>
      )}
    </Panel>
  );
}
