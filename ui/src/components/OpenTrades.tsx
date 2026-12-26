import { TrendingDown, TrendingUp } from 'lucide-react';
import { useState } from 'react';
import { api } from '../api';
import { pctChange, price, readable, usd, usdChange } from '../format';
import { useI18n } from '../i18n';
import { nameOf } from '../plain';
import { useApp, useNow } from '../state';
import type { Position } from '../types';
import { AiWords, Badge, Button, Change, Confirm, Empty, ExplainButton, Fold, Panel, Term } from './ui';

export function SideBadge({ side, explained }: { side: Position['side']; explained?: boolean }) {
  const { t } = useI18n();
  const Icon = side === 'buy' ? TrendingUp : TrendingDown;
  const word = side === 'buy' ? 'sideBuy' : 'sideSell';
  return (
    <span className="side">
      <Icon size={15} aria-hidden /> {explained ? <Term word={word} /> : t(word)}
    </span>
  );
}

/** Where the price is between the stop-loss (left) and the target (right). Works for both directions. */
function Track({ position }: { position: Position }) {
  const { t } = useI18n();
  const { stopLossPrice: stop, takeProfitPrice: target, averageEntryPrice: entry, currentPrice: now } = position;
  if (!stop || !target || stop === target) return null;
  const at = (value: number) => Math.min(100, Math.max(0, ((value - stop) / (target - stop)) * 100));
  const [from, to] = [at(entry), at(now)];
  return (
    <div className="track" aria-hidden>
      <div className="track-line">
        <span
          className={`track-run ${to >= from ? 'track-up' : 'track-down'}`}
          style={{ left: `${Math.min(from, to)}%`, width: `${Math.abs(to - from)}%` }}
        />
        <span className="track-entry" style={{ left: `${from}%` }} />
        <span className="track-now" style={{ left: `${to}%` }} />
      </div>
      <div className="track-ends muted">
        <span>{t('stop')}</span>
        <span>{t('target')}</span>
      </div>
    </div>
  );
}

function Trade({ position, onClose }: { position: Position; onClose: () => void }) {
  const { t, lang, ago } = useI18n();
  const now = useNow(10_000);
  const { stopLossPrice: stop, takeProfitPrice: target } = position;
  const why = position.entryThesis?.trim();
  const keep = position.holdReason?.trim();
  const deposit = (position.quantity * position.averageEntryPrice) / (position.leverage || 1);
  return (
    <li className="trade">
      <div className="trade-head">
        <div>
          <h3>{nameOf(position.symbol, lang)}</h3>
          <SideBadge side={position.side} explained />
        </div>
        <div className="trade-result">
          <Change value={position.unrealizedPnl} />
          {deposit > 0 && <span className="muted">{t('ofDeposit', { pct: pctChange((position.unrealizedPnl / deposit) * 100) })}</span>}
        </div>
      </div>
      <Track position={position} />
      <dl className="facts">
        <div>
          <dt>{t('opened')}</dt>
          <dd className="figure">{price(position.averageEntryPrice)}</dd>
        </div>
        <div>
          <dt>{t('now')}</dt>
          <dd className="figure">{price(position.currentPrice)}</dd>
        </div>
        <div>
          <dt>
            <Term word="stop" />
          </dt>
          <dd className="figure">{stop ? price(stop) : '—'}</dd>
        </div>
        <div>
          <dt>
            <Term word="target" />
          </dt>
          <dd className="figure">{target ? price(target) : '—'}</dd>
        </div>
      </dl>
      {!stop && <p className="note note-warn">{t('noStop')}</p>}
      {why && (
        <Fold title={t('whyOpened')}>
          <AiWords words={why} />
          {position.wrongIf && <p className="muted">{t('wrongIf', { what: readable(position.wrongIf) })}</p>}
          {keep && keep !== why && (
            <div>
              <h4>{t('whyKept')}</h4>
              <AiWords words={keep} />
            </div>
          )}
          <ExplainButton words={[why, keep].filter((w) => w !== undefined)} />
        </Fold>
      )}
      <div className="row">
        <span className="muted">
          <Term word="size" /> <span className="figure">{usd(position.quantity * position.currentPrice)}</span> · <Term word="deposit" />{' '}
          <span className="figure">{usd(deposit)}</span> · {t('openedAgo', { ago: ago(position.openedAt, now) })}
        </span>
        <Button small className="at-end" onClick={onClose}>
          {t('closeTrade')}
        </Button>
      </div>
    </li>
  );
}

export function OpenTrades() {
  const { t, lang, list } = useI18n();
  const { live, positions, notify } = useApp();
  const [closing, setClosing] = useState<string | 'all' | null>(null);
  const total = positions.reduce((sum, p) => sum + p.unrealizedPnl, 0);
  const one = positions.find((p) => p.symbol === closing);
  const name = one ? nameOf(one.symbol, lang) : '';
  const own = live?.ownTrades.map((p) => nameOf(p.symbol, lang)) ?? [];

  return (
    <Panel
      title={t('tradesTitle')}
      aside={
        positions.length > 1 ? (
          <Button small onClick={() => setClosing('all')}>
            {t('closeAll')}
          </Button>
        ) : (
          positions.length === 1 && <Badge>1</Badge>
        )
      }
    >
      {positions.length === 0 ? (
        <Empty title={t('tradesNone')}>{t('tradesNoneText')}</Empty>
      ) : (
        <ul className="trades">
          {positions.map((p) => (
            <Trade key={p.id} position={p} onClose={() => setClosing(p.symbol)} />
          ))}
        </ul>
      )}
      {own.length > 0 && <p className="muted">{t('ownTrades', { list: list(own) })}</p>}
      {closing === 'all' && (
        <Confirm
          title={t('closeAllTitle', { n: positions.length })}
          confirm={t('closeAll')}
          cancel={t('closeKeep')}
          onConfirm={async () => {
            await api.closeAll();
          }}
          onClose={() => setClosing(null)}
        >
          <p>{t('closeText', { money: usdChange(total) })}</p>
        </Confirm>
      )}
      {one && (
        <Confirm
          title={t('closeTitle', { name })}
          confirm={t('closeDo')}
          cancel={t('closeKeep')}
          onConfirm={async () => {
            await api.closeTrade(one.symbol);
            notify(t('closed', { name }));
          }}
          onClose={() => setClosing(null)}
        >
          <p>{t('closeText', { money: usdChange(one.unrealizedPnl) })}</p>
        </Confirm>
      )}
    </Panel>
  );
}
