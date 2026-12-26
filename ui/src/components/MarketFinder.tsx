// Every market of Hyperliquid, to search and to add.

import { Plus, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { fullName, nameOf, ticker } from '../../../src/shared/names.ts';
import { matches, price, sameMarket, usd } from '../format';
import { useI18n } from '../i18n';
import { useApp } from '../state';
import type { Category, Market } from '../types';
import { Button, Change } from './ui';

const CATEGORIES = ['crypto', 'stocks', 'indices', 'commodities', 'fx'] as const satisfies readonly Category[];
/** As many markets as MATS studies in one look. */
export const MOST = 10;
const FIRST_ROWS = 6;
/** Most markets cost 0.045 % an order or far less. At 0.09 % few moves are large enough to pay for a trade. */
export const HIGH_FEE = 0.0005;

export function MarketName({ symbol }: { symbol: string }) {
  const { lang } = useI18n();
  const full = fullName(symbol, lang);
  const code = ticker(symbol);
  return (
    <span className="market-name">
      <strong>{full ?? code}</strong>{' '}
      {full && full !== code && <span className="muted">{code}</span>}
    </span>
  );
}

export function MarketFinder({ onAdded }: { onAdded?: (symbol: string) => void }) {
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
    onAdded?.(m.symbol);
  };

  return (
    <div className="finder">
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
          const name = nameOf(m.symbol, lang);
          return (
            <li key={m.symbol} className="market">
              <span className="market-what">
                <MarketName symbol={m.symbol} />
                {m.feeRate !== undefined && <span className="muted">{t(m.feeRate > HIGH_FEE ? 'feesHigh' : 'fees', { money: usd(m.feeRate * 2 * 100) })}</span>}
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
