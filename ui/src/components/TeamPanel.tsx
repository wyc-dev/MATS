import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { readable } from '../format';
import { useI18n, type TextKey } from '../i18n';
import { TEAM, whyNoAnswer, type TeamRole } from '../plain';
import { useApp, useNow } from '../state';
import type { ModelInfo, ProviderId, RoleModel } from '../types';
import { Badge, ExplainLook, Fold, Panel, type Tone } from './ui';

const STATUS: Record<'thinking' | 'done' | 'waiting' | 'failed', { text: TextKey; tone: Tone }> = {
  thinking: { text: 'teamThinking', tone: 'accent' },
  done: { text: 'teamDone', tone: 'good' },
  waiting: { text: 'teamWaiting', tone: 'neutral' },
  failed: { text: 'teamFailed', tone: 'bad' },
};

/** The models of every connected AI, asked for once someone opens a member. */
function useModels() {
  const { ai } = useApp();
  const [models, setModels] = useState<ModelInfo[] | null>(null);
  const [roles, setRoles] = useState<RoleModel[]>([]);
  const ready = ai?.providers.filter((p) => p.state === 'ready').map((p) => p.id).join() ?? '';
  const load = useCallback(() => {
    const ids = ready ? (ready.split(',') as ProviderId[]) : [];
    void api.roleModels().then(setRoles, () => undefined);
    void Promise.all(ids.map((id) => api.models(id).catch(() => []))).then((lists) => setModels(lists.flat()));
  }, [ready]);
  // A sign-in or a sign-out changes what can be chosen.
  useEffect(() => setModels(null), [ready]);
  return { models, roles, load };
}

function ModelPicker({ role, models, roles, reload }: { role: TeamRole; models: ModelInfo[] | null; roles: RoleModel[]; reload: () => void }) {
  const { t, why } = useI18n();
  const { notify } = useApp();
  const now = roles.find((r) => r.role === role);
  const value = !now || now.inherited ? '' : `${now.provider}|${now.model}`;
  const providers = [...new Set(models?.map((m) => m.provider))];
  const choose = (next: string) => {
    const [provider, ...model] = next.split('|');
    const save = next ? api.assignModel(role, provider as ProviderId, model.join('|')) : api.resetModel(role);
    save.then(reload, (err: unknown) => notify(why(err), true));
  };
  return (
    <label className="field">
      <span>{t('teamModel')}</span>
      <select value={value} disabled={!models} onChange={(e) => choose(e.target.value)}>
        <option value="">{t('teamSame')}</option>
        {value && !models?.some((m) => `${m.provider}|${m.id}` === value) && <option value={value}>{now?.label}</option>}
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

function Member({ role, picker }: { role: TeamRole; picker: React.ReactNode }) {
  const { t, ago, span } = useI18n();
  const { live, plain } = useApp();
  const now = useNow(10_000);
  const live_ = live?.cycleProgress?.agentProgress.find((a) => a.agentRole === role);
  const last = live?.agentThoughts?.find((a) => a.agentRole === role);
  const looking = live?.status?.cycleInProgress ?? false;

  const failed = Boolean(last?.metadata?.fallback);
  const status = looking
    ? live_?.status === 'error'
      ? 'failed'
      : (live_?.status ?? 'waiting')
    : last
      ? failed
        ? 'failed'
        : 'done'
      : 'waiting';
  // During a look the newest words come first; the words of the last look stay until then.
  const fresh = live_?.status === 'done' ? live_.thought : undefined;
  const original = readable(fresh ?? (failed ? '' : (last?.thought ?? '')));
  const simple = failed ? whyNoAnswer(last, t) : last && plain(last.thought);
  const text = simple ?? original;

  return (
    <li className="member">
      <div className="member-head">
        <div>
          <h3>{t(`role_${role}`)}</h3>
          <p className="muted">{t(`roleText_${role}`)}</p>
        </div>
        {(looking || last) && (
          <Badge tone={STATUS[status].tone} dot={status === 'thinking'}>
            {t(STATUS[status].text)}
          </Badge>
        )}
      </div>
      {text && <p className={simple ? 'said' : 'said clamp'}>{text}</p>}
      <Fold title={t(text ? 'memberMore' : 'teamModel')}>
        {original && (
          <>
            {simple && <h4>{t('aiOriginal')}</h4>}
            <p className="said muted">{original}</p>
          </>
        )}
        {last && !fresh && (
          <p className="muted">
            {ago(last.timestamp, now)}
            {last.metadata?.latency ? ` · ${t('teamLatency', { time: span(last.metadata.latency) })}` : ''}
          </p>
        )}
        {picker}
      </Fold>
    </li>
  );
}

export function TeamPanel() {
  const { t } = useI18n();
  const { models, roles, load } = useModels();
  return (
    <Panel title={t('teamTitle')} text={t('teamText')} aside={<ExplainLook />}>
      <ul className="team" onToggle={() => models ?? load()}>
        {TEAM.map((role) => (
          <Member key={role} role={role} picker={<ModelPicker role={role} models={models} roles={roles} reload={load} />} />
        ))}
      </ul>
    </Panel>
  );
}
