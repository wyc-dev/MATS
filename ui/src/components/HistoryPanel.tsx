import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { api } from '../api';
import { fullName, price, ticker, usd } from '../format';
import { useI18n } from '../i18n';
import { closedByWords, closeReason, saysSomething } from '../plain';
import { useApp } from '../state';
import type { TradeRecord } from '../types';
import { SideBadge } from './OpenTrades';
import { AiWords, Badge, Button, Change, Confirm, ExplainButton, IconButton, Panel } from './ui';

const PER_PAGE = 10;

function Words({ title, text }: { title: string; text: string | undefined }) {
  if (!saysSomething(text)) return null;
  return (
    <div>
      <h4>{title}</h4>
      <AiWords words={text} />
    </div>
  );
}

function PastTrade({ trade, onDelete }: { trade: TradeRecord; onDelete: () => void }) {
  const { t, lang, span } = useI18n();
  const exitWords = closedByWords(trade.closeReason) ? trade.exitThesis : undefined;
  const time = new Intl.DateTimeFormat(lang === 'zh' ? 'zh-TW' : 'en-GB', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return (
    <li>
      <details className="past">
        <summary>
          <span className="past-name">
            <strong>{fullName(trade.symbol, lang) ?? ticker(trade.symbol)}</strong>
            <SideBadge side={trade.side} />
          </span>
          <span className="past-time muted">{time.format(trade.closedAt)}</span>
          <span className="past-result">
            <Change value={trade.pnl} />
          </span>
          <ChevronRight size={16} aria-hidden />
        </summary>
        <div className="past-body">
          <dl className="facts">
            <div>
              <dt>{t('entryExit')}</dt>
              <dd>
                <span className="figure">{price(trade.entryPrice)} →</span> <span className="figure">{price(trade.exitPrice)}</span>
              </dd>
            </div>
            <div>
              <dt>{t('size')}</dt>
              <dd className="figure">
                {usd(trade.quantity * trade.entryPrice)} · {trade.leverage}×
              </dd>
            </div>
            <div>
              <dt>{t('openedOn')}</dt>
              <dd className="figure">{time.format(trade.openedAt)}</dd>
            </div>
            <div>
              <dt>{t('heldFor')}</dt>
              <dd className="figure">{span(trade.closedAt - trade.openedAt)}</dd>
            </div>
          </dl>
          <p>
            <Badge>{t(closeReason(trade))}</Badge>
          </p>
          <Words title={t('whyOpened')} text={trade.entryThesis} />
          <Words title={t('whyClosed')} text={exitWords} />
          <Words title={t('learned')} text={trade.postReview} />
          <div className="row row-end">
            <ExplainButton words={[trade.entryThesis, exitWords, trade.postReview].filter(saysSomething)} />
            <Button small kind="quiet" onClick={onDelete}>
              {t('deleteTrade')}
            </Button>
          </div>
        </div>
      </details>
    </li>
  );
}

export function HistoryPanel() {
  const { t } = useI18n();
  const { trades } = useApp();
  const [page, setPage] = useState(0);
  const [deleting, setDeleting] = useState<TradeRecord | null>(null);
  if (trades.length === 0) return null;
  const pages = Math.ceil(trades.length / PER_PAGE);
  const at = Math.min(page, pages - 1);
  return (
    <Panel title={t('historyTitle')} aside={<Badge>{trades.length === 1 ? t('tradesOne') : t('tradesN', { n: trades.length })}</Badge>}>
      <ul className="pasts">
        {trades.slice(at * PER_PAGE, (at + 1) * PER_PAGE).map((trade) => (
          <PastTrade key={trade.id} trade={trade} onDelete={() => setDeleting(trade)} />
        ))}
      </ul>
      {pages > 1 && (
        <nav className="pager" aria-label={t('historyTitle')}>
          <IconButton icon={ChevronLeft} label={t('previous')} disabled={at === 0} onClick={() => setPage(at - 1)} />
          <span className="muted">{t('page', { a: at + 1, b: pages })}</span>
          <IconButton icon={ChevronRight} label={t('next')} disabled={at === pages - 1} onClick={() => setPage(at + 1)} />
        </nav>
      )}
      {deleting && (
        <Confirm
          danger
          title={t('deleteTitle')}
          confirm={t('deleteDo')}
          onConfirm={async () => {
            await api.deleteTrade(deleting.id);
          }}
          onClose={() => setDeleting(null)}
        >
          <p>{t('deleteText')}</p>
        </Confirm>
      )}
    </Panel>
  );
}
