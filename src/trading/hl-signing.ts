// ─── Signing an order ───
// Hyperliquid's own scheme: the order is packed and hashed, and the hash is
// signed as the "connectionId" of an Agent (EIP-712, chain 1337). The key never
// leaves this computer; Hyperliquid only gets the signature.
// https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/signing

import { encode as pack } from '@msgpack/msgpack';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 as hash } from '@noble/hashes/sha3.js';

const text = (s: string) => new TextEncoder().encode(s);
const join = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]));

function number(value: number | bigint, bytes: number): Uint8Array {
  const out = new Uint8Array(bytes);
  new DataView(out.buffer).setBigUint64(bytes - 8, BigInt(value));
  return out;
}

const DOMAIN = hash(
  join(
    hash(text('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)')),
    hash(text('Exchange')),
    hash(text('1')),
    number(1337, 32),
    new Uint8Array(32),
  ),
);
const AGENT = hash(text('Agent(string source,bytes32 connectionId)'));
const MAINNET = hash(text('a'));
const NO_VAULT = new Uint8Array([0]);

export interface Signature {
  r: string;
  s: string;
  v: number;
}

export function signAction(privateKey: string, action: Record<string, unknown>, nonce: number): Signature {
  const connection = hash(join(pack(action), number(nonce, 8), NO_VAULT));
  const digest = hash(join(new Uint8Array([0x19, 0x01]), DOMAIN, hash(join(AGENT, MAINNET, connection))));
  const signed = secp256k1.sign(digest, Uint8Array.from(Buffer.from(privateKey.replace(/^0x/i, ''), 'hex')), { format: 'recovered', prehash: false });
  // Hyperliquid wants the two numbers without zeros in front.
  const hex = (bytes: Uint8Array) => `0x${BigInt(`0x${Buffer.from(bytes).toString('hex')}`).toString(16)}`;
  return { r: hex(signed.slice(1, 33)), s: hex(signed.slice(33, 65)), v: signed[0]! + 27 };
}
