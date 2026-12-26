import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api } from '../api';
import { pct, pctChange, readable, sameMarket } from '../format';
import { useI18n, type TextKey } from '../i18n';
import { hasVoice, isMember, nameOf, ROLES, whyNoAnswer } from '../plain';
import { useApp, useNow } from '../state';
import type { Agent, Member, ModelInfo, ProviderId, Role, Said } from '../types';
import { Badge, Button, Fold, Panel, Stat, Term, useBusy, type Tone } from './ui';

/** The models of every connected AI, asked for once someone opens a member. */
function useModels() {
  const { ai } = useApp();
  const [models, setModels] = useState<ModelInfo[] | null>(null);
  const ready = ai?.providers.filter((p) => p.state === 'ready').map((p) => p.id).join() ?? '';
  const load = useCallback(() => {
    const ids = ready ? (ready.split(',') as ProviderId[]) : [];
    void Promise.all(ids.map((id) => api.models(id).catch(() => []))).then((lists) => setModels(lists.flat()));
  }, [ready]);
  // A sign-in or a sign-out changes what can be chosen.
  useEffect(() => setModels(null), [ready]);
  return { models, load };
}

function ModelPicker({ agent: { role, provider, model, inherited }, models }: { agent: Agent; models: ModelInfo[] | null }) {
  const { t, why } = useI18n();
  const { notify } = useApp();
  const value = inherited ? '' : `${provider}|${model}`;
  const providers = [...new Set(models?.map((m) => m.provider))];
  const choose = (next: string) => {
    const [id = '', ...name] = next.split('|');
    api.assignModel(role, next ? { provider: id, model: name.join('|') } : 'inherit').catch((err: unknown) => notify(why(err), true));
  };
  return (
    <label className="field">
      <span>{t('teamModel')}</span>
      <select value={value} disabled={!models} onChange={(e) => choose(e.target.value)}>
        <option value="">{t('teamSame')}</option>
        {value && !models?.some((m) => `${m.provider}|${m.id}` === value) && <option value={value}>{model}</option>}
        {providers.map((id) => (
          <optgroup key={id} label={t(`ai_${id}`)}>
            {models?.filter((m) => m.provider === id).map((m) => (
              <option key={m.id} value={`${id}|${m.id}`}>
                {m.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  );
}

/** One thing somebody said about one market. */
function Line({ market, word, children }: { market: string; word?: string; children?: ReactNode }) {
  const { lang } = useI18n();
  return (
    <li>
      <strong>{nameOf(market, lang)}</strong>
      {word && <span className="line-word">{word}</span>}
      {children && <span className="line-why">{children}</span>}
    </li>
  );
}

const WORDS: Record<string, TextKey> = {
  up: 'say_up',
  down: 'say_down',
  none: 'say_none',
  keep: 'say_keep',
  close: 'short_close',
  buy: 'short_buy',
  sell: 'short_sell',
  wait: 'short_hold',
  pass: 'say_pass',
  refuse: 'say_refuse',
};

/** Whoever has something to say comes first, the most certain on top. */
const byWeight = (lines: Said['lines']) => lines.toSorted((a, b) => Number(b.word !== 'none') - Number(a.word !== 'none') || b.strength - a.strength);

function Lines({ said, from = 0, to }: { said: Said; from?: number; to?: number }) {
  const { t } = useI18n();
  return (
    <ul className="lines-said">
      {byWeight(said.lines)
        .slice(from, to)
        .map(({ symbol, word, why, quiet }) => (
          <Line key={symbol} market={symbol} word={t(WORDS[word] ?? 'say_none')}>
            {quiet ? t(`quiet_${quiet}`) : readable(why)}
          </Line>
        ))}
    </ul>
  );
}

/** Three figures that tell how good an agent is, each one measured. */
function Measures({ agent }: { agent: Agent }) {
  const { t } = useI18n();
  const { exam, record, role } = agent;
  return (
    <dl className="stats stats-3 measures">
      <Stat label={<Term word="exam" />}>
        <span className="figure">{exam ? pct(exam.score) : '—'}</span>
      </Stat>
      <Stat label={<Term word="rightCalls" />}>
        <span className="figure">{record ? t('winnersValue', { a: record.right, b: record.judged }) : '—'}</span>
      </Stat>
      {hasVoice(role) && (
        <Stat label={<Term word="voice" />}>
          <span className="figure">{`${(record?.weight ?? 1).toFixed(2)}×`}</span>
        </Stat>
      )}
    </dl>
  );
}

/** What the agent has worked out about itself with this model, and the way back. */
function SelfMade({ agent, role }: { agent: Agent; role: Member }) {
  const { t, why, ago } = useI18n();
  const { notify, live } = useApp();
  const now = useNow(60_000);
  const [busy, run] = useBusy();
  const { notes, version, versions, exam, accuracy, atOnce } = agent;
  const before = versions.findLast((v) => v.number < version);
  const doing = (work: Promise<unknown>) => run(() => work.then(() => undefined, (err: unknown) => notify(why(err), true)));
  return (
    <div className="stack self-made">
      <h4>{t('notesTitle')}</h4>
      {notes.length > 0 ? (
        <ul className="points muted">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : (
        <p className="muted">{t('notesNone')}</p>
      )}
      <p className="muted">
        {[
          t('notesVersion', { n: version }),
          exam && t('examTaken', { ago: ago(exam.at, now) }),
          accuracy !== null && t('accuracyNow', { pct: pct(accuracy) }),
          atOnce !== null && t('atOnce', { n: atOnce }),
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <div className="row row-end">
        {before && (
          <Button small kind="quiet" busy={busy !== null} onClick={() => void doing(api.earlierNotes(role, before.number))}>
            {t('notesBack', { n: before.number })}
          </Button>
        )}
        {!live?.paused && (
          <Button small busy={busy !== null || live?.school?.member === role} onClick={() => void doing(api.examine(role))}>
            {t('examNow')}
          </Button>
        )}
      </div>
    </div>
  );
}

const STATUS: Record<'thinking' | 'learning' | 'done' | 'waiting' | 'failed' | 'resting', { text: TextKey; tone: Tone }> = {
  thinking: { text: 'teamThinking', tone: 'accent' },
  learning: { text: 'teamLearning', tone: 'accent' },
  done: { text: 'teamDone', tone: 'good' },
  waiting: { text: 'teamWaiting', tone: 'neutral' },
  failed: { text: 'teamFailed', tone: 'bad' },
  resting: { text: 'teamResting', tone: 'warn' },
};
const SHOWN = 2;

function Card({ role, status, children }: { role: Role; status?: keyof typeof STATUS; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <li className="member">
      <div className="member-head">
        <h3>{t(`role_${role}`)}</h3>
        {status && (
          <Badge tone={STATUS[status].tone} dot={status === 'thinking' || status === 'learning'}>
            {t(STATUS[status].text)}
          </Badge>
        )}
      </div>
      <p className="muted">{t(`roleText_${role}`)}</p>
      {children}
    </li>
  );
}

function MemberCard({ agent, role, models }: { agent: Agent; role: Member; models: ModelInfo[] | null }) {
  const { t, ago, span } = useI18n();
  const { live } = useApp();
  const now = useNow(10_000);
  const { look, school } = live!;
  const working = look.since !== null;
  const progress = look.progress[role];
  // During a look the newest words come first; those of the last look stay until then.
  const said = (typeof progress === 'object' ? progress : undefined) ?? look.members.find((m) => m.member === role);
  const status = ((): keyof typeof STATUS | undefined => {
    if (progress === 'thinking') return 'thinking';
    if (school?.member === role) return 'learning';
    if (said?.failure) return 'failed';
    if (agent.record?.resting) return 'resting';
    if (working) return typeof progress === 'object' ? 'done' : 'waiting';
    return said ? 'done' : undefined;
  })();
  return (
    <Card role={role} status={status}>
      {said?.failure ? <p className="said">{whyNoAnswer(said.failure, t)}</p> : said && <Lines said={said} to={SHOWN} />}
      <Measures agent={agent} />
      <Fold title={t('memberMore')}>
        {said && !said.failure && said.lines.length > SHOWN && <Lines said={said} from={SHOWN} />}
        {said && (
          <p className="muted">
            {[ago(said.at, now), said.latencyMs > 0 && t('teamLatency', { time: span(said.latencyMs) }), said.model].filter(Boolean).join(' · ')}
          </p>
        )}
        {agent.record?.resting && <p className="note note-warn">{t(role === 'meta_agent' ? 'restingLeader' : role === 'skeptics' ? 'restingDoubter' : 'restingVoice')}</p>}
        <SelfMade agent={agent} role={role} />
        <ModelPicker agent={agent} models={models} />
      </Fold>
    </Card>
  );
}

/** Works without an AI: what it measured is a fact. */
function WatchCard() {
  const { t } = useI18n();
  const { live, chosen } = useApp();
  const markets = live!.look.markets.filter((m) => chosen.some((c) => sameMarket(c, m.symbol)));
  return (
    <Card role="market_agent" status={markets.length > 0 ? 'done' : undefined}>
      {markets.length > 0 && (
        <ul className="lines-said">
          {markets.map(({ symbol, condition, lasting, long: { month, quarter } }) => (
            <Line
              key={symbol}
              market={symbol}
              word={[t(condition ? `is_${condition}` : 'is_unknown'), condition && lasting > 0 && t('forHours', { n: lasting })].filter(Boolean).join(' · ')}
            >
              {month !== null && quarter !== null && t('longWay', { month: pctChange(100 * month, 1), quarter: pctChange(100 * quarter, 1) })}
            </Line>
          ))}
        </ul>
      )}
      <p className="muted">{t('watchFree')}</p>
    </Card>
  );
}

function AssistantCard({ agent, models }: { agent: Agent; models: ModelInfo[] | null }) {
  const { t, lang } = useI18n();
  const { trades } = useApp();
  const last = trades.find((trade) => trade.postReview);
  return (
    <Card role="terminal_agent">
      {last && (
        <ul className="lines-said">
          <Line market={last.symbol} word={t('reviewed')}>
            {readable(last.postReview ?? '')}
          </Line>
        </ul>
      )}
      {!last && <p className="muted">{t('reviewNone', { market: nameOf('BTC', lang) })}</p>}
      <Fold title={t('teamModel')}>
        <ModelPicker agent={agent} models={models} />
      </Fold>
    </Card>
  );
}

export function TeamPanel() {
  const { t } = useI18n();
  const { live } = useApp();
  const { models, load } = useModels();
  if (!live) return null;
  const agents = ROLES.flatMap((role) => live.team.find((a) => a.role === role) ?? []);
  return (
    <Panel title={t('teamTitle')} text={t('teamText')}>
      <ul className="team" onToggle={() => models ?? load()}>
        {agents.map((agent) => {
          const { role } = agent;
          if (role === 'market_agent') return <WatchCard key={role} />;
          return isMember(role) ? <MemberCard key={role} role={role} agent={agent} models={models} /> : <AssistantCard key={role} agent={agent} models={models} />;
        })}
      </ul>
    </Panel>
  );
}
