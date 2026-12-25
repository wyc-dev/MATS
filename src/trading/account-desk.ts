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

type Connected = Awaited<ReturnType<AccountHandlers['connect']>>;

export class AccountDesk implements AccountHandlers {
  private isApiWallet: boolean | null = null;
  private equity: number | null = null;
  private refused = false;
  private validUntil: number | null = null;
  private askedAt = 0;
  private readonly approval = new AgentApproval();

  constructor(
    private readonly manager: TradingManager,
    /** The account value as real trading last saw it. */
    private readonly tradedEquity: () => number | null,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly save: (values: Record<string, string>) => void = saveEnvValues,
  ) {}

  get(): AccountView {
    const { walletAddress, privateKey } = this.manager.getHyperliquidAccount();
    const saved = Boolean(walletAddress && privateKey);
    if (saved && Date.now() - this.askedAt > ASK_AGAIN_MS) void this.ask();
    return {
      connected: saved && !this.refused,
      address: saved ? walletAddress : null,
      isApiWallet: saved ? this.isApiWallet : null,
      equity: saved ? (this.tradedEquity() ?? this.equity) : null,
      refused: saved && this.refused,
      validUntil: saved ? this.validUntil : null,
    };
  }

  /** Is the saved key still accepted, until when, and what is in the account? */
  async ask(): Promise<void> {
    this.askedAt = Date.now();
    const { walletAddress, privateKey } = this.manager.getHyperliquidAccount();
    if (!walletAddress || !privateKey) return;
    const [found, equity] = await Promise.all([lookUpHyperliquidKey(privateKey, this.fetchImpl), this.readEquity()]);
    if (equity !== null) this.equity = equity;
    if (found.kind === 'api_wallet' || found.kind === 'main_wallet') {
      this.isApiWallet = found.kind === 'api_wallet';
      this.refused = found.account.toLowerCase() !== walletAddress.toLowerCase();
      this.validUntil = this.isApiWallet ? await this.readEnd(walletAddress, addressOfPrivateKey(privateKey)) : null;
    } else if (found.kind === 'unknown_key') {
      if (!this.refused) log.warn('Hyperliquid no longer accepts the saved key. Connect the account again in the dashboard.');
      this.refused = true;
    }
  }

  async connect(rawKey: string): Promise<Connected> {
    const found = await lookUpHyperliquidKey(rawKey, this.fetchImpl);
    const privateKey = normalizePrivateKey(rawKey);
    if (!privateKey || (found.kind !== 'api_wallet' && found.kind !== 'main_wallet')) return { success: false, code: found.kind };
    return this.use(found.account, privateKey);
  }

  async beginWallet(address: string, chainId: string): ReturnType<AccountHandlers['beginWallet']> {
    if (this.isOtherAccountWhileReal(address)) return REAL_MODE;
    const role = await roleOfAddress(address, this.fetchImpl);
    if (role === 'missing') return { success: false, code: 'no_deposit' };
    if (role === null) return { success: false, code: 'unreachable' };
    const typedData = this.approval.begin(address, chainId);
    return typedData ? { success: true, typedData } : { success: false, code: 'bad_value' };
  }

  async finishWallet(signature: string): Promise<Connected> {
    const result = await this.approval.finish(signature, this.fetchImpl);
    if (!result.ok) return { success: false, code: result.code, error: result.detail };
    return this.use(result.account, result.privateKey);
  }

  async remove(): ReturnType<AccountHandlers['remove']> {
    if (this.manager.getTradeMode() === 'real') return REAL_MODE;
    this.save({ HYPERLIQUID_WALLET_ADDRESS: '', HYPERLIQUID_PRIVATE_KEY: '' });
    this.manager.setHyperliquidAccount('', '');
    this.isApiWallet = this.equity = this.validUntil = null;
    this.refused = false;
    log.info('Hyperliquid account removed');
    return { success: true };
  }

  private async use(account: string, privateKey: string): Promise<Connected> {
    if (this.isOtherAccountWhileReal(account)) return REAL_MODE;
    this.save({ HYPERLIQUID_WALLET_ADDRESS: account, HYPERLIQUID_PRIVATE_KEY: privateKey });
    this.manager.setHyperliquidAccount(account, privateKey);
    this.refused = false;
    this.validUntil = null;
    await this.ask();
    log.info(`Hyperliquid account connected: ${account.slice(0, 6)}…${account.slice(-4)}`);
    return { success: true, account: this.get() };
  }

  /** While real money is traded only the key of the same account may be renewed. */
  private isOtherAccountWhileReal(account: string): boolean {
    return this.manager.getTradeMode() === 'real' && account.toLowerCase() !== this.manager.getHyperliquidAccount().walletAddress.toLowerCase();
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
