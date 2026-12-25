import { Check, ExternalLink, KeyRound, LoaderCircle } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { roundUsd, usd, usdChange } from '../format';
import { useI18n, type TextKey } from '../i18n';
import { useApp } from '../state';
import type { AccountView, TradeMode, TradeRecord } from '../types';
import { connectWallet, useWallets, type Wallet, type WalletStep } from '../wallet';
import { Button, Confirm, Dialog, Elapsed, Fold, OutLink, useBusy } from './ui';
import { worstLoss } from './WayPanel';

const HYPERLIQUID = 'https://app.hyperliquid.xyz';

const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

function Connected({ account, onSwitch, onAgain }: { account: AccountView; onSwitch: () => void; onAgain: () => void }) {
  const { t, why, lang } = useI18n();
  const { setAccount, mode, notify } = useApp();
  const [busy, run] = useBusy();
  const remove = () =>
    run(async () => {
      try {
        await api.removeAccount();
        setAccount(await api.account());
        notify(t('realRemoved'));
      } catch (err) {
        notify(why(err), true);
      }
    });
  const date = new Intl.DateTimeFormat(lang === 'zh' ? 'zh-TW' : 'en-GB', { dateStyle: 'long' });
  return (
    <>
      <dl className="stats stats-3">
        <div className="stat">
          <dt>{t('realConnected')}</dt>
          <dd className="figure" title={account.address ?? undefined}>
            {short(account.address ?? '')}
          </dd>
        </div>
        <div className="stat">
          <dt>{t('realAccount')}</dt>
          <dd className="figure">{account.equity === null ? '—' : usd(account.equity)}</dd>
        </div>
      </dl>
      {account.state === 'refused' && <p className="note note-bad">{t('accountRefused')}</p>}
      {account.state === 'checking' && <p className="muted">{t('accountChecking')}</p>}
      {account.state === 'unreachable' && <p className="note note-warn">{t('accountSilent')}</p>}
      {account.state === 'ready' && account.validUntil !== null && <p className="muted">{t('accountUntil', { date: date.format(account.validUntil) })}</p>}
      {account.isApiWallet === false && <p className="note note-warn">{t('realMainKey')}</p>}
      <div className="row row-end">
        {mode === 'real' ? (
          account.state !== 'refused' && <p className="muted">{t('removeFirst')}</p>
        ) : (
          <Button kind="quiet" busy={busy !== null} onClick={remove}>
            {t('realRemove')}
          </Button>
        )}
        {account.state === 'refused' ? (
          <Button kind="primary" onClick={onAgain}>
            {t('accountAgain')}
          </Button>
        ) : (
          mode !== 'real' &&
          account.state === 'ready' && (
            <Button kind="primary" onClick={onSwitch}>
              {t('realConfirmDo')}
            </Button>
          )
        )}
      </div>
    </>
  );
}

const WALLET_ERRORS: Record<string, TextKey> = {
  '4001': 'walletCancelled',
  '-32002': 'walletPending',
  no_deposit: 'walletNoMoney',
  bad_value: 'walletOdd',
  expired: 'walletLate',
  other_account: 'walletOther',
  refused: 'walletRefused',
  unreachable: 'realUnreachable',
};

const STEPS: ReadonlyArray<{ step: WalletStep; text: TextKey }> = [
  { step: 'open', text: 'walletOpen' },
  { step: 'sign', text: 'walletSign' },
  { step: 'send', text: 'walletSend' },
];

