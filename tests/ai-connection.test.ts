import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AntigravityCliProvider,
  ClaudeCodeCliProvider,
  CodexCliProvider,
  cliCallError,
  type CliExecRunner,
} from '../src/llm/cli-providers.ts';
import { canInstall, type Installer } from '../src/llm/cli-install.ts';
import { CliLoginManager, findLoginUrl, type LoginSpawner } from '../src/llm/cli-login.ts';
import { LAST_KNOWN_GOOD_MS, ProviderHealthBook, classifyCliFailure, failureOf, isAuthFailure } from '../src/llm/provider-health.ts';
import { chooseProviderForThisRun, getLLMRouter } from '../src/llm/index.ts';
import { ProviderConfigStore } from '../src/llm/provider-store.ts';
import { handleProviderRoute } from '../src/llm/provider-routes.ts';
import { LLMRouter } from '../src/llm/router.ts';
import { AnthropicProvider } from '../src/llm/anthropic-provider.ts';
import { GeminiProvider } from '../src/llm/gemini-provider.ts';
import { OllamaProvider } from '../src/llm/ollama-provider.ts';
import { ALL_PROVIDER_TYPES, type LLMProvider, type LLMProviderType, type ProviderStatus } from '../src/llm/provider.ts';
import { saveEnvValues } from '../src/config/env-file.ts';

const fail = (fields: Record<string, unknown>) => Object.assign(new Error(String(fields['message'] ?? 'Command failed')), fields);

// What the real programs print when nobody is signed in (recorded 2026-12-26).
const SIGNED_OUT = {
  agy: fail({ code: 1, stdout: '', stderr: "Error: not signed in; run 'agy login' to sign in\n" }),
  codex: fail({ code: 1, stdout: '', stderr: 'Not logged in\n' }),
  claude: fail({ code: 1, stdout: '{\n  "loggedIn": false,\n  "authMethod": "none"\n}\n', stderr: '' }),
};
const TOO_SLOW = fail({ message: 'Command failed: agy login --status', code: null, killed: true, signal: 'SIGTERM', stdout: '', stderr: '' });
const MISSING = fail({ message: 'spawn agy ENOENT', code: 'ENOENT' });

const status = (state: ProviderStatus['state'], extra: Partial<ProviderStatus> = {}): ProviderStatus => ({
  id: 'antigravity',
  label: 'x',
  authKind: 'cli_oauth',
  state,
  connected: state === 'ready',
  configured: true,
  defaultModel: 'm',
  maskedHint: null,
  accountLabel: null,
  loginCommand: null,
  detail: state,
  ...extra,
});

describe('the sign-in status says only what was checked', () => {
  const providers: Array<[string, (runner: CliExecRunner) => LLMProvider, Error]> = [
    ['Antigravity', (r) => new AntigravityCliProvider(r), SIGNED_OUT.agy],
    ['Codex', (r) => new CodexCliProvider(r), SIGNED_OUT.codex],
    ['Claude Code', (r) => new ClaudeCodeCliProvider(r), SIGNED_OUT.claude],
  ];

  it.each(providers)('%s: signed out, too slow and not installed are three different answers', async (_name, make, signedOut) => {
    const ask = async (err: Error) => (await make(async () => Promise.reject(err)).getStatus!());
    expect(await ask(signedOut)).toMatchObject({ state: 'signed_out', connected: false });
    // The old code called every one of these "Not signed in".
    expect(await ask(TOO_SLOW)).toMatchObject({ state: 'unknown', connected: false });
    expect(await ask(MISSING)).toMatchObject({ state: 'not_installed', connected: false, configured: false });
    expect(await ask(fail({ code: 134, stdout: '', stderr: 'Segmentation fault' }))).toMatchObject({ state: 'unknown' });
  });

  it('is connected only when the program says so', async () => {
    const agy = new AntigravityCliProvider(async () => ({ stdout: 'Signed in as someone@example.com\n', stderr: '' }));
    expect(await agy.getStatus()).toMatchObject({ state: 'ready', connected: true });
    // Exit code 0, but the answer itself says "no".
    const claude = new ClaudeCodeCliProvider(async () => ({ stdout: '{"loggedIn": false}', stderr: '' }));
    expect(await claude.getStatus()).toMatchObject({ state: 'signed_out', connected: false });
  });

  it('gives the check long enough for a busy computer', async () => {
    const seen: number[] = [];
    await new AntigravityCliProvider(async (_bin, _args, o) => {
      seen.push(o.timeout);
      return { stdout: 'ok', stderr: '' };
    }).getStatus();
    expect(seen).toEqual([20_000]);
  });

  it('recognises a refused sign-in in the middle of work', () => {
    expect(classifyCliFailure(SIGNED_OUT.codex)).toBe('signed_out');
    expect(isAuthFailure('Gemini API error 401: ...')).toBe(true);
    expect(isAuthFailure('HTTP 500 after 40 seconds')).toBe(false);
  });
});

