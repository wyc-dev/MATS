// ─── The Hyperliquid account ───
// Connects it (with the browser's wallet, or with a pasted key), keeps asking
// Hyperliquid whether the saved key is still accepted, and removes it. What the
// screen calls "connected" is what Hyperliquid says, not that a key was saved.

import type { AccountHandlers, AccountView } from '../api-server.ts';
import { saveEnvValues } from '../config/env-file.ts';
import { createLogger } from '../observability/logger.ts';
import { AgentApproval } from './hyperliquid-approval.ts';
import { addressOfPrivateKey, lookUpHyperliquidKey, normalizePrivateKey, roleOfAddress } from './hyperliquid-account.ts';
import type { TradingManager } from './trading-manager.ts';

const log = createLogger({ phase: 'account' });
const INFO_URL = 'https://api.hyperliquid.xyz/info';
const ASK_AGAIN_MS = 5 * 60_000;
/** As long as Hyperliquid has not answered at all. */
const TRY_AGAIN_MS = 15_000;

type Connected = Awaited<ReturnType<AccountHandlers['connect']>>;

export class AccountDesk implements AccountHandlers {
  private isApiWallet: boolean | null = null;
  private equity: number | null = null;
  private state: Exclude<AccountView['state'], 'none'> = 'checking';
  private validUntil: number | null = null;
  private askedAt = 0;
  private readonly approval = new AgentApproval();