/** Two confirmations in the user's own wallet. */
function ByWallet({ onDone }: { onDone: (account: AccountView) => void }) {
  const { t, why } = useI18n();
  const wallets = useWallets();
  const [chosen, setChosen] = useState<Wallet | null>(null);
  const [step, setStep] = useState<WalletStep>('open');
  const [error, setError] = useState<string | null>(null);
  const [since, run] = useBusy();
  const nameOf = (wallet: Wallet) => wallet.name ?? t('walletName');

  const connect = (wallet: Wallet) =>
    run(async () => {
      setChosen(wallet);
      setError(null);
      try {
        onDone(await connectWallet(wallet, setStep));
      } catch (err) {
        const code = err !== null && typeof err === 'object' && 'code' in err ? String(err.code) : '';
        const known = WALLET_ERRORS[code];
        setError(known ? t(known, { name: nameOf(wallet), why: why(err) }) : why(err));
      }
    });

  if (wallets?.length === 0) {
    return (
      <div className="note note-warn">
        <p>
          <strong>{t('walletNone')}</strong>
        </p>
        <p>{t('walletNoneText')}</p>
      </div>
    );
  }
  const at = STEPS.findIndex((s) => s.step === step);
  return (
    <div className="stack">
      <div>
        <h3>{t('walletPick')}</h3>
        <p className="muted">{t('walletPickText')}</p>
      </div>
      <div className="wallets">
        {wallets?.map((wallet) => (
          <button key={wallet.id} type="button" className="wallet" disabled={since !== null} onClick={() => void connect(wallet)}>
            {wallet.icon ? <img src={wallet.icon} alt="" width={32} height={32} /> : <KeyRound size={24} aria-hidden />}
            {nameOf(wallet)}
          </button>
        ))}
      </div>
      {since !== null && chosen && (
        <ol className="wallet-steps" aria-live="polite">
          {STEPS.slice(0, at + 1).map(({ step: id, text }, i) => (
            <li key={id} className={i < at ? 'muted' : ''}>
              {i < at ? <Check size={16} aria-hidden /> : <LoaderCircle className="spin" size={16} aria-hidden />}
              <span>
                {t(text, { name: nameOf(chosen) })} {i === at && <Elapsed since={since}>{(time) => <span className="muted">{time}</span>}</Elapsed>}
              </span>
            </li>
          ))}
        </ol>
      )}
      {error && (
        <p className="note note-bad" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

const KEY_ERRORS: Record<string, TextKey> = {
  not_a_key: 'realNotKey',
  unknown_key: 'realUnknown',
  unreachable: 'realUnreachable',
};

/** For accounts without a wallet of their own: opened by e-mail, for example. */
function ByKey({ onDone }: { onDone: (account: AccountView) => void }) {
  const { t, why } = useI18n();
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, run] = useBusy();

  const connect = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setError(null);
      try {
        onDone(await api.connectAccount(key.trim()));
      } catch (err) {
        const known = err instanceof ApiError ? KEY_ERRORS[err.code] : undefined;
        setError(known ? t(known) : why(err));
      }
    });
  };

  return (
    <ol className="guide">
      <li>
        <h3>{t('realStep2')}</h3>
        <p className="muted">{t('realStep2Text')}</p>
        <OutLink button href={`${HYPERLIQUID}/API`}>
          {t('realOpenApi')} <ExternalLink size={14} aria-hidden />
        </OutLink>
      </li>
      <li>
        <h3>{t('realStep3')}</h3>
        <form onSubmit={connect} className="stack">
          <label className="field">
            <span>{t('realKey')}</span>
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="0x…"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              aria-invalid={error !== null}
            />
          </label>
          <p className="muted">
            <KeyRound size={14} aria-hidden /> {t('keyPrivate')}
          </p>
          {error && (
            <p className="note note-bad" role="alert">
              {error}
            </p>
          )}
          {busy !== null && <p className="muted">{t('realConnecting')}</p>}
          <div className="row row-end">
            <Button type="submit" kind="primary" disabled={!key.trim()} busy={busy !== null}>
              {t('realConnect')}
            </Button>
          </div>
        </form>
      </li>
    </ol>
  );
}

function Connect({ onDone }: { onDone: (account: AccountView) => void }) {
  const { t } = useI18n();
  return (
    <>
      <p>{t('realIntro')}</p>
      <ByWallet onDone={onDone} />
      <div className="folds">
        <Fold title={t('newHere')}>
          <ol className="guide">
            <li>
              <h3>{t('newHere1')}</h3>
              <OutLink button href={`${HYPERLIQUID}/trade`}>
                {t('realOpen')} <ExternalLink size={14} aria-hidden />
              </OutLink>
            </li>
            <li>
              <h3>{t('newHere2')}</h3>
            </li>
            <li>
              <h3>{t('newHere3')}</h3>
            </li>
          </ol>
        </Fold>
        <Fold title={t('byKey')}>
          <ByKey onDone={onDone} />
        </Fold>
      </div>
    </>
  );
}