describe('keys are checked with the provider before they count', () => {
  beforeEach(() => {
    process.env['ANTHROPIC_API_KEY'] = 'sk-ant-made-up';
    process.env['GEMINI_API_KEY'] = 'made-up';
  });
  afterEach(() => {
    delete process.env['ANTHROPIC_API_KEY'];
    delete process.env['GEMINI_API_KEY'];
    vi.unstubAllGlobals();
  });

  it('a made-up key is refused, not "Connected"', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      String(url).includes('anthropic')
        ? new Response('{"type":"error","error":{"type":"authentication_error"}}', { status: 401 })
        : new Response('{"error":{"message":"API key not valid. Please pass a valid API key."}}', { status: 400 }),
    );
    expect(await new AnthropicProvider().getStatus()).toMatchObject({ state: 'key_rejected', connected: false });
    expect(await new GeminiProvider().getStatus()).toMatchObject({ state: 'key_rejected', connected: false });
  });

  it('no key and no internet are different from a wrong key', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    expect(await new AnthropicProvider().getStatus()).toMatchObject({ state: 'unknown', connected: false });
    delete process.env['ANTHROPIC_API_KEY'];
    expect(await new AnthropicProvider().getStatus()).toMatchObject({ state: 'no_key', connected: false });
  });
});

describe('Ollama is ready only when the chosen model can answer', () => {
  afterEach(() => vi.unstubAllGlobals());
  const server = (answers: Record<string, number>) =>
    vi.stubGlobal('fetch', async (url: string) => {
      const path = new URL(String(url)).pathname;
      return new Response(path === '/api/tags' ? '{"models":[]}' : '{}', { status: answers[path] ?? 200 });
    });

  it('tells no account, missing model and ready apart', async () => {
    const ollama = new OllamaProvider({ baseUrl: 'http://127.0.0.1:11434' });
    server({ '/api/me': 401 });
    expect(await ollama.getStatus('glm-5.3-flash:cloud')).toMatchObject({ state: 'signed_out', connected: false });
    server({ '/api/show': 404 });
    expect(await ollama.getStatus('llama-none')).toMatchObject({ state: 'no_model', connected: false });
    server({});
    expect(await ollama.getStatus('glm-5.3-flash:cloud')).toMatchObject({ state: 'ready', connected: true });
  });
});

