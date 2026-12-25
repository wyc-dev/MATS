// ─── Whose key is this? ───
// Hyperliquid can tell which account a key belongs to. The user therefore
// pastes one thing, the key, and MATS finds the account. A key that Hyperliquid
// does not know is refused before anything is saved.

import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';

const INFO_URL = 'https://api.hyperliquid.xyz/info';
const LOOKUP_TIMEOUT_MS = 10_000;

export type HyperliquidKeyLookup =
  /** Made on Hyperliquid's API page: it can trade, it cannot withdraw. */
  | { kind: 'api_wallet'; account: string }
  /** The key of the wallet itself: it can also move the money out. */
  | { kind: 'main_wallet'; account: string }
  | { kind: 'not_a_key' }
  | { kind: 'unknown_key' }
  | { kind: 'unreachable' };

/** Accepts the key with or without 0x. Returns null when it cannot be a key. */
export function normalizePrivateKey(raw: string): string | null {
  const hex = raw.trim().replace(/^0x/i, '');
  if (!/^[0-9a-f]{64}$/i.test(hex)) return null;
  const bytes = Uint8Array.from(Buffer.from(hex, 'hex'));
  return secp256k1.utils.isValidSecretKey(bytes) ? `0x${hex.toLowerCase()}` : null;
}

export function addressOfPrivateKey(privateKey: string): string {
  const secret = Uint8Array.from(Buffer.from(privateKey.replace(/^0x/i, ''), 'hex'));
  const publicKey = secp256k1.getPublicKey(secret, false);
  const hash = keccak_256(publicKey.slice(1));
  return `0x${Buffer.from(hash.slice(-20)).toString('hex')}`;
}

/** What Hyperliquid knows about a public address. Null when it did not answer. */
export async function roleOfAddress(
  address: string,
  fetchImpl: typeof fetch = fetch,
): Promise<'user' | 'missing' | { agentOf: string } | 'other' | null> {
  let answer: { role?: unknown; data?: { user?: unknown } };
  try {
    const res = await fetchImpl(INFO_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'userRole', user: address }),
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    answer = (await res.json()) as typeof answer;
  } catch {
    return null;
  }
  if (answer.role === 'agent' && typeof answer.data?.user === 'string' && /^0x[0-9a-f]{40}$/i.test(answer.data.user)) {
    return { agentOf: answer.data.user.toLowerCase() };
  }
  if (answer.role === 'user' || answer.role === 'missing') return answer.role;
  return typeof answer.role === 'string' ? 'other' : null;
}

export async function lookUpHyperliquidKey(
  rawKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<HyperliquidKeyLookup> {
  const key = normalizePrivateKey(rawKey);
  if (!key) return { kind: 'not_a_key' };
  // Only the public address is sent, never the key.
  const address = addressOfPrivateKey(key);
  const role = await roleOfAddress(address, fetchImpl);
  if (role === 'user') return { kind: 'main_wallet', account: address };
  if (role === 'missing') return { kind: 'unknown_key' };
  if (role !== null && role !== 'other') return { kind: 'api_wallet', account: role.agentOf };
  return { kind: 'unreachable' };
}
