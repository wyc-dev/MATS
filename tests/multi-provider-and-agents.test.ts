import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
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
import {
  AGENT_ROLES_METADATA,
  getAllAgentModels,
  resetAgentModel,
  resetAllAgentModels,
  setAgentModel,
} from '../src/agents/agent-models.ts';
import { APIServer } from '../src/api-server.ts';
import type { LLMProvider, LLMRequest, LLMResponse } from '../src/llm/provider.ts';

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('No port')));
        return;
      }
      const p = addr.port;
      srv.close((err) => (err ? reject(err) : resolve(p)));
    });
  });
}

async function waitListening(api: APIServer): Promise<void> {
  const server = (api as unknown as { server: net.Server | null }).server;
  if (!server) throw new Error('APIServer missing http.Server');
  if (server.listening) return;
  await new Promise<void>((resolve, reject) => {
    server.once('listening', () => resolve());
    server.once('error', reject);
  });
}

describe('multi-provider AI auth, 9-agent matrix, and architecture API', () => {
  const tempDirs: string[] = [];
  const origEnv = {
    OPENAI_API_KEY: process.env['OPENAI_API_KEY'],
    ANTHROPIC_API_KEY: process.env['ANTHROPIC_API_KEY'],
    GEMINI_API_KEY: process.env['GEMINI_API_KEY'],
    MATS_API_TOKEN: process.env['MATS_API_TOKEN'],
  };
  let activeApi: APIServer | null = null;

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
    resetAllAgentModels();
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
          stdout: 'Fetching available models...\ngemini-4-neon-xhigh\tGemini Neon (XHigh)\ngemini-4-hydrogen-medium\tGemini Hydrogen (Medium)\n',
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
    expect(agyModels).toHaveLength(2);
    expect(agyModels[0]!.id).toBe('gemini-4-neon-xhigh');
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

    // Verify all 9 agent roles inherit default and reset properly
    expect(AGENT_ROLES_METADATA).toHaveLength(9);
    resetAllAgentModels();
    getLLMRouter().setDefaultProvider('codex', 'gpt-5.4-mini');
    const all = getAllAgentModels();
    expect(all).toHaveLength(9);
    expect(all.every((a) => a.inherited && a.provider === 'codex' && a.model === 'gpt-5.4-mini')).toBe(true);

    expect(setAgentModel('skeptics', 'gemini-4-neon-xhigh', 'antigravity')).toBe(true);
    const afterPin = getAllAgentModels().find((a) => a.role === 'skeptics')!;
    expect(afterPin.inherited).toBe(false);
    expect(afterPin.provider).toBe('antigravity');
    expect(afterPin.model).toBe('gemini-4-neon-xhigh');

    resetAgentModel('skeptics');
    expect(getAllAgentModels().find((a) => a.role === 'skeptics')!.inherited).toBe(true);

    // Key masking & safe .env persistence helper
    expect(maskSecret('sk-1234567890abcd')).toBe('sk-••••abcd');
    const envPath = join(dir, '.env');
    saveProviderApiKey('OPENAI_API_KEY', 'sk-safe-123456', true, envPath);
    expect(readFileSync(envPath, 'utf-8')).toContain('OPENAI_API_KEY=sk-safe-123456');
    expect(() => saveProviderApiKey('OPENAI_API_KEY', 'sk-bad\nINJECT=1', true, envPath)).toThrow();
    expect(() => saveProviderApiKey('OPENAI_API_KEY', '!rm -rf /', true, envPath)).toThrow();
  });

  it('exposes auth-protected /api/providers, /api/models, and /api/architecture endpoints', async () => {
    process.env['MATS_API_TOKEN'] = 'multi-prov-secret';
    const port = await findFreePort();
    activeApi = new APIServer(port, '127.0.0.1');
    activeApi.start();
    await waitListening(activeApi);

    const base = `http://127.0.0.1:${port}`;
    const authHeaders = {
      Authorization: 'Bearer multi-prov-secret',
      'Content-Type': 'application/json',
    };

    // Protected GETs require Bearer token
    expect((await fetch(`${base}/api/providers`)).status).toBe(401);
    expect((await fetch(`${base}/api/architecture`)).status).toBe(401);

    const provRes = await fetch(`${base}/api/providers`, { headers: authHeaders });
    expect(provRes.status).toBe(200);
    const provJson = (await provRes.json()) as { providers: Array<{ id: string }> };
    expect(provJson.providers.map((p) => p.id)).toEqual(
      expect.arrayContaining(['ollama', 'openai', 'codex', 'claude-code', 'anthropic', 'antigravity', 'gemini']),
    );

    const setDef = await fetch(`${base}/api/providers/default`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ provider: 'antigravity', defaultModel: 'gemini-4-neon-high' }),
    });
    expect(setDef.status).toBe(200);

    // Reject newline / command injection on configure
    const badKey = await fetch(`${base}/api/providers/configure`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ provider: 'openai', apiKey: '!security find-generic-password' }),
    });
    expect(badKey.status).toBe(400);

    const assign = await fetch(`${base}/api/models/assign`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ role: 'meta_agent', provider: 'claude-code', model: 'opus' }),
    });
    expect(assign.status).toBe(200);

    const modelsRes = await fetch(`${base}/api/models`, { headers: authHeaders });
    expect(modelsRes.status).toBe(200);
    const modelsJson = (await modelsRes.json()) as { assignments: Array<{ role: string; provider: string; model: string; inherited: boolean }> };
    expect(modelsJson.assignments).toHaveLength(9);
    expect(modelsJson.assignments.find((a) => a.role === 'meta_agent')).toMatchObject({
      provider: 'claude-code',
      model: 'opus',
      inherited: false,
    });

    const resetRes = await fetch(`${base}/api/models/reset`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ role: 'all' }),
    });
    expect(resetRes.status).toBe(200);

    const archRes = await fetch(`${base}/api/architecture`, { headers: authHeaders });
    expect(archRes.status).toBe(200);
    const archJson = (await archRes.json()) as {
      execution: { marginMode: string; frontendOpenOrders: boolean; costModel: { takerFeeBps: number; fundingSettlementHours: number } };
      governance: { judgeLayerIntact: boolean };
    };
    expect(archJson.execution.marginMode).toBe('isolated');
    expect(archJson.execution.frontendOpenOrders).toBe(true);
    expect(archJson.execution.costModel).toEqual({ takerFeeBps: 4.5, fundingSettlementHours: 1 });
    expect(archJson.governance.judgeLayerIntact).toBe(true);

    // Ensure singleton store reset leaves repo clean (no stale override)
    expect(providerConfigStore.getState().agentOverrides).toEqual({});
  }, 15_000);
});