describe('ProviderHealthBook', () => {
  it('keeps a confirmed answer when one check is too slow, but not for ever', async () => {
    let now = 1_000;
    const book = new ProviderHealthBook(() => now);
    await book.check('a', async () => status('ready', { detail: 'someone@example.com' }));
    now += LAST_KNOWN_GOOD_MS - 1;
    expect(await book.check('a', async () => status('unknown', { detail: 'too slow' }))).toMatchObject({
      state: 'ready',
      detail: 'someone@example.com',
      checkNote: 'too slow',
      checkedAt: 1_000,
    });
    now += 2;
    expect(await book.check('a', async () => status('unknown'))).toMatchObject({ state: 'unknown', connected: false });
  });

  it('believes "signed out" at once', async () => {
    const book = new ProviderHealthBook();
    await book.check('a', async () => status('ready'));
    expect(await book.check('a', async () => status('signed_out'))).toMatchObject({ state: 'signed_out', connected: false });
  });

  it('runs one check for everybody who asks, and forgets an overtaken one', async () => {
    const book = new ProviderHealthBook();
    let calls = 0;
    let release!: (s: ProviderStatus) => void;
    const slow = () => {
      calls += 1;
      return new Promise<ProviderStatus>((resolve) => (release = resolve));
    };
    const first = book.check('a', slow);
    const second = book.check('a', slow);
    expect(calls).toBe(1);
    book.forget('a'); // the user signed in with another account meanwhile
    release(status('signed_out'));
    await Promise.all([first, second]);
    expect(book.peek('a')).toBeUndefined();
  });
});

describe('LLMRouter', () => {
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'mats-router-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const fake = (getStatus: () => Promise<ProviderStatus>, chat?: LLMProvider['chat']): LLMProvider => ({
    name: 'fake',
    chat: chat ?? (async () => ({ content: 'OK', model: 'm', latencyMs: 5 })),
    isAvailable: async () => true,
    getStatus,
  });
  const routerWith = (byId: Partial<Record<LLMProviderType, LLMProvider>>) => {
    const providers = Object.fromEntries(
      ALL_PROVIDER_TYPES.map((id) => [id, byId[id] ?? fake(async () => status('no_key', { id }))]),
    );
    const store = new ProviderConfigStore(join(dir, 'provider-config.json'));
    return { router: new LLMRouter({ store, providers }), store };
  };

  it('answers the page in time and says "checking" while a check is slow', async () => {
    const { router } = routerWith({ antigravity: fake(() => new Promise(() => undefined)) });
    const started = Date.now();
    const list = await router.getProviderStatusesQuickly(60);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(list.find((s) => s.id === 'antigravity')).toMatchObject({ state: 'checking', connected: false });
  });

  it('keeps the AI the user chose when it is not ready at start', async () => {
    const { router, store } = routerWith({
      antigravity: fake(async () => status('unknown')),
      ollama: fake(async () => status('ready', { id: 'ollama' })),
    });
    router.setDefaultProvider('antigravity', 'gemini-helium-medium');
    await chooseProviderForThisRun(router, 'antigravity');
    expect(router.getDefaultProvider()).toBe('antigravity');
    expect(store.getState().defaultProvider).toBe('antigravity');
  });

  it('without a choice it uses one that is ready, and does not save it as the user\'s choice', async () => {
    const { router, store } = routerWith({ codex: fake(async () => status('ready', { id: 'codex' })) });
    await chooseProviderForThisRun(router, undefined);
    expect(router.getDefaultProvider()).toBe('codex');
    expect(router.hasUserChoice()).toBe(false);
    // Another model for one agent chooses nothing for the others, neither now nor at the next start.
    store.setAgentOverride('skeptics', 'claude-code', 'opus');
    router.setProviderDefaultModel('codex', 'gpt-6.3-astra');
    expect(router.hasUserChoice()).toBe(false);
    expect(new ProviderConfigStore(join(dir, 'provider-config.json')).getState()).toMatchObject({ agentOverrides: { skeptics: { model: 'opus' } } });
    expect(new ProviderConfigStore(join(dir, 'provider-config.json')).getState().defaultProvider).toBeUndefined();
    router.setDefaultProvider('codex');
    expect(router.hasUserChoice()).toBe(true);
    expect(new ProviderConfigStore(join(dir, 'provider-config.json')).getState().defaultProvider).toBe('codex');
  });

  it('"Test" really asks the model, and says so when it fails', async () => {
    const asked: string[] = [];
    const { router } = routerWith({
      antigravity: fake(async () => status('ready'), async (r) => {
        asked.push(String(r.model));
        throw new Error('agy: quota exceeded');
      }),
      codex: fake(async () => status('signed_out', { id: 'codex' })),
    });
    router.setProviderDefaultModel('antigravity', 'gemini-helium-medium');
    expect(await router.testProvider('antigravity')).toMatchObject({ ok: false, asked: true, detail: 'agy: quota exceeded' });
    expect(asked).toEqual(['gemini-helium-medium']);
    expect(await router.testProvider('codex')).toMatchObject({ ok: false, asked: false });
  });

  it('asks again after the AI refused the sign-in during work', async () => {
    let state: ProviderStatus['state'] = 'ready';
    const { router } = routerWith({
      antigravity: fake(async () => status(state), async () => {
        throw new Error('Not signed in. Run `agy login`');
      }),
    });
    await router.checkProvider('antigravity');
    state = 'signed_out';
    await expect(router.chat({ provider: 'antigravity', messages: [], temperature: 0 })).rejects.toThrow('Not signed in');
    const list = await router.getProviderStatusesQuickly(500);
    expect(list.find((s) => s.id === 'antigravity')).toMatchObject({ state: 'signed_out' });
  });
});

