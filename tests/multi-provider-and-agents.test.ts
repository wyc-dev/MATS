import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OpenAIProvider } from '../src/llm/openai-provider.ts';
import { AnthropicProvider } from '../src/llm/anthropic-provider.ts';
import { GeminiProvider } from '../src/llm/gemini-provider.ts';
import {
  AntigravityCliProvider,
  ClaudeCodeCliProvider,
  CodexCliProvider,
  type CliExecRunner,
} from '../src/llm/cli-providers.ts';
import { LLMRouter } from '../src/llm/router.ts';
import {
  ProviderConfigStore,
  maskSecret,
  providerConfigStore,
  saveProviderApiKey,
} from '../src/llm/provider-store.ts';
import { getLLMRouter } from '../src/llm/index.ts';
import { Server } from '../src/server.ts';
import { allAssignments, assign, assignmentOf, modelFor, release } from '../src/team/models.ts';
import { routesOf } from '../src/runtime/routes.ts';
import { playedMats } from './played.ts';
import type { LLMProvider, LLMRequest, LLMResponse } from '../src/llm/provider.ts';

describe('one AI for all, or one for each', () => {
  const tempDirs: string[] = [];
  const origEnv = {
    OPENAI_API_KEY: process.env['OPENAI_API_KEY'],
    ANTHROPIC_API_KEY: process.env['ANTHROPIC_API_KEY'],
    GEMINI_API_KEY: process.env['GEMINI_API_KEY'],
    MATS_API_TOKEN: process.env['MATS_API_TOKEN'],
  };
  let activeApi: Server | null = null;

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    if (activeApi) {
      await activeApi.stop();
      activeApi = null;
    }
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    release('all');
    getLLMRouter().setDefaultProvider('ollama');
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('calls OpenAI, Anthropic, and Gemini REST APIs with proper headers and formats', async () => {
    process.env['OPENAI_API_KEY'] = 'sk-test-openai-9999';
    process.env['ANTHROPIC_API_KEY'] = 'sk-ant-test-8888';
    process.env['GEMINI_API_KEY'] = 'AIza-test-gemini-7777';

    const captured: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        captured.push({ url: String(url), headers, body });

        if (String(url).includes('/chat/completions')) {
          return new Response(
            JSON.stringify({
              model: body['model'],
              choices: [{ message: { content: '{"ok":true}' } }],
              usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
            }),
            { status: 200 },
          );
        }
        if (String(url).includes('anthropic.com')) {
          return new Response(
            JSON.stringify({
              model: body['model'],
              content: [{ type: 'text', text: 'anthropic ok' }],
              usage: { input_tokens: 4, output_tokens: 2 },
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{"g":1}' }] } }],
            usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 },
          }),
          { status: 200 },
        );
      }),
    );

    const openai = new OpenAIProvider();
    const o1 = await openai.chat({
      messages: [{ role: 'user', content: 'hi' }],
      temperature: 0.2,
      model: 'gpt-5.4-mini',
      responseFormat: 'json',
    });
    expect(o1.content).toBe('{"ok":true}');
    expect(captured[0]!.headers.get('authorization')).toBe('Bearer sk-test-openai-9999');
    expect(captured[0]!.body['response_format']).toEqual({ type: 'json_object' });

    // Reasoning model (o3) omits temperature and uses max_completion_tokens
    await openai.chat({
      messages: [{ role: 'user', content: 'argue' }],
      temperature: 0.7,
      maxTokens: 512,
      model: 'o3',
      responseFormat: 'text',
    });
    expect('temperature' in captured[1]!.body).toBe(false);
    expect(captured[1]!.body['max_completion_tokens']).toBe(512);
    expect('response_format' in captured[1]!.body).toBe(false);

    const anthropic = new AnthropicProvider();
    const a1 = await anthropic.chat({
      messages: [
        { role: 'system', content: 'be strict' },
        { role: 'user', content: 'check' },
      ],
      temperature: 0.1,
      responseFormat: 'text',
    });
    expect(a1.content).toBe('anthropic ok');
    expect(captured[2]!.headers.get('x-api-key')).toBe('sk-ant-test-8888');
    expect(captured[2]!.headers.get('anthropic-version')).toBe('2023-06-01');
    expect(captured[2]!.body['system']).toBe('be strict');

    const gemini = new GeminiProvider();
    const g1 = await gemini.chat({
      messages: [
        { role: 'system', content: 'sys rule' },
        { role: 'user', content: 'run' },
      ],
      temperature: 0.2,
      responseFormat: 'json',
    });
    expect(g1.content).toBe('{"g":1}');
    expect(captured[3]!.url).not.toContain('AIza-test-gemini-7777');
    expect(captured[3]!.headers.get('x-goog-api-key')).toBe('AIza-test-gemini-7777');
    expect((captured[3]!.body['generationConfig'] as Record<string, unknown>)['responseMimeType']).toBe(
      'application/json',
    );
  });

  it('invokes official Codex, Claude Code, and Antigravity CLIs via injectable runner', async () => {
    const calls: Array<{ bin: string; args: string[]; stdin?: string }> = [];
    const runner: CliExecRunner = async (bin, args, options) => {
      calls.push({ bin, args, stdin: options.stdin });
      if (bin === 'codex' && args[0] === 'login') {
        return { stdout: 'Logged in using ChatGPT\n', stderr: '' };
      }
      if (bin === 'codex' && args[0] === 'exec') {
        const outIdx = args.indexOf('-o');
        if (outIdx >= 0 && args[outIdx + 1]) {
          writeFileSync(args[outIdx + 1]!, '{"codex":true}', 'utf-8');
        }
        return { stdout: '', stderr: '' };
      }
      if (bin === 'claude' && args[0] === 'auth') {
        return {
          stdout: JSON.stringify({ loggedIn: true, email: 'user@example.com', planTier: 'max_5x' }),
          stderr: '',
        };
      }
      if (bin === 'claude' && args[0] === '-p') {
        return { stdout: JSON.stringify({ result: '{"claude":true}' }), stderr: '' };
      }
      if (bin === 'agy' && args[0] === 'login') {
        return { stdout: 'Signed in as dev@example.com (Google OAuth).\n', stderr: '' };
      }
      if (bin === 'agy' && args[0] === 'models') {
        return {
          stdout: 'Fetching available models...\ngemini-4-neon-xhigh\tGemini Neon (XHigh)\ngemini-4-hydrogen-medium\tGemini Hydrogen (Medium)\ngemini-5-neon-high\n',
          stderr: '',
        };
      }
      return { stdout: JSON.stringify({ response: '{"agy":true}' }), stderr: '' };
    };

    const codex = new CodexCliProvider(runner);
    expect(await codex.getStatus()).toMatchObject({
      connected: true,
      accountLabel: 'Logged in using ChatGPT',
      loginCommand: 'codex login',
    });
    const codexRes = await codex.chat({
      messages: [{ role: 'user', content: 'analyze BTC' }],
      temperature: 0.2,
      model: 'gpt-5.4',
    });
    expect(codexRes.content).toBe('{"codex":true}');
    expect(calls.some((c) => c.bin === 'codex' && c.args.includes('read-only'))).toBe(true);

    const claude = new ClaudeCodeCliProvider(runner);
    expect(await claude.getStatus()).toMatchObject({
      connected: true,
      accountLabel: 'user@example.com (max_5x)',
      loginCommand: 'claude auth login',
    });
    const claudeRes = await claude.chat({
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'ping' },
      ],
      temperature: 0.1,
      model: 'sonnet',
    });
    expect(claudeRes.content).toBe('{"claude":true}');
    expect(calls.some((c) => c.bin === 'claude' && c.args.includes('--no-session-persistence'))).toBe(true);

    const agy = new AntigravityCliProvider(runner);
    expect(await agy.getStatus()).toMatchObject({
      connected: true,
      accountLabel: 'Signed in as dev@example.com (Google OAuth).',
      loginCommand: 'agy login',
    });
    const agyModels = await agy.listModels();
    // Also one that comes without a label.
    expect(agyModels.map((m) => m.label)).toEqual(['Gemini Neon (XHigh)', 'Gemini Hydrogen (Medium)', 'gemini-5-neon-high']);
    const agyRes = await agy.chat({
      messages: [{ role: 'user', content: 'check' }],
      temperature: 0.2,
      model: 'gemini-4-neon-xhigh',
    });
    expect(agyRes.content).toBe('{"agy":true}');
    expect(calls.some((c) => c.bin === 'agy' && c.args.includes('--disable-slash-commands'))).toBe(true);
    const agyChat = calls.find((c) => c.bin === 'agy' && c.args.includes('-p'));
    expect(agyChat).toBeDefined();
    expect(agyChat!.args[agyChat!.args.length - 2]).toBe('-p');
  });

  it('routes 9 agents via inheritance and pinned overrides without persisting secrets', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mats-prov-'));
    tempDirs.push(dir);
    const cfgPath = join(dir, 'provider-config.json');
    const store = new ProviderConfigStore(cfgPath);

    const makeFake = (id: string): LLMProvider => ({
      name: id,
      chat: async (req: LLMRequest): Promise<LLMResponse> => ({
        content: `${id}:${req.model}`,
        model: req.model ?? 'default',
        latencyMs: 12,
      }),
      isAvailable: async () => true,
    });

    const router = new LLMRouter({
      store,
      providers: {
        ollama: makeFake('ollama'),
        codex: makeFake('codex'),
        'claude-code': makeFake('claude-code'),
        antigravity: makeFake('antigravity'),
      },
    });

    router.setDefaultProvider('codex', 'gpt-5.4');
    const r1 = await router.chat({ messages: [{ role: 'user', content: 'a' }], temperature: 0, agentRole: 'meta_agent' });
    expect(r1.content).toBe('codex:gpt-5.4');

    store.setAgentOverride('skeptics', 'claude-code', 'opus');
    const r2 = await router.chat({ messages: [{ role: 'user', content: 'b' }], temperature: 0, agentRole: 'skeptics' });
    expect(r2.content).toBe('claude-code:opus');

    // Switching default provider updates inheriting agents while keeping pinned overrides
    router.setDefaultProvider('antigravity', 'gemini-4-neon-high');
    const r3 = await router.chat({ messages: [{ role: 'user', content: 'c' }], temperature: 0, agentRole: 'meta_agent' });
    const r4 = await router.chat({ messages: [{ role: 'user', content: 'd' }], temperature: 0, agentRole: 'skeptics' });
    expect(r3.content).toBe('antigravity:gemini-4-neon-high');
    expect(r4.content).toBe('claude-code:opus');

    const tel = router.getTelemetry();
    expect(tel.byProvider['antigravity']?.calls).toBe(1);
    expect(tel.byRole['skeptics']?.calls).toBe(2);

    // Persisted config contains zero API keys
    const rawFile = readFileSync(cfgPath, 'utf-8');
    expect(rawFile).not.toMatch(/apiKey|OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY/);

    // Eight agents ask an AI; Market watch works without one.
    release('all');
    getLLMRouter().setDefaultProvider('codex', 'gpt-5.4-mini');
    expect(allAssignments()).toHaveLength(8);
    expect(allAssignments().every((a) => a.inherited && a.provider === 'codex' && a.model === 'gpt-5.4-mini')).toBe(true);
    expect(assign('skeptics', 'antigravity', 'gemini-4-neon-xhigh')).toBe(true);
    expect(assignmentOf('skeptics')).toEqual({ provider: 'antigravity', model: 'gemini-4-neon-xhigh', inherited: false });
    expect([modelFor('skeptics'), modelFor('meta_agent')]).toEqual(['antigravity::gemini-4-neon-xhigh', 'gpt-5.4-mini']);
    for (const [role, provider, model] of [['market_agent', 'codex', 'x'], ['nobody', 'codex', 'x'], ['skeptics', 'nobody', 'x'], ['skeptics', 'codex', ' ']]) expect(assign(role!, provider, model)).toBe(false);
    release('skeptics');
    expect(assignmentOf('skeptics').inherited).toBe(true);

    // Key masking & safe .env persistence helper
    expect(maskSecret('sk-1234567890abcd')).toBe('sk-••••abcd');
    const envPath = join(dir, '.env');
    saveProviderApiKey('OPENAI_API_KEY', 'sk-safe-123456', true, envPath);
    expect(readFileSync(envPath, 'utf-8')).toContain('OPENAI_API_KEY=sk-safe-123456');
    expect(() => saveProviderApiKey('OPENAI_API_KEY', 'sk-bad\nINJECT=1', true, envPath)).toThrow();
    expect(() => saveProviderApiKey('OPENAI_API_KEY', '!rm -rf /', true, envPath)).toThrow();
  });

  it('is chosen on the page, with the token when one is set', async () => {
    process.env['MATS_API_TOKEN'] = 'multi-prov-secret';
    const { mats } = await playedMats();
    activeApi = new Server({ ...routesOf(mats, () => undefined), view: () => mats.view() }, 0, '127.0.0.1');
    const base = `http://127.0.0.1:${await activeApi.start()}/api`;
    const headers = { Authorization: 'Bearer multi-prov-secret', 'Content-Type': 'application/json' };
    const get = async (address: string) => (await fetch(base + address, { headers })).json() as Promise<Record<string, unknown>>;
    const post = async (address: string, body: unknown) => (await fetch(base + address, { method: 'POST', headers, body: JSON.stringify(body) })).status;

    expect((await fetch(`${base}/providers`)).status).toBe(401);
    const { providers } = (await get('/providers')) as { providers: Array<{ id: string }> };
    expect(providers.map((p) => p.id)).toEqual(expect.arrayContaining(['ollama', 'openai', 'codex', 'claude-code', 'anthropic', 'antigravity', 'gemini']));
    expect(await post('/providers/default', { provider: 'antigravity', defaultModel: 'gemini-4-neon-high' })).toBe(200);
    expect(await post('/providers/configure', { provider: 'openai', apiKey: '!security find-generic-password' })).toBe(400);
    expect(await post('/providers/nothing', { provider: 'openai' })).toBe(404);

    expect(await post('/models/assign', { role: 'meta_agent', provider: 'claude-code', model: 'opus' })).toBe(200);
    expect(await post('/models/assign', { role: 'market_agent', provider: 'claude-code', model: 'opus' })).toBe(400);
    const { assignments } = (await get('/models')) as { assignments: Array<Record<string, unknown>> };
    expect(assignments.find((a) => a['role'] === 'meta_agent')).toEqual({ role: 'meta_agent', provider: 'claude-code', model: 'opus', inherited: false });
    expect(mats.view().team.find((a) => a.role === 'meta_agent')).toMatchObject({ provider: 'claude-code', model: 'opus', inherited: false });
    expect(await post('/models/reset', { role: 'all' })).toBe(200);
    expect(providerConfigStore.getState().agentOverrides).toEqual({});
  }, 15_000);
});
