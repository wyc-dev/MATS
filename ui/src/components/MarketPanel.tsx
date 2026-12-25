import { Plus, Search, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { fullName, matches, price, sameMarket, ticker, usd } from '../format';
import { useI18n } from '../i18n';
import { toAction } from '../plain';
import { useApp } from '../state';
import type { Category, Market } from '../types';
import { Chart } from './Chart';
import { Badge, Button, Change, Confirm, Panel } from './ui';

const CATEGORIES = ['crypto', 'stocks', 'indices', 'commodities', 'fx'] as const satisfies readonly Category[];
const MOST = 10;
const FIRST_ROWS = 6;

function Name({ symbol }: { symbol: string }) {
  const { lang } = useI18n();
  const full = fullName(symbol, lang);
  const code = ticker(symbol);
  return (
    <span className="market-name">
      <strong>{full ?? code}</strong>
      {full && full !== code && <span className="muted">{code}</span>}
    </span>
  );
}

function ChosenRow({ symbol, shown, onShow, onRemove }: { symbol: string; shown: boolean; onShow: () => void; onRemove: () => void }) {
  const { t, lang } = useI18n();
  const { live, way, market, positions } = useApp();
  const name = fullName(symbol, lang) ?? ticker(symbol);
  const now = market(symbol);
  const decided =
    way === 'trend'
      ? live?.trend?.find((m) => sameMarket(m.symbol, symbol))?.side
      : live?.consensus?.perSymbolConsensus?.find((v) => sameMarket(v.symbol, symbol))?.action;
  const holds = positions.some((p) => sameMarket(p.symbol, symbol));
  return (
    <li className={shown ? 'chosen chosen-shown' : 'chosen'}>
      <button type="button" className="chosen-show" aria-pressed={shown} aria-label={t('showChart', { name })} onClick={onShow}>
        <Name symbol={symbol} />
        <span className="market-price">
          <span className="figure">{now ? price(now.price) : '—'}</span>
          {now && <Change value={now.priceChangePercent} unit="pct" />}
        </span>
        {holds ? (
          <Badge tone="accent">{t('hasTrade')}</Badge>
        ) : decided !== undefined ? (
          <Badge>{t(`short_${way === 'trend' ? 'hold' : toAction(decided ?? undefined)}`)}</Badge>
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

function MarketList({ onAdded }: { onAdded: (symbol: string) => void }) {
  const { t, lang } = useI18n();
  const { markets, marketsFailed, reloadMarkets, chosen, setChosen, notify } = useApp();
  const [category, setCategory] = useState<Category | 'all'>('all');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState(FIRST_ROWS);

  // Searching looks everywhere, whatever tab is open.
  const found = useMemo(
    () =>
      (markets ?? []).filter((m) =>
        query.trim() ? matches(m.symbol, m.keywords, query) : category === 'all' || m.category === category,
      ),
    [markets, category, query],
  );

  const add = (m: Market) => {
    if (chosen.length >= MOST) return notify(t('marketsFull'), true);
    setChosen([...chosen, m.symbol]);
    onAdded(m.symbol);
  };

  return (
    <div className="finder" id="add-market">
      <h3>{t('marketsAdd')}</h3>
      <label className="search">
        <Search size={16} aria-hidden />
        <input
          type="search"
          value={query}
          placeholder={t('search')}
          aria-label={t('marketsAdd')}
          onChange={(e) => {
            setQuery(e.target.value);
            setRows(FIRST_ROWS);
          }}
        />
      </label>
      {!query.trim() && (
        <div className="chips" role="group" aria-label={t('marketsAdd')}>
          {(['all', ...CATEGORIES] as const).map((c) => (
            <button
              key={c}
              type="button"
              className="chip"
              aria-pressed={c === category}
              onClick={() => {
                setCategory(c);
                setRows(FIRST_ROWS);
              }}
            >
              {t(c === 'all' ? 'catAll' : c)}
            </button>
          ))}
        </div>
      )}
      {!markets && !marketsFailed && <p className="muted">{t('marketsLoading')}</p>}
      {!markets && marketsFailed && (
        <p className="note note-warn">
          {t('marketsFailed')}{' '}
          <Button small onClick={reloadMarkets}>
            {t('retry')}
          </Button>
        </p>
      )}
      {markets && found.length === 0 && <p className="muted">{t('searchNone', { q: query.trim() })}</p>}
      <ul className="markets">
        {found.slice(0, rows).map((m) => {
          const has = chosen.some((symbol) => sameMarket(symbol, m.symbol));
          const name = fullName(m.symbol, lang) ?? ticker(m.symbol);
          return (
            <li key={m.symbol} className="market">
              <span className="market-what">
                <Name symbol={m.symbol} />
                {m.feeRate !== undefined && <span className="muted">{t('fees', { money: usd(m.feeRate * 2 * 100) })}</span>}
              </span>
              <span className="market-price">
                <span className="figure">{price(m.price)}</span>
                <Change value={m.priceChangePercent} unit="pct" />
              </span>
              {has ? (
                <span className="market-has muted">{t('added')}</span>
              ) : (
                <Button small icon={Plus} aria-label={`${t('add')} ${name}`} onClick={() => add(m)}>
                  {t('add')}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {found.length > rows && (
        <Button kind="quiet" className="more" onClick={() => setRows((n) => n + 12)}>
          {t('showMore')}
        </Button>
      )}
    </div>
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
      <MarketList onAdded={setPicked} />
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