describe('a failed call', () => {
  it('names the reason and never repeats our question', () => {
    const question = 'Market: json timeout connection secret-context';
    const err = fail({ message: `Command failed: agy -p ${question}`, code: 1, stdout: '', stderr: 'Error: model quota exceeded\n' });
    const clean = cliCallError('agy', 'agy login', 90_000, err);
    expect(clean.message).toBe('agy: Error: model quota exceeded');
    expect(cliCallError('agy', 'agy login', 90_000, { ...SIGNED_OUT.agy, message: question }).message).toBe('Not signed in. Run `agy login`');
    expect(cliCallError('agy', 'agy login', 90_000, { killed: true, message: question }).message).toBe('agy timed out after 90 seconds');
  });
});

describe('why an AI gave no answer', () => {
  it.each([
    ['agy: Error: model quota exceeded', 'quota'],
    ["codex: You've hit your usage limit. Try again at 3:14 PM.", 'quota'],
    ["claude: You've hit your limit · resets 5pm", 'quota'],
    ['OpenAI error 429: Too Many Requests', 'quota'],
    ['Gemini error 429: RESOURCE_EXHAUSTED', 'quota'],
    ['Your credit balance is too low to access the Anthropic API.', 'quota'],
    ['Not signed in. Run `agy login`', 'signed_out'],
    ['agy timed out after 90 seconds', 'timeout'],
    ['fetch failed', 'offline'],
    ['connect ECONNREFUSED 127.0.0.1:11434', 'offline'],
    ["This model's maximum context length is 8192 tokens", 'too_long'],
    ['model "x" not found, try pulling it first', 'model'],
    ['Unexpected token < in JSON at position 0', 'unreadable'],
    ['Something else', 'other'],
  ])('%s -> %s', (message, failure) => {
    expect(failureOf(message)).toBe(failure);
  });
});