  constructor(
    private readonly manager: TradingManager,
    /** The account value as real trading last saw it. */
    private readonly tradedEquity: () => number | null,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly save: (values: Record<string, string>) => void = saveEnvValues,
    private readonly wait: (ms: number) => Promise<unknown> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  get(): AccountView {
    const { walletAddress, privateKey } = this.manager.getHyperliquidAccount();
    const saved = Boolean(walletAddress && privateKey);
    const answered = this.state === 'ready' || this.state === 'refused';
    if (saved && Date.now() - this.askedAt > (answered ? ASK_AGAIN_MS : TRY_AGAIN_MS)) void this.ask();
    const ranOut = this.validUntil !== null && this.validUntil <= Date.now();
    return {
      state: !saved ? 'none' : ranOut ? 'refused' : this.state,
      address: saved ? walletAddress : null,
      isApiWallet: saved ? this.isApiWallet : null,
      equity: saved ? (this.tradedEquity() ?? this.equity) : null,
      validUntil: saved ? this.validUntil : null,
    };
  }

  /** Is the saved key still accepted, until when, and what is in the account? */
  async ask(): Promise<void> {
    this.askedAt = Date.now();
    const { walletAddress, privateKey } = this.manager.getHyperliquidAccount();
    if (!walletAddress || !privateKey) return;
    const [found, equity] = await Promise.all([lookUpHyperliquidKey(privateKey, this.fetchImpl), this.readEquity()]);
    const byApiWallet = found.kind === 'api_wallet';
    const validUntil = byApiWallet ? await this.readEnd(walletAddress, addressOfPrivateKey(privateKey)) : null;
    // Another account was connected in the meantime: this answer is about the one before.
    if (this.manager.getHyperliquidAccount().privateKey !== privateKey) return;
    if (equity !== null) this.equity = equity;
    if (found.kind === 'unreachable') {
      // No answer is no refusal: what Hyperliquid said before still counts.
      if (this.state === 'checking') this.state = 'unreachable';
      return;
    }
    const accepted = (byApiWallet || found.kind === 'main_wallet') && found.account.toLowerCase() === walletAddress.toLowerCase();
    if (!accepted && this.state !== 'refused') {
      log.warn('Hyperliquid does not accept the saved key. Connect the account again in the dashboard.');
    }
    this.state = accepted ? 'ready' : 'refused';
    this.isApiWallet = accepted ? byApiWallet : null;
    this.validUntil = accepted ? validUntil : null;
  }

  async connect(rawKey: string): Promise<Connected> {
    const found = await lookUpHyperliquidKey(rawKey, this.fetchImpl);
    const privateKey = normalizePrivateKey(rawKey);
    if (!privateKey || (found.kind !== 'api_wallet' && found.kind !== 'main_wallet')) return { success: false, code: found.kind };
    return this.use(found.account, privateKey);
  }

  async beginWallet(address: string, chainId: string): ReturnType<AccountHandlers['beginWallet']> {
    const inUse = this.inUseByAnother(address);
    if (inUse) return inUse;
    const role = await roleOfAddress(address, this.fetchImpl);
    if (role === 'missing') return { success: false, code: 'no_deposit' };
    if (role === null) return { success: false, code: 'unreachable' };
    const typedData = this.approval.begin(address, chainId);
    return typedData ? { success: true, typedData } : { success: false, code: 'bad_value' };
  }

  async finishWallet(signature: string): Promise<Connected> {
    const result = await this.approval.finish(signature, this.fetchImpl);
    if (!result.ok) return { success: false, code: result.code, error: result.detail };
    // A wallet can sign with another account than the one it showed. Then the key trades for that one, while MATS
    // would read the balance of this one: ask Hyperliquid whose key it is before it replaces anything.
    let found = await lookUpHyperliquidKey(result.privateKey, this.fetchImpl);
    for (let i = 0; i < 4 && found.kind !== 'api_wallet'; i++) {
      await this.wait(1_000);
      found = await lookUpHyperliquidKey(result.privateKey, this.fetchImpl);
    }
    if (found.kind !== 'api_wallet') return { success: false, code: 'unreachable', error: 'Hyperliquid has not confirmed the new key' };
    if (found.account.toLowerCase() !== result.account) return { success: false, code: 'other_account', error: 'The wallet signed with another account' };
    return this.use(result.account, result.privateKey);
  }

  async remove(): ReturnType<AccountHandlers['remove']> {
    const inUse = this.inUse();
    if (inUse) return inUse;
    this.save({ HYPERLIQUID_WALLET_ADDRESS: '', HYPERLIQUID_PRIVATE_KEY: '' });
    this.manager.setHyperliquidAccount('', '');
    this.isApiWallet = this.equity = this.validUntil = null;
    this.state = 'checking';
    log.info('Hyperliquid account removed');
    return { success: true };
  }

  /** Hyperliquid has just said that this key trades for this account. */
  private async use(account: string, privateKey: string): Promise<Connected> {
    const inUse = this.inUseByAnother(account);
    if (inUse) return inUse;
    this.save({ HYPERLIQUID_WALLET_ADDRESS: account, HYPERLIQUID_PRIVATE_KEY: privateKey });
    this.manager.setHyperliquidAccount(account, privateKey);
    this.state = 'ready';
    this.isApiWallet = this.equity = this.validUntil = null;
    await this.ask();
    log.info(`Hyperliquid account connected: ${account.slice(0, 6)}…${account.slice(-4)}`);
    return { success: true, account: this.get() };
  }

  /** Without its account an open trade would have nobody to look after it. */
  private inUse(): typeof REAL_MODE | typeof OPEN_TRADES | null {
    if (this.manager.getTradeMode() === 'real') return REAL_MODE;
    return this.manager.hasRealTrades() ? OPEN_TRADES : null;
  }

  /** The key of the same account may be renewed at any time, and a missing one may always be added. */
  private inUseByAnother(account: string): ReturnType<AccountDesk['inUse']> {
    const { walletAddress } = this.manager.getHyperliquidAccount();
    return !walletAddress || account.toLowerCase() === walletAddress.toLowerCase() ? null : this.inUse();
  }

  private async readEquity(): Promise<number | null> {
    try {
      return (await this.manager.getEngineForExchange('hyperliquid')?.getBalance())?.total ?? null;
    } catch {
      return null;
    }
  }

  private async readEnd(account: string, key: string): Promise<number | null> {
    try {
      const res = await this.fetchImpl(INFO_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'extraAgents', user: account }),
        signal: AbortSignal.timeout(10_000),
      });
      const agents = (await res.json()) as Array<{ address?: string; validUntil?: number }>;
      const end = agents.find((a) => a.address?.toLowerCase() === key.toLowerCase())?.validUntil;
      return typeof end === 'number' && end > 0 ? end : null;
    } catch {
      return this.validUntil;
    }
  }
}

const REAL_MODE = { success: false, code: 'real_mode', error: 'Switch to practice before changing the account' } as const;
const OPEN_TRADES = { success: false, code: 'open_trades', error: 'Close the open trades first' } as const;
