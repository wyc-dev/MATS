import { X } from 'lucide-react';
import { Fragment, useState } from 'react';
import { price, sameMarket } from '../format';
import { useI18n } from '../i18n';
import { nameOf as fullNameOf, shortOf, tooDear } from '../plain';
import { useApp } from '../state';
import { MarketChart } from './MarketChart';
import { MarketFinder, MarketName } from './MarketFinder';
import { Badge, Change, Confirm, Panel } from './ui';

function ChosenRow({ symbol, shown, onShow, onRemove }: { symbol: string; shown: boolean; onShow: () => void; onRemove: () => void }) {
  const { t, lang } = useI18n();
  const { live, market, positions } = useApp();
  const name = fullNameOf(symbol, lang);
  const now = market(symbol);
  const seen = live?.look.markets.find((m) => sameMarket(m.symbol, symbol));
  const holds = positions.some((p) => sameMarket(p.symbol, symbol));
  return (
    <li className={shown ? 'chosen chosen-shown' : 'chosen'}>
      <button type="button" className="chosen-show" aria-pressed={shown} aria-label={t('showChart', { name })} onClick={onShow}>
        <span className="market-what">
          <MarketName symbol={symbol} />
          {!holds && seen && tooDear(seen) && <span className="too-dear">{t('tooDear')}</span>}
        </span>
        <span className="market-price">
          <span className="figure">{now ? price(now.price) : '—'}</span>
          {now && <Change value={now.priceChangePercent} unit="pct" />}
        </span>
        {holds ? (
          <Badge tone="accent">{t('hasTrade')}</Badge>
        ) : seen ? (
          <Badge>{t(`short_${seen.decision ? shortOf(seen.decision, false) : 'hold'}`)}</Badge>
        ) : (
          <span className="muted chosen-none">{t('notLookedYet')}</span>
        )}
      </button>
      <button type="button" className="icon-button icon-button-quiet" aria-label={t('removeMarket', { name })} title={t('remove')} onClick={onRemove}>
        <X size={16} aria-hidden />
      </button>
    </li>
  );
}

/** Below this many markets the page says how seldom a trade comes. */
const FEW = 5;

/** `chart`: on a phone it opens under the market that was tapped. */
export function MarketPanel({ chart = false }: { chart?: boolean }) {
  const { t, lang } = useI18n();
  const { chosen, setChosen, shown, show, positions, live } = useApp();
  const [removing, setRemoving] = useState<string | null>(null);

  const remove = (symbol: string) => setChosen(chosen.filter((s) => !sameMarket(s, symbol)));
  const askRemove = (symbol: string) =>
    positions.some((p) => sameMarket(p.symbol, symbol)) ? setRemoving(symbol) : remove(symbol);
  const nameOf = (symbol: string) => fullNameOf(symbol, lang);
  const inUse = chosen.filter((symbol) => !live?.look.markets.some((m) => sameMarket(m.symbol, symbol) && tooDear(m))).length;

  return (
    <Panel title={t('marketsTitle')} aside={<Badge>{t('marketsCount', { n: chosen.length })}</Badge>}>
      {chosen.length === 0 ? (
        <p className="muted">{t('marketsNone')}</p>
      ) : (
        <ul className="chosen-list">
          {chosen.map((symbol) => (
            <Fragment key={symbol}>
              <ChosenRow symbol={symbol} shown={sameMarket(symbol, shown)} onShow={() => show(symbol)} onRemove={() => askRemove(symbol)} />
              {chart && sameMarket(symbol, shown) && (
                <li>
                  <MarketChart />
                </li>
              )}
            </Fragment>
          ))}
        </ul>
      )}
      {inUse > 0 && inUse < FEW && <p className="note note-plain">{t('marketsFew')}</p>}
      <div className="add-market" id="add-market">
        <h3>{t('marketsAdd')}</h3>
        <MarketFinder onAdded={show} />
      </div>
      {removing && (
        <Confirm
          title={t('removeMarket', { name: nameOf(removing) })}
          confirm={t('remove')}
          onConfirm={async () => remove(removing)}
          onClose={() => setRemoving(null)}
        >
          <p>{t('removeWithTrade')}</p>
        </Confirm>
      )}
    </Panel>
  );
}