describe('one-click sign-in', () => {
  class FakeChild extends EventEmitter {
    stdin = new PassThrough();
    stdout = new PassThrough();
    stderr = new PassThrough();
    exitCode: number | null = null;
    signalCode: string | null = null;
    kill = vi.fn(() => {
      this.signalCode = 'SIGTERM';
      return true;
    });
    end(code: number) {
      this.exitCode = code;
      this.emit('close', code);
    }
  }
  const setUp = (answers: ProviderStatus['state'][], options: { timeoutMs?: number; missing?: boolean[] } = {}) => {
    const child = new FakeChild();
    const installing = new FakeChild();
    const started: string[] = [];
    const spawner = ((bin: string, args: readonly string[]) => {
      started.push([bin, ...args].join(' '));
      return child;
    }) as unknown as LoginSpawner;
    const missing = options.missing ?? [false];
    const manager = new CliLoginManager(async () => status(answers.length > 1 ? answers.shift()! : answers[0]!), {
      spawner,
      pollMs: 5,
      timeoutMs: options.timeoutMs,
      isMissing: () => (missing.length > 1 ? missing.shift()! : missing[0]!),
      installer: ((id: string) => {
        started.push(`install ${id}`);
        return installing;
      }) as unknown as Installer,
    });
    return { child, installing, started, manager };
  };
  const settle = () => new Promise((r) => setTimeout(r, 40));

  it('runs the official command once, shows its page, and is done only when the program confirms', async () => {
    const { child, started, manager } = setUp(['ready']);
    manager.start('antigravity');
    manager.start('antigravity');
    expect(started).toEqual(['agy login']);
    child.stdout.write('Open this page:\n\u001b[4mhttps://accounts.google.com/o/oauth2/auth?x=1&redirect_uri=http%3A%2F%2Flocalhost%3A9\u001b[0m\n');
    await settle();
    expect(manager.get('antigravity')).toMatchObject({ phase: 'waiting', url: expect.stringContaining('https://accounts.google.com/o/oauth2/auth?x=1') });
    child.end(0);
    await settle();
    expect(manager.get('antigravity')).toMatchObject({ phase: 'done' });
  });

  it('a command that ends well without a sign-in is not called connected', async () => {
    const { child, manager } = setUp(['signed_out', 'signed_out', 'ready']);
    manager.start('ollama');
    child.end(0);
    await new Promise((r) => setTimeout(r, 3));
    expect(manager.get('ollama')?.phase).not.toBe('done');
    await settle();
    expect(manager.get('ollama')).toMatchObject({ phase: 'done' });
  });

  it('reports failure, cancel and time limit, and stops the program', async () => {
    const failed = setUp(['signed_out']);
    failed.manager.start('codex');
    failed.child.stderr.write('Paste code here if prompted > Error: access denied\n');
    await settle();
    failed.child.end(1);
    await settle();
    expect(failed.manager.get('codex')).toMatchObject({ phase: 'failed', message: 'Error: access denied' });

    const cancelled = setUp(['signed_out']);
    cancelled.manager.start('codex');
    expect(cancelled.manager.cancel('codex')).toMatchObject({ phase: 'cancelled' });
    expect(cancelled.child.kill).toHaveBeenCalledWith('SIGTERM');

    const slow = setUp(['signed_out'], { timeoutMs: 10 });
    slow.manager.start('codex');
    await settle();
    expect(slow.manager.get('codex')).toMatchObject({ phase: 'timed_out' });
    expect(slow.child.kill).toHaveBeenCalled();
  });

  it('a missing program is installed first, and its sign-in follows by itself', async () => {
    const { child, installing, started, manager } = setUp(['signed_out', 'ready'], { missing: [true, false] });
    expect(manager.start('codex')).toMatchObject({ phase: 'installing', step: 'install' });
    manager.start('codex');
    expect(started).toEqual(['install codex']);
    installing.end(0);
    await settle();
    expect(started).toEqual(['install codex', 'codex login']);
    expect(manager.get('codex')).toMatchObject({ step: 'sign_in' });
    child.end(0);
    await settle();
    expect(manager.get('codex')).toMatchObject({ phase: 'done' });
  });

  it('after an installation nobody signs in twice', async () => {
    const { installing, started, manager } = setUp(['ready'], { missing: [true, false] });
    manager.start('claude-code');
    installing.end(0);
    await settle();
    expect(started).toEqual(['install claude-code']);
    expect(manager.get('claude-code')).toMatchObject({ phase: 'done' });
  });

  it('an installation that leaves no program is a failure, whatever the installer says', async () => {
    const { installing, started, manager } = setUp(['signed_out'], { missing: [true] });
    manager.start('antigravity');
    installing.stderr.write('curl: (6) Could not resolve host: antigravity.google\n');
    await settle();
    installing.end(0);
    await settle();
    expect(manager.get('antigravity')).toMatchObject({
      phase: 'failed',
      step: 'install',
      message: 'curl: (6) Could not resolve host: antigravity.google',
    });
    expect(started).toEqual(['install antigravity']);
  });

  it('only programs with an official installer are installed', () => {
    expect((['antigravity', 'codex', 'claude-code'] as const).every(canInstall)).toBe(process.platform !== 'win32');
    expect(canInstall('ollama')).toBe(false);
    expect(canInstall('gemini')).toBe(false);
  });

  it('passes a pasted code on, one line only, and only where a code is expected', async () => {
    const { child, manager } = setUp(['ready']);
    const typed: string[] = [];
    child.stdin.on('data', (d) => typed.push(String(d)));
    manager.start('claude-code');
    expect(manager.submitCode('claude-code', 'abc\nrm -rf /')).toBe(false);
    expect(manager.submitCode('claude-code', ' abc#123 ')).toBe(true);
    await settle();
    expect(typed.join('')).toBe('abc#123\n');
    const other = setUp(['ready']);
    other.manager.start('codex');
    expect(other.manager.submitCode('codex', 'abc')).toBe(false);
  });

  it('never shows a link that is not the provider\'s own', () => {
    expect(findLoginUrl('see https://evil.example/login and http://accounts.google.com/x', ['accounts.google.com'])).toBeNull();
    expect(findLoginUrl('https://accounts.google.com.evil.example/x', ['accounts.google.com'])).toBeNull();
  });

  it('providers with a key have no sign-in command', () => {
    expect(CliLoginManager.supports('gemini')).toBe(false);
    expect(() => setUp(['ready']).manager.start('gemini')).toThrow();
  });
});