export function AccountDialog() {
  const { t } = useI18n();
  const { account, setAccount, mode, open, notify } = useApp();
  const [switching, setSwitching] = useState(false);
  const [again, setAgain] = useState(false);
  const saved = Boolean(account?.address) && !again;
  const done = (next: AccountView) => {
    setAccount(next);
    setAgain(false);
    notify(t(mode === 'real' ? 'accountRenewed' : 'realConnectedNow'));
  };
  if (switching) return <ModeDialog to="real" onClose={() => open(null)} />;
  return (
    <Dialog title={t(saved ? 'setAccount' : 'realTitle')} onClose={() => open(null)}>
      {saved && account ? (
        <Connected account={account} onSwitch={() => setSwitching(true)} onAgain={() => setAgain(true)} />
      ) : (
        <Connect onDone={done} />
      )}
    </Dialog>
  );
}

/** Fewer finished trades than this say nothing about a way of trading. */
const ENOUGH = 30;

/** What practice says about the way of trading that is about to get real money. */
function Proof({ trades }: { trades: readonly TradeRecord[] }) {
  const { t } = useI18n();
  const { way } = useApp();
  const result = trades.reduce((sum, trade) => sum + trade.pnl, 0);
  const vars = { n: trades.length, money: usdChange(result), need: ENOUGH };
  const text = trades.length === 0 ? 'proofNone' : trades.length < ENOUGH ? 'proofFew' : result > 0 ? 'proofGain' : 'proofLoss';
  return (
    <div className={text === 'proofGain' ? 'note note-good' : 'note note-warn'}>
      <h3>{t('proofTitle')}</h3>
      <p>{t(text, vars)}</p>
      <p>{t(`wayProof_${way}`)}</p>
    </div>
  );
}

/** Between practice and real money. Open trades are closed first; if one stays open, nothing is switched. */
export function ModeDialog({ to, onClose }: { to: TradeMode; onClose: () => void }) {
  const { t } = useI18n();
  const { live, way, chosen, account, positions, trades, notify } = useApp();
  const [understood, setUnderstood] = useState(false);
  const real = to === 'real';
  const config = live?.marketAgent?.config;
  const equity = account?.equity ?? 0;
  const size = Math.max(10, equity * (config?.positionSizePct ?? 0.1));

  const go = async () => {
    if (positions.length > 0) await api.closeAll();
    await api.setMode(to);
    notify(t(real ? 'switchedReal' : 'switchedPractice'));
  };

  return (
    <Confirm
      title={t(real ? 'realConfirmTitle' : 'practiceConfirmTitle')}
      confirm={t(real ? 'realConfirmDo' : 'practiceConfirmDo')}
      cancel={real ? t('realStay') : undefined}
      disabled={real && !understood}
      onConfirm={go}
      onClose={onClose}
    >
      {real && <Proof trades={trades} />}
      <ul className="points">
        {positions.length > 0 && <li>{t(real ? 'realConfirmClose' : 'practiceConfirmClose', { n: positions.length })}</li>}
        {real ? (
          <>
            <li>{t('realConfirm1')}</li>
            <li>{t('realConfirmOwn')}</li>
            {way === 'ai' && <li>{t('realConfirm2', { size: roundUsd(size), deposit: roundUsd(size / (config?.leverage ?? 1)) })}</li>}
            {equity > 0 && <li>{t('riskLoss', { money: roundUsd(equity * worstLoss(live, chosen.length)) })}</li>}
          </>
        ) : (
          <li>{t('practiceConfirmText')}</li>
        )}
      </ul>
      {real && (
        <label className="tick">
          <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
          <span>{t('proofTick')}</span>
        </label>
      )}
    </Confirm>
  );
}
