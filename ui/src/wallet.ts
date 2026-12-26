// Wallets in this browser, and the one permission MATS asks them for.
// https://eips.ethereum.org/EIPS/eip-6963

import { useEffect, useState } from 'react';
import { api } from './api';
import type { AccountView } from './types';

interface Provider {
  request(call: { method: string; params?: unknown[] }): Promise<unknown>;
}

export interface Wallet {
  id: string;
  /** Missing for an older wallet that does not say its name. */
  name: string | null;
  icon: string | null;
  provider: Provider;
}

interface Announcement extends Event {
  detail?: { info?: { rdns?: string; name?: string; icon?: string }; provider?: Provider };
}

/** Null while the wallets are still answering. */
export function useWallets(): Wallet[] | null {
  const [found, setFound] = useState<Wallet[] | null>(null);
  useEffect(() => {
    const wallets = new Map<string, Wallet>();
    const hear = (event: Announcement) => {
      const { info, provider } = event.detail ?? {};
      if (!info?.rdns || !provider) return;
      // Only a picture: anything else in this field could run as a page.
      const icon = info.icon?.startsWith('data:image/') ? info.icon : null;
      wallets.set(info.rdns, { id: info.rdns, name: info.name ?? null, icon, provider });
      setFound([...wallets.values()]);
    };
    window.addEventListener('eip6963:announceProvider', hear);
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    const timer = window.setTimeout(() => {
      const { ethereum } = window as { ethereum?: Provider };
      if (wallets.size === 0) setFound(ethereum ? [{ id: 'ethereum', name: null, icon: null, provider: ethereum }] : []);
    }, 400);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('eip6963:announceProvider', hear);
    };
  }, []);
  return found;
}

export type WalletStep = 'open' | 'sign' | 'send';

/** The only thing a wallet is ever asked to sign here. It lets a key trade; no money can leave with it. */
const PERMISSION = 'HyperliquidTransaction:ApproveAgent';

/** Address, permission, signature. The key that may trade is made and kept by the MATS server. */
export async function connectWallet({ provider }: Wallet, onStep: (step: WalletStep) => void): Promise<AccountView> {
  onStep('open');
  const [address] = (await provider.request({ method: 'eth_requestAccounts' })) as string[];
  const chain = await provider.request({ method: 'eth_chainId' });
  const chainId = typeof chain === 'number' ? `0x${chain.toString(16)}` : String(chain);
  const typedData = await api.permission(address ?? '', chainId);
  if (typedData.primaryType !== PERMISSION) throw new Error('This is not the permission to trade');
  onStep('sign');
  const signature = await provider.request({ method: 'eth_signTypedData_v4', params: [address, JSON.stringify(typedData)] });
  onStep('send');
  return api.givePermission(String(signature));
}