describe('saving a key', () => {
  let dir: string;
  let file: string;
  const previous = process.env['MATS_ENV_FILE'];
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mats-env-'));
    file = join(dir, '.env');
    process.env['MATS_ENV_FILE'] = file;
  });
  afterEach(() => {
    if (previous === undefined) delete process.env['MATS_ENV_FILE'];
    else process.env['MATS_ENV_FILE'] = previous;
    delete process.env['ANTHROPIC_API_KEY'];
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  });
  const post = (path: string, body: Record<string, unknown>) =>
    handleProviderRoute('POST', path, new URLSearchParams(), body);

  it('a key the provider refuses is not saved and not used', async () => {
    writeFileSync(file, 'OTHER=1\n');
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 401 }));
    expect(await post('/api/providers/configure', { provider: 'anthropic', apiKey: 'sk-ant-wrong' })).toMatchObject({
      status: 400,
      body: { success: false, code: 'key_rejected' },
    });
    expect(readFileSync(file, 'utf-8')).toBe('OTHER=1\n');
    expect(process.env['ANTHROPIC_API_KEY']).toBeUndefined();
  });

  it('a good key is saved, readable by the owner only, and the status is real', async () => {
    vi.stubGlobal('fetch', async () => new Response('{"data":[{"id":"claude-sonnet-5-6"}]}', { status: 200 }));
    expect(await post('/api/providers/configure', { provider: 'anthropic', apiKey: 'sk-ant-good' })).toMatchObject({
      status: 200,
      body: { success: true, status: { state: 'ready', connected: true } },
    });
    expect(readFileSync(file, 'utf-8')).toBe('ANTHROPIC_API_KEY=sk-ant-good\n');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    // Clearing the field disconnects it.
    expect(await post('/api/providers/configure', { provider: 'anthropic', apiKey: '' })).toMatchObject({
      body: { status: { state: 'no_key', connected: false } },
    });
  });

  it('a key is never sent to an address that is not its own', async () => {
    vi.stubEnv('OPENAI_API_KEY', '');
    const asked: string[] = [];
    let answer = 200;
    vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => {
      asked.push(`${String(url)} ${(init?.headers as Record<string, string>)?.['Authorization'] ?? ''}`);
      return new Response('{"data":[{"id":"gpt-6-luna"}]}', { status: answer });
    });
    const router = getLLMRouter();
    const home = router.getProviderBaseUrl('openai');
    const set = (change: Record<string, unknown>) => post('/api/providers/configure', { provider: 'openai', ...change });
    try {
      await set({ apiKey: 'sk-first' });
      asked.length = 0;
      expect(await set({ baseUrl: 'https://other.example/v1' })).toMatchObject({ status: 400, body: { code: 'needs_own_key' } });
      expect(asked).toEqual([]);
      // A key that the other address refuses changes neither the key nor the address.
      answer = 401;
      expect(await set({ baseUrl: 'https://other.example/v1', apiKey: 'sk-second' })).toMatchObject({ status: 400, body: { code: 'key_rejected' } });
      expect(asked).toEqual(['https://other.example/v1/models Bearer sk-second']);
      expect([router.getProviderBaseUrl('openai'), process.env['OPENAI_API_KEY']]).toEqual([home, 'sk-first']);
      answer = 200;
      expect(await set({ baseUrl: 'https://other.example/v1', apiKey: 'sk-second' })).toMatchObject({ status: 200 });
      expect([router.getProviderBaseUrl('openai'), process.env['OPENAI_API_KEY']]).toEqual(['https://other.example/v1', 'sk-second']);
      expect(asked.filter((line) => line.includes('other.example') && !line.endsWith('Bearer sk-second'))).toEqual([]);
    } finally {
      router.setProviderBaseUrl('openai', home);
      vi.unstubAllEnvs();
    }
  });

  it('changes one line, keeps the rest, and refuses what could add a second setting', () => {
    writeFileSync(file, '# mine\nA=1\nTOKEN=old\nB=2');
    saveEnvValues({ TOKEN: 'a$&b', NAME: 'two words' });
    expect(readFileSync(file, 'utf-8')).toBe("# mine\nA=1\nTOKEN='a$&b'\nB=2\nNAME='two words'\n");
    for (const bad of ['x\nHYPERLIQUID_PRIVATE_KEY=1', '!rm -rf /', "a'b"]) {
      expect(() => saveEnvValues({ TOKEN: bad })).toThrow();
    }
    expect(readFileSync(file, 'utf-8')).toContain("TOKEN='a$&b'");
    delete process.env['TOKEN'];
    delete process.env['NAME'];
  });

  it('sign-in providers take no key and key providers have no sign-in', async () => {
    expect(await post('/api/providers/configure', { provider: 'codex', apiKey: 'x' })).toMatchObject({ body: { code: 'needs_login' } });
    expect(await post('/api/providers/login', { provider: 'gemini' })).toMatchObject({ body: { code: 'needs_key' } });
    expect(await post('/api/providers/login', { provider: 'agy; rm' })).toMatchObject({ body: { code: 'bad_provider' } });
    expect(existsSync(file)).toBe(false);
  });
});

