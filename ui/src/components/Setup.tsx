// The first screen: connect an AI, choose the markets, start.

import { ArrowRight, Check, LoaderCircle, Play } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { api } from '../api';
import { price, sameMarket, usd } from '../format';
import { useI18n, type TextKey } from '../i18n';
import { useApp } from '../state';
import type { ProviderId, ProviderStatus } from '../types';
import { Account, accountOf, LoginTrouble, ModelChoice, SIGN_IN, SigningIn, useLogin, WITH_KEY } from './ConnectAi';
import { HIGH_FEE, MarketFinder, MarketName, MOST } from './MarketFinder';
import { Button, Change, Dialog } from './ui';

/**
 * The markets of the public record, see docs/track-record.md, with Nvidia in the place of gold: gold costs ten times
 * the fees of its neighbours, and in 13 months its usual move never once paid for them. Every other market is a tap further.
 */
const FIRST_MARKETS = ['BTC', 'BNB', 'xyz:SP500', 'xyz:NVDA', 'xyz:SILVER', 'xyz:CL', 'xyz:MU', 'xyz:SNDK', 'xyz:SKHX', 'xyz:DRAM'];

/** What runs behind the account. */
const PROGRAM: Partial<Record<ProviderId, string>> = { antigravity: 'Antigravity', codex: 'Codex', 'claude-code': 'Claude Code' };

type StepState = 'done' | 'now' | 'later';

interface StepProps {
  n: number;
  state: StepState;
  title: string;
  text: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
}

function Step({ n, state, title, text, action, children }: StepProps) {
  return (
    <li className={`step step-${state}`} aria-current={state === 'now' ? 'step' : undefined}>
      <span className="step-n" aria-hidden>
        {state === 'done' ? <Check size={18} /> : n}
      </span>
      <div className="step-words">
        <h2>{title}</h2>
        <p className="muted">{text}</p>
      </div>
      {action}
      {children && <div className="step-body">{children}</div>}
    </li>
  );
}

const Picked = () => (
  <span className="tile-check" aria-hidden>
    <Check size={14} strokeWidth={3} />
  </span>
);

/** One tap connects this AI, or uses it when it is connected already. */
function AiTile({ provider }: { provider: ProviderStatus }) {
  const { t, why } = useI18n();
  const { provider: inUse, refreshAi, notify, open } = useApp();
  const { id, state } = provider;
  const ready = state === 'ready';
  const used = ready && inUse?.id === id;
  const canSignIn = state === 'signed_out' || (state === 'not_installed' && provider.canInstall);
  const account = ready ? accountOf(provider) : undefined;

  const use = async () => {
    try {
      await api.chooseProvider(id);
    } catch (err) {
      notify(why(err), true);
    }
    await refreshAi();
  };
  const signIn = useLogin(id, () => void use());
  const press = () => (ready ? void use() : canSignIn ? signIn.start() : open('ai'));

  const busy = signIn.active || state === 'checking';
  const next: TextKey = signIn.login?.phase === 'installing' ? 'installingNow' : signIn.active ? 'signingIn' : used ? 'inUse' : state === 'signed_out' ? 'signIn' : canSignIn ? 'installDo' : `state_${state}`;
  return (
    <>
      <button type="button" className="tile" aria-pressed={used} disabled={busy} onClick={press}>
        <strong>{t(`ai_${id}`)}</strong>
        <span className="muted">{account ? <Account address={account} /> : PROGRAM[id] || t(id === 'ollama' ? 'aiHere' : 'keyLabel')}</span>
        <span className={`tile-foot ${ready || canSignIn ? 'tile-go' : 'muted'}`}>
          {t(next)}
          {busy ? <LoaderCircle className="spin" size={16} aria-hidden /> : !used && <ArrowRight size={16} aria-hidden />}
        </span>
        {used && <Picked />}
      </button>
      {!ready && (signIn.active || signIn.error || signIn.login) && (
        <div className="tile-more">
          {signIn.active && signIn.login ? (
            <SigningIn id={id} login={signIn.login} onCancel={signIn.cancel} />
          ) : (
            <LoginTrouble provider={provider} signIn={signIn} name={t(`ai_${id}`)} />
          )}
        </div>
      )}
    </>
  );
}

