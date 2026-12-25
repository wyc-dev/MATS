import { X } from 'lucide-react';
import { useState } from 'react';
import { fullName, price, sameMarket, ticker } from '../format';
import { useI18n } from '../i18n';
import { toAction } from '../plain';
import { useApp } from '../state';
import { Chart } from './Chart';
import { MarketFinder, MarketName } from './MarketFinder';
import { Badge, Change, Confirm, Panel } from './ui';

function ChosenRow({ symbol, shown, onShow, onRemove }: { symbol: string; shown: boolean; onShow: () => void; onRemove: () => void }) {
  const { t, lang } = useI18n();
  const { live, market, positions } = useApp();
  const name = fullName(symbol, lang) ?? ticker(symbol);
  const now = market(symbol);
  const decided = live?.consensus?.perSymbolConsensus?.find((v) => sameMarket(v.symbol, symbol))?.action;
  const holds = positions.some((p) => sameMarket(p.symbol, symbol));
  return (
    <li className={shown ? 'chosen chosen-shown' : 'chosen'}>
      <button type="button" className="chosen-show" aria-pressed={shown} aria-label={t('showChart', { name })} onClick={onShow}>
        <MarketName symbol={symbol} />
        <span className="market-price">
          <span className="figure">{now ? price(now.price) : '—'}</span>
          {now && <Change value={now.priceChangePercent} unit="pct" />}
        </span>
        {holds ? (
          <Badge tone="accent">{t('hasTrade')}</Badge>
        ) : decided !== undefined ? (
          <Badge>{t(`short_${toAction(decided)}`)}</Badge>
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

export function MarketPanel() {
  const { t, lang } = useI18n();
  const { chosen, setChosen, positions, market } = useApp();
  const [picked, setPicked] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const shown = picked && chosen.some((s) => sameMarket(s, picked)) ? picked : (chosen[0] ?? 'BTC');

  const remove = (symbol: string) => setChosen(chosen.filter((s) => !sameMarket(s, symbol)));
  const askRemove = (symbol: string) =>
    positions.some((p) => sameMarket(p.symbol, symbol)) ? setRemoving(symbol) : remove(symbol);
  const nameOf = (symbol: string) => fullName(symbol, lang) ?? ticker(symbol);

  return (
    <Panel title={t('marketsTitle')} aside={<Badge>{t('marketsCount', { n: chosen.length })}</Badge>}>
      {chosen.length === 0 ? (
        <p className="muted">{t('marketsNone')}</p>
      ) : (
        <ul className="chosen-list">
          {chosen.map((symbol) => (
            <ChosenRow
              key={symbol}
              symbol={symbol}
              shown={sameMarket(symbol, shown)}
              onShow={() => setPicked(symbol)}
              onRemove={() => askRemove(symbol)}
            />
          ))}
        </ul>
      )}
      <h3 className="chart-title">{nameOf(shown)}</h3>
      <Chart
        symbol={shown}
        name={nameOf(shown)}
        last={market(shown)?.price}
        position={positions.find((p) => sameMarket(p.symbol, shown))}
      />
      <div className="add-market" id="add-market">
        <h3>{t('marketsAdd')}</h3>
        <MarketFinder onAdded={setPicked} />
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

