import { CircleCheck, CircleSlash } from 'lucide-react';
import { pct, readable, sameMarket } from '../format';
import { useI18n } from '../i18n';
import { closedNow, nameOf, outcomeOf, shortOf, tooDear, whyNoAnswer, type Short } from '../plain';
import { useApp, useNow } from '../state';
import { Badge, Empty, Panel, type Tone } from './ui';

const TONES: Record<Short, Tone> = { buy: 'accent', sell: 'accent', close: 'warn', hold: 'neutral', keep: 'neutral', not: 'neutral' };

/** The markets of which there is nothing to say but that the team waits: named together, so that the others stand out. */
function Waiting({ symbols }: { symbols: readonly string[] }) {
  const { t, lang } = useI18n();
  return (
    <li className="verdict">
      <div className="verdict-head">
        <h3>{t('marketsWaiting', { n: symbols.length })}</h3>
        <span className="verdict-marks">
          <Badge>{t('short_hold')}</Badge>
        </span>
      </div>
      <p className="said">{t('clear_no_reason')}</p>
      <p className="muted">{symbols.map((s) => nameOf(s, lang)).join(t('andList'))}</p>
    </li>
  );
}

function Verdict({ symbol }: { symbol: string }) {
  const i18n = useI18n();
  const { t, lang, ago } = i18n;
  const { live, positions } = useApp();
  const now = useNow(10_000);
  const view = live?.look.markets.find((m) => sameMarket(m.symbol, symbol));
  const decision = view?.decision;
  const running = positions.some((p) => sameMarket(p.symbol, symbol));
  const own = live?.ownTrades.some((p) => sameMarket(p.symbol, symbol)) ?? false;
  const outcome = decision ? outcomeOf(decision, i18n) : null;
  // With an open trade there is always something to decide.
  const closed = view && !running && !own ? closedNow(view, i18n) : null;
  const action = decision?.action === 'hold' && running ? 'keep' : decision?.action;
  const short = decision && shortOf(decision, running);
  return (
    <li className="verdict">
      <div className="verdict-head">
        <h3>{nameOf(symbol, lang)}</h3>
        <span className="verdict-marks">
          {view?.condition && <Badge>{t(`is_${view.condition}`)}</Badge>}
          {short && <Badge tone={TONES[short]}>{t(`short_${short}`)}</Badge>}
          {!view && <span className="muted">{t('notLookedYet')}</span>}
        </span>
      </div>
      {decision && action && (
        <>
          <p className="verdict-line">
            {t(`act_${action}`)}
            <span className="muted">
              {decision.strength > 0 && ` · ${t('sure', { n: pct(decision.strength) })}`} · {ago(decision.at, now)}
            </span>
          </p>
          {decision.clear && !decision.why && <p className="said">{t(`clear_${decision.clear}`)}</p>}
          {decision.why && <p className="said">{readable(decision.why)}</p>}
          {decision.wrongIf && action !== 'hold' && <p className="muted">{t('wrongIf', { what: readable(decision.wrongIf) })}</p>}
          {outcome && (
            <p className={outcome.done ? 'outcome' : 'outcome outcome-no'}>
              {outcome.done ? <CircleCheck size={16} aria-hidden /> : <CircleSlash size={16} aria-hidden />} {outcome.text}
            </p>
          )}
        </>
      )}
      {own ? (
        <p className="muted">{t('ownHere')}</p>
      ) : closed ? (
        <p className={view && tooDear(view) ? 'note note-warn' : 'muted'}>{closed}</p>
      ) : (
        view && !decision && <p className="muted">{t('notDecided')}</p>
      )}
    </li>
  );
}

export function DecisionPanel() {
  const i18n = useI18n();
  const { t, ago } = i18n;
  const { live, chosen, positions } = useApp();
  const now = useNow(10_000);
  const look = live?.look;
  if (!look) return null;
  const answers = look.members.filter((m) => m.at >= look.at);
  const decided = answers.some((m) => m.member === 'meta_agent' && !m.failure);
  const failure = decided ? undefined : answers.find((m) => m.failure)?.failure;
  // A removed market stays here while its trade is open: the team still decides about it.
  const held = positions.map((p) => p.symbol).filter((symbol) => !chosen.some((c) => sameMarket(c, symbol)));
  const waits = (symbol: string) => {
    const view = look.markets.find((m) => sameMarket(m.symbol, symbol));
    const taken = [...positions, ...(live?.ownTrades ?? [])].some((p) => sameMarket(p.symbol, symbol));
    return view?.decision?.clear === 'no_reason' && !taken && !closedNow(view, i18n);
  };
  const waiting = chosen.filter(waits);
  const together = waiting.length > 1 ? waiting : [];
  return (
    <Panel title={t('decisionTitle')} aside={look.at > 0 && <span className="muted">{ago(look.at, now)}</span>}>
      {look.at === 0 ? (
        <Empty title={t('decisionNone')}>{t('decisionNoneText')}</Empty>
      ) : (
        <>
          {failure && <p className="note note-warn">{t('decisionFailed', { why: whyNoAnswer(failure, t) })}</p>}
          {look.since === null && look.questions === 0 && <p className="note note-plain">{t('nobodyAsked')}</p>}
          <ul className="verdicts">
            {[...chosen, ...held].filter((symbol) => !together.includes(symbol)).map((symbol) => (
              <Verdict key={symbol} symbol={symbol} />
            ))}
            {together.length > 0 && <Waiting symbols={together} />}
          </ul>
        </>
      )}
    </Panel>
  );
}