function AiStep({ ready }: { ready: boolean }) {
  const { t } = useI18n();
  const { ai, provider, open } = useApp();
  const ids = provider && WITH_KEY.includes(provider.id) ? [provider.id, ...SIGN_IN] : SIGN_IN;
  const checking = !ai || (!ready && provider?.state === 'checking');
  return (
    <Step
      n={1}
      state={ready ? 'done' : 'now'}
      title={ready && provider ? t('stepAiDone', { name: t(`ai_${provider.id}`) }) : t('stepAi')}
      text={
        <>
          {t(checking ? 'stepAiChecking' : 'stepAiText')}{' '}
          <button type="button" className="link link-button" onClick={() => open('ai')}>
            {t('aiKeys')}
          </button>
        </>
      }
      action={ready && provider && <ModelChoice key={provider.id} id={provider.id} />}
    >
      <div className="tiles tiles-ai">
        {ids.map((id) => {
          const known = ai?.providers.find((p) => p.id === id);
          return known && <AiTile key={id} provider={known} />;
        })}
      </div>
    </Step>
  );
}

function MarketTile({ symbol }: { symbol: string }) {
  const { t } = useI18n();
  const { chosen, setChosen, market, notify } = useApp();
  const now = market(symbol);
  const has = chosen.some((s) => sameMarket(s, symbol));
  const press = () => {
    if (has) return setChosen(chosen.filter((s) => !sameMarket(s, symbol)));
    if (chosen.length >= MOST) return notify(t('marketsFull'), true);
    setChosen([...chosen, symbol]);
  };
  return (
    <button type="button" className="tile" aria-pressed={has} onClick={press}>
      <MarketName symbol={symbol} />
      {now?.feeRate !== undefined && now.feeRate > HIGH_FEE && <span className="muted">{t('feesHigh', { money: usd(now.feeRate * 2 * 100) })}</span>}
      <span className="tile-foot">
        <span className="figure">{now ? price(now.price) : '—'}</span>
        {now && <Change value={now.priceChangePercent} unit="pct" />}
      </span>
      {has && <Picked />}
    </button>
  );
}

function MarketStep({ state }: { state: StepState }) {
  const { t } = useI18n();
  const { chosen, markets, marketsFailed, reloadMarkets, market } = useApp();
  const [more, setMore] = useState(false);
  const isFirst = (symbol: string) => FIRST_MARKETS.some((s) => sameMarket(s, symbol));
  // While the list loads the tiles stand there already, so nothing jumps.
  const shown = [...FIRST_MARKETS.filter((s) => !markets || market(s)), ...chosen.filter((s) => !isFirst(s))];
  return (
    <Step
      n={2}
      state={state}
      title={t('stepMarket')}
      text={t(chosen.length === 0 ? 'stepMarketText' : chosen.length < MOST ? 'stepMarketMore' : 'stepMarketDone', { n: chosen.length })}
      action={
        <Button small onClick={() => setMore(true)}>
          {t('moreMarkets')}
        </Button>
      }
    >
      {!markets && marketsFailed && (
        <p className="note note-warn">
          {t('marketsFailed')}{' '}
          <Button small onClick={reloadMarkets}>
            {t('retry')}
          </Button>
        </p>
      )}
      <div className="tiles tiles-markets">
        {shown.map((symbol) => (
          <MarketTile key={symbol} symbol={symbol} />
        ))}
      </div>
      {more && (
        <Dialog
          title={t('marketsAdd')}
          onClose={() => setMore(false)}
          footer={
            <Button kind="primary" onClick={() => setMore(false)}>
              {t('done')}
            </Button>
          }
        >
          <MarketFinder />
        </Dialog>
      )}
    </Step>
  );
}

export function Setup() {
  const { t } = useI18n();
  const { provider, chosen, live, mode, start, starting } = useApp();
  const aiReady = provider?.state === 'ready';
  const marketReady = chosen.length > 0;
  const go = aiReady && marketReady;
  const money = usd(live?.money.start ?? 1_000).replace('.00', '');
  return (
    <>
      <div className="hero-words">
        <h1>{t('setupTitle')}</h1>
        <p>{t('setupText')}</p>
      </div>
      <ol className="steps">
        <AiStep ready={aiReady} />
        <MarketStep state={marketReady ? 'done' : aiReady ? 'now' : 'later'} />
        <Step
          n={3}
          state={go ? 'now' : 'later'}
          title={t('stepStart')}
          text={t(!aiReady ? 'needsAi' : !marketReady ? 'needsMarket' : mode === 'real' ? 'stepStartReal' : 'stepStartPractice', { money })}
          action={
            <Button kind="primary" className="button-start" icon={Play} busy={starting} disabled={!go} onClick={start}>
              {t('start')}
            </Button>
          }
        />
      </ol>
    </>
  );
}