describe('a short cut in the connection', () => {
  const cut = Object.assign(new Error('Command failed'), {
    code: 1,
    stdout: '',
    stderr: 'error: Eligibility check failed: Post "https://example.invalid/v1:load": EOF',
  });
  const ask = (runner: CliExecRunner) =>
    new AntigravityCliProvider(runner).chat({ messages: [{ role: 'user', content: 'hi' }], temperature: 0, responseFormat: 'text' });

  it('is asked once more', async () => {
    let calls = 0;
    const answer = await ask(async () => {
      if (++calls === 1) throw cut;
      return { stdout: '{"response":"hello"}', stderr: '' };
    });
    expect(calls).toBe(2);
    expect(answer.content).toBe('hello');
  });

  it('is asked only once more, and a refused account not at all', async () => {
    let calls = 0;
    await expect(ask(async () => ((calls += 1), Promise.reject(cut)))).rejects.toThrow('agy: error: Eligibility check failed');
    expect(calls).toBe(2);

    calls = 0;
    await expect(ask(async () => ((calls += 1), Promise.reject(SIGNED_OUT.agy)))).rejects.toThrow('Not signed in');
    expect(calls).toBe(1);
  });
});

describe('a model that its program no longer has', () => {
  const LIST = 'gemini-4-hydrogen-low\tA\ngemini-4-hydrogen-medium\tB\ngemini-4.5-carbon-low\tC\n';
  const agyWith = (list: string | Error) =>
    new AntigravityCliProvider(async (_bin, args) => {
      if (args[0] !== 'models') return { stdout: 'ok', stderr: '' };
      if (list instanceof Error) throw list;
      return { stdout: list, stderr: '' };
    });
  const routerWith = (agy: AntigravityCliProvider, chosen: string) => {
    const store = new ProviderConfigStore(join(mkdtempSync(join(tmpdir(), 'mats-gone-')), 'provider-config.json'));
    store.setProviderDefaultModel('antigravity', chosen);
    return new LLMRouter({ store, providers: { antigravity: agy } });
  };

  it('is missing only when the program itself has listed the others', async () => {
    expect(await agyWith(LIST).lacks('gemini-4-hydrogen-medium')).toBe(false);
    expect(await agyWith(LIST).lacks('gemini-3-carbon-low')).toBe(true);
    // No list: MATS knows a few names itself, but that proves nothing.
    expect(await agyWith(TOO_SLOW).lacks('gemini-3-carbon-low')).toBe(false);
    const codex = new CodexCliProvider(async () => ({ stdout: JSON.stringify({ models: [{ slug: 'gpt-6.2-sol', visibility: 'list' }] }), stderr: '' }));
    expect(await codex.lacks('gpt-5.4-mini')).toBe(true);
    expect(await codex.lacks('gpt-6.2-sol')).toBe(false);
  });

  it('makes way for a newer one of its kind, otherwise for the usual one', async () => {
    const router = routerWith(agyWith(LIST), '');
    expect(await router.insteadOf('antigravity', 'gemini-4-hydrogen-medium')).toBeNull();
    expect(await router.insteadOf('antigravity', 'gemini-4-carbon-low')).toBe('gemini-4.5-carbon-low');
    expect(await router.insteadOf('antigravity', 'gemini-pro-orchestrator')).toBe('gemini-4-hydrogen-medium');
    expect(await routerWith(agyWith('claude-opus-5-5-low\tA\n'), '').insteadOf('antigravity', 'gemini-4-carbon-low')).toBe('claude-opus-5-5-low');
    // One that is asked with a key says so itself when a model is gone, and the owner chooses.
    expect(await router.insteadOf('openai', 'gpt-4')).toBeNull();
  });

  it('is not used again when the owner comes back to this AI', async () => {
    const shared = getLLMRouter();
    vi.spyOn(shared, 'setDefaultProvider').mockImplementation(() => undefined);
    vi.spyOn(shared, 'getDefaultModelForProvider').mockReturnValue('gpt-5.4-mini');
    const instead = vi.spyOn(shared, 'insteadOf').mockResolvedValue('gpt-6.2-sol');
    const saved = vi.spyOn(shared, 'setProviderDefaultModel').mockImplementation(() => undefined);
    const choose = (body: object) => handleProviderRoute('POST', '/api/providers/default', new URLSearchParams(), { provider: 'codex', ...body });
    await choose({});
    expect(saved.mock.calls).toEqual([['codex', 'gpt-6.2-sol']]);
    // Whoever names a model gets it.
    await choose({ defaultModel: 'gpt-6-luna' });
    expect(instead).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });
});
