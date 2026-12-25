// ─── Permission to trade, given with one signature ───
// The user's own wallet signs Hyperliquid's "approveAgent". A key made on this
// computer may then trade for the account; it can never withdraw. The page only
// passes the text to sign and the signature: the key itself stays here.
// https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint#approve-an-api-wallet

import { secp256k1 } from '@noble/curves/secp256k1.js';
import { addressOfPrivateKey } from './hyperliquid-account.ts';

const EXCHANGE_URL = 'https://api.hyperliquid.xyz/exchange';
/** Hyperliquid allows 180 days; one less leaves room for a clock that is not exact. */
const VALID_FOR_MS = 179 * 86_400_000;
const OFFER_MS = 10 * 60_000;

/** What `eth_signTypedData_v4` takes. */
export interface TypedData {
  domain: { name: string; version: string; chainId: number; verifyingContract: string };
  types: Record<string, Array<{ name: string; type: string }>>;
  primaryType: string;
  message: Record<string, unknown>;
}

export type ApprovalResult =
  | { ok: true; account: string; privateKey: string }
  | { ok: false; code: 'expired' | 'bad_value' | 'no_deposit' | 'refused' | 'unreachable'; detail?: string };

const PRIMARY_TYPE = 'HyperliquidTransaction:ApproveAgent';

export const isAddress = (value: unknown): value is string => typeof value === 'string' && /^0x[0-9a-f]{40}$/i.test(value);

export class AgentApproval {
  private offer: { account: string; privateKey: string; action: Record<string, unknown>; nonce: number } | null = null;

  /** A fresh key, and the text with which the account's wallet lets it trade. */
  begin(account: string, chainId: string, now = Date.now()): TypedData | null {
    const chain = Number.parseInt(chainId, 16);
    if (!isAddress(account) || !/^0x[0-9a-f]{1,12}$/i.test(chainId) || !(chain > 0)) return null;
    const privateKey = `0x${Buffer.from(secp256k1.utils.randomSecretKey()).toString('hex')}`;
    const message = {
      hyperliquidChain: 'Mainnet',
      agentAddress: addressOfPrivateKey(privateKey),
      agentName: `MATS valid_until ${now + VALID_FOR_MS}`,
      nonce: now,
    };
    this.offer = {
      account: account.toLowerCase(),
      privateKey,
      nonce: now,
      action: { type: 'approveAgent', signatureChainId: `0x${chain.toString(16)}`, ...message },
    };
    return {
      // Wallets sign only for the chain they are on; Hyperliquid accepts any.
      domain: { name: 'HyperliquidSignTransaction', version: '1', chainId: chain, verifyingContract: `0x${'0'.repeat(40)}` },
      types: {
        EIP712Domain: [
          { name: 'name', type: 'string' },
          { name: 'version', type: 'string' },
          { name: 'chainId', type: 'uint256' },
          { name: 'verifyingContract', type: 'address' },
        ],
        [PRIMARY_TYPE]: [
          { name: 'hyperliquidChain', type: 'string' },
          { name: 'agentAddress', type: 'address' },
          { name: 'agentName', type: 'string' },
          { name: 'nonce', type: 'uint64' },
        ],
      },
      primaryType: PRIMARY_TYPE,
      message,
    };
  }

  /** Hands the signed permission to Hyperliquid. The key is given out only when Hyperliquid has accepted it. */
  async finish(signature: string, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<ApprovalResult> {
    const offer = this.offer;
    if (!offer || now - offer.nonce > OFFER_MS) return { ok: false, code: 'expired' };
    const parts = /^0x([0-9a-f]{64})([0-9a-f]{64})([0-9a-f]{2})$/i.exec(signature);
    if (!parts) return { ok: false, code: 'bad_value' };
    const v = Number.parseInt(parts[3]!, 16);
    let answer: { status?: unknown; response?: unknown };
    try {
      const res = await fetchImpl(EXCHANGE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: offer.action,
          nonce: offer.nonce,
          signature: { r: `0x${parts[1]}`, s: `0x${parts[2]}`, v: v < 27 ? v + 27 : v },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const text = await res.text();
      answer = text.startsWith('{') ? (JSON.parse(text) as typeof answer) : { status: 'err', response: text };
    } catch {
      return { ok: false, code: 'unreachable' };
    }
    if (answer.status === 'ok') {
      this.offer = null;
      return { ok: true, account: offer.account, privateKey: offer.privateKey };
    }
    const detail = String(answer.response ?? '').slice(0, 300);
    return { ok: false, code: /must deposit/i.test(detail) ? 'no_deposit' : 'refused', detail };
  }
}
