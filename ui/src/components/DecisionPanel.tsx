import { CircleCheck, CircleSlash } from 'lucide-react';
import { fullName, pct, readable, sameMarket, ticker } from '../format';
import { useI18n } from '../i18n';
import { blockedBy, ownNote, toAction, whyNoAnswer, type Action } from '../plain';
import { useApp, useNow } from '../state';
import { Badge, Empty, ExplainLook, Fold, Panel, type Tone } from './ui';

const TONES: Record<Action, Tone> = { buy: 'accent', sell: 'accent', close: 'warn', hold: 'neutral' };

function Verdict({ symbol }: { symbol: string }) {
  const { t, lang, list } = useI18n();
  const { live, plain } = useApp();
  const consensus = live?.consensus;
  const verdict = consensus?.perSymbolConsensus?.find((v) => sameMarket(v.symbol, symbol));
  const action = toAction(verdict?.action);
  const reason = verdict?.rationale?.trim() ?? '';
  // A note of MATS itself is already in the reader's language; there is no original to show.
  const fixed = ownNote(reason, { t, list }) !== undefined;
  // The audit of this look only: an older one belongs to an older decision.
  const audit = live?.decisionAudit?.findLast(
    (a) => sameMarket(a.symbol, symbol) && consensus && Math.abs(a.timestamp - consensus.timestamp) < 180_000,
  );
  const wanted = action === 'buy' || action === 'sell';
  const blocked = wanted && audit ? blockedBy(audit) : null;
  const own = live?.ownTrades?.some((p) => sameMarket(p.symbol, symbol)) ?? false;
  return (
    <li className="verdict">
      <div className="verdict-head">
        <h3>{fullName(symbol, lang) ?? ticker(symbol)}</h3>
        {verdict ? <Badge tone={TONES[action]}>{t(`short_${action}`)}</Badge> : <span className="muted">{t('notLookedYet')}</span>}
      </div>
      {verdict && (
        <>
          <p className="verdict-line">
            {t(`act_${action}`)}
            {verdict.confidence > 0 && <span className="muted"> · {t('sure', { n: pct(verdict.confidence) })}</span>}
          </p>
          {wanted && audit?.executed && (
            <p className="outcome">
              <CircleCheck size={16} aria-hidden /> {t('traded')}
            </p>
          )}
          {blocked && !own && (
            <p className="outcome outcome-no">
              <CircleSlash size={16} aria-hidden /> {t('notTraded', { why: t(blocked.key) })}
            </p>
          )}
          {reason && plain(reason) && <p className="said">{plain(reason)}</p>}
          {((reason && !fixed) || blocked?.detail) && (
            <Fold title={t(plain(reason) ? 'aiOriginal' : 'aiReason')}>
              {!fixed && <p className="said muted">{readable(reason)}</p>}
              {blocked?.detail && <p className="muted mono">{blocked.detail}</p>}
            </Fold>
          )}
        </>
      )}
      {own && <p className="muted">{t('ownHere')}</p>}
    </li>
  );
}

export function DecisionPanel() {
  const { t, ago } = useI18n();
  const { live, chosen, positions, stage } = useApp();
  const now = useNow(10_000);
  const consensus = live?.consensus;
  const leader = live?.agentThoughts?.find((a) => a.agentRole === 'meta_agent');
  const failed = Boolean(leader?.metadata?.fallback) && !consensus?.perSymbolConsensus?.length;

  // A removed market stays here while its trade is open: the AI still decides about it.
  const held = positions.map((p) => p.symbol).filter((symbol) => !chosen.some((c) => sameMarket(c, symbol)));

  return (
    <Panel
      title={t('decisionTitle')}
      aside={
        consensus && (
          <span className="panel-aside">
            <ExplainLook />
            <span className="muted">{ago(consensus.timestamp, now)}</span>
          </span>
        )
      }
    >
      {!consensus || (stage === 'setup' && !consensus.perSymbolConsensus?.length) ? (
        <Empty title={t('decisionNone')}>{t('decisionNoneText')}</Empty>
      ) : failed ? (
        <p className="note note-warn">
          {t('decisionFailed', { why: whyNoAnswer(leader, t) })}
        </p>
      ) : (
        <ul className="verdicts">
          {[...chosen, ...held].map((symbol) => (
            <Verdict key={symbol} symbol={symbol} />
          ))}
        </ul>
      )}
    </Panel>
  );
}
