// ─── HTTP routes for connecting an AI ───
// Everything the "Connect an AI" window needs. The rule behind all of it:
// the screen may only say what was checked.

import { canInstall } from './cli-install.ts';
import { CliLoginManager } from './cli-login.ts';
import { getCliLoginManager, getLLMRouter } from './index.ts';
import { isValidProviderType, saveProviderApiKey } from './provider-store.ts';
import type { LLMProviderType, ProviderStatus } from './provider.ts';

interface JsonReply {
  status: number;
  body: Record<string, unknown>;
}

const KEY_NAMES: Partial<Record<LLMProviderType, string>> = {
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  gemini: 'GEMINI_API_KEY',
  ollama: 'OLLAMA_API_KEY',
};

const ok = (body: Record<string, unknown> = {}): JsonReply => ({ status: 200, body: { success: true, ...body } });
const refuse = (status: number, code: string, error: string): JsonReply => ({
  status,
  body: { success: false, code, error },
});

function overview(providers: ProviderStatus[]): Record<string, unknown> {
  const router = getLLMRouter();
  const defaultProvider = router.getDefaultProvider();
  return {
    defaultProvider,
    defaultModel: router.getDefaultModelForProvider(defaultProvider),
    chosenByUser: router.hasUserChoice(),
    providers: providers.map((p) => ({ ...p, canInstall: canInstall(p.id) })),
  };
}

const textField = (body: Record<string, unknown>, name: string): string | null | undefined => {
  const value = body[name];
  if (value === undefined) return undefined;
  return typeof value === 'string' && !/[\r\n]/.test(value) ? value.trim() : null;
};

/** Returns null when the path is not one of ours. */
export async function handleProviderRoute(
  method: string,
  pathname: string,
  query: URLSearchParams,
  body: Record<string, unknown>,
): Promise<JsonReply | null> {
  if (pathname !== '/api/providers' && !pathname.startsWith('/api/providers/')) return null;
  const router = getLLMRouter();
  const action = pathname.slice('/api/providers'.length);

  if (method === 'GET') {
    if (action === '') {
      return { status: 200, body: overview(await router.getProviderStatusesQuickly()) };
    }
    const id = query.get('provider');
    if (!isValidProviderType(id)) return refuse(400, 'bad_provider', 'Invalid provider ID');
    if (action === '/models') return ok({ models: await router.listModelsFor(id) });
    if (action === '/login') return ok({ login: getCliLoginManager().get(id) });
    return refuse(404, 'not_found', 'Unknown provider route');
  }
  if (method !== 'POST') return refuse(405, 'bad_method', 'Use GET or POST');

  const id = body['provider'];
  if (!isValidProviderType(id)) return refuse(400, 'bad_provider', 'Invalid provider ID');

  switch (action) {
    case '/default': {
      const model = textField(body, 'defaultModel');
      if (model === null) return refuse(400, 'bad_model', 'Invalid defaultModel');
      router.setDefaultProvider(id, model);
      if (!model) {
        // The model used last time may be gone since then.
        const instead = await router.insteadOf(id, router.getDefaultModelForProvider(id));
        if (instead) router.setProviderDefaultModel(id, instead);
      }
      return ok({ defaultProvider: id, defaultModel: router.getDefaultModelForProvider(id) });
    }

    case '/check': {
      router.forgetProvider(id);
      return ok({ status: await router.checkProvider(id) });
    }

    case '/test': {
      const result = await router.testProvider(id);
      return { status: 200, body: { success: result.ok, ...result } };
    }

    case '/configure':
      return configure(id, body);

    case '/login': {
      if (!CliLoginManager.supports(id)) return refuse(400, 'needs_key', `${id} is connected with a key, not a sign-in`);
      return ok({ login: getCliLoginManager().start(id) });
    }

    case '/login/cancel':
      return ok({ login: getCliLoginManager().cancel(id) });

    case '/login/code': {
      const code = textField(body, 'code');
      if (!code || !getCliLoginManager().submitCode(id, code)) {
        return refuse(400, 'bad_code', 'This sign-in is not waiting for a code');
      }
      return ok({ login: getCliLoginManager().get(id) });
    }

    default:
      return refuse(404, 'not_found', 'Unknown provider route');
  }
}

async function configure(id: LLMProviderType, body: Record<string, unknown>): Promise<JsonReply> {
  const router = getLLMRouter();
  const apiKey = textField(body, 'apiKey');
  const baseUrl = textField(body, 'baseUrl');
  const model = textField(body, 'defaultModel');

  const keyName = KEY_NAMES[id];
  if (apiKey !== undefined) {
    if (!keyName) return refuse(400, 'needs_login', `${id} is connected with a sign-in, not a key`);
    if (apiKey === null || apiKey.startsWith('!')) return refuse(400, 'bad_key', 'This is not a key');
  }
  if (model === null || model === '') return refuse(400, 'bad_model', 'Invalid defaultModel');

  let address: string | undefined;
  if (baseUrl !== undefined) {
    if (id !== 'ollama' && id !== 'openai') return refuse(400, 'bad_url', 'Only ollama and openai have an address');
    try {
      const url = new URL(baseUrl ?? '');
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol');
      address = url.toString().replace(/\/+$/, '');
    } catch {
      return refuse(400, 'bad_url', 'The address must start with http:// or https://');
    }
    // A key belongs to one address. No other one gets to see it.
    const elsewhere = new URL(address).host !== new URL(router.getProviderBaseUrl(id)).host;
    if (elsewhere && id === 'openai' && apiKey === undefined && process.env['OPENAI_API_KEY']) {
      return refuse(400, 'needs_own_key', 'The saved key belongs to another address. Send the key for this address with it.');
    }
  }

  // Ask the provider first: a key that it refuses is never saved, and nothing else is changed.
  if (apiKey && id !== 'ollama') {
    const verdict = await router.verifyKeyFor(id, apiKey, address);
    if (verdict.state === 'key_rejected') return refuse(400, 'key_rejected', verdict.detail);
  }
  if (typeof apiKey === 'string' && keyName) saveProviderApiKey(keyName, apiKey, true);
  if (address !== undefined && (id === 'ollama' || id === 'openai')) router.setProviderBaseUrl(id, address);
  if (model !== undefined) router.setProviderDefaultModel(id, model);

  router.forgetProvider(id);
  return ok({ status: await router.checkProvider(id) });
}
