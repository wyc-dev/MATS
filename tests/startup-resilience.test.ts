import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  DEFAULT_OLLAMA_MODEL,
  OllamaProvider,
  parseSuggestedReplacementModel,
  resolveActiveOllamaModel,
} from '../src/llm/ollama-provider.ts';
import { ProviderConfigStore } from '../src/llm/provider-store.ts';
import { VolatilityThresholdJudge } from '../src/analysis/volatility-threshold-judge.ts';
import { AssetFilterRegistry } from '../src/analysis/adaptive-filter.ts';
import type { LLMProvider } from '../src/llm/provider.ts';

describe('Startup resilience & retired Ollama model fixes', () => {
  const tmpDirs: string[] = [];

  function makeTmpDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'mats-startup-'));
    tmpDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    while (tmpDirs.length > 0) {
      rmSync(tmpDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('migrates retired Ollama cloud tags and leaves active models unchanged', () => {
    expect(resolveActiveOllamaModel('deepseek-v4-flash:0731-cloud')).toEqual({
      model: 'glm-5.3-flash:cloud',
      migratedFrom: 'deepseek-v4-flash:0731-cloud',
    });
    expect(resolveActiveOllamaModel('qwen3.5:397b-cloud')).toEqual({
      model: 'glm-5.3-flash:cloud',
      migratedFrom: 'qwen3.5:397b-cloud',
    });
    expect(resolveActiveOllamaModel('kimi-k2.5:cloud')).toEqual({
      model: 'kimi-k2.6:cloud',
      migratedFrom: 'kimi-k2.5:cloud',
    });
    expect(resolveActiveOllamaModel('glm-5:cloud')).toEqual({
      model: 'glm-5.3-flash:cloud',
      migratedFrom: 'glm-5:cloud',
    });
    expect(resolveActiveOllamaModel('kimi-k2.6:cloud')).toEqual({
      model: 'kimi-k2.6:cloud',
    });
    expect(resolveActiveOllamaModel('')).toEqual({
      model: DEFAULT_OLLAMA_MODEL,
    });
    expect(
      parseSuggestedReplacementModel('{"error":"old was retired. Try glm-5.3-flash:cloud. (ref: abc)"}'),
    ).toBe('glm-5.3-flash:cloud');
  });

  it('does not retry HTTP 410 dead model, switches once to suggested replacement, and caches the remap', async () => {
    const requestedModels: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
        const model = String(body.model ?? '');
        requestedModels.push(model);
        if (model === 'legacy-dead:cloud') {
          return new Response(
            JSON.stringify({ error: 'legacy-dead was retired. Try glm-5.3-flash:cloud. (ref: 1)' }),
            { status: 410 },
          );
        }
        return new Response(
          JSON.stringify({
            model,
            message: { role: 'assistant', content: '{"ok":true}' },
            done: true,
          }),
          { status: 200 },
        );
      }),
    );

    const provider = new OllamaProvider({ baseUrl: 'http://localhost:11434' });
    const first = await provider.chat({
      model: 'legacy-dead:cloud',
      messages: [{ role: 'user', content: 'ping' }],
      temperature: 0,
    });
    expect(first.content).toBe('{"ok":true}');
    expect(requestedModels).toEqual(['legacy-dead:cloud', 'glm-5.3-flash:cloud']);

    // Second call uses cached remap straight away — zero HTTP 410 round-trips.
    const second = await provider.chat({
      model: 'legacy-dead:cloud',
      messages: [{ role: 'user', content: 'ping2' }],
      temperature: 0,
    });
    expect(second.content).toBe('{"ok":true}');
    expect(requestedModels).toEqual([
      'legacy-dead:cloud',
      'glm-5.3-flash:cloud',
      'glm-5.3-flash:cloud',
    ]);
  });

  it('fails fast on HTTP 400 and 401 with zero retries', async () => {
    for (const status of [400, 401]) {
      const fetchMock = vi.fn(async () => new Response(`err-${status}`, { status }));
      vi.stubGlobal('fetch', fetchMock);
      const provider = new OllamaProvider({ baseUrl: 'http://localhost:11434' });
      await expect(
        provider.chat({
          model: 'glm-5.3-flash:cloud',
          messages: [{ role: 'user', content: 'ping' }],
          temperature: 0,
        }),
      ).rejects.toThrow(`Ollama API error ${status}`);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it('auto-migrates retired Ollama models loaded from persisted provider-config.json', () => {
    const dir = makeTmpDir();
    const cfgPath = join(dir, 'provider-config.json');
    writeFileSync(
      cfgPath,
      JSON.stringify({
        defaultProvider: 'ollama',
        providerDefaultModels: {
          ollama: 'deepseek-v4-flash:0731-cloud',
          openai: 'gpt-5.4-mini',
        },
        agentOverrides: {
          meta_agent: { provider: 'ollama', model: 'qwen3.5:397b-cloud' },
          skeptics: { provider: 'openai', model: 'gpt-5.4-mini' },
        },
      }),
      'utf-8',
    );
    const store = new ProviderConfigStore(cfgPath);
    const state = store.getState();
    expect(state.providerDefaultModels.ollama).toBe('glm-5.3-flash:cloud');
    expect(state.providerDefaultModels.openai).toBe('gpt-5.4-mini');
    expect(state.agentOverrides['meta_agent']).toEqual({
      provider: 'ollama',
      model: 'glm-5.3-flash:cloud',
    });
    expect(state.agentOverrides['skeptics']).toEqual({
      provider: 'openai',
      model: 'gpt-5.4-mini',
    });
  });

  it('routes VolatilityThresholdJudge through injected LLMProvider and flags fatal batch errors', async () => {
    const dir = makeTmpDir();
    const okLlm: LLMProvider = {
      name: 'fake-ok',
      isAvailable: async () => true,
      chat: vi.fn(async () => ({
        content: JSON.stringify([
          {
            symbol: 'BTC',
            assetType: 'crypto',
            volLow: 0.002,
            volHigh: 0.02,
            trendThreshold: 1.0,
            confidence: 0.85,
            rationale: 'ok',
          },
        ]),
        model: 'fake-model',
        latencyMs: 5,
      })),
    };
    const judge = new VolatilityThresholdJudge(join(dir, 'vtj.json'), 'http://unused', 'glm-5.3-flash:cloud', okLlm);
    const res = await judge.judgeBatch([
      {
        symbol: 'BTC',
        assetType: 'crypto',
        histVol: { p25: 0.003, median: 0.006, p75: 0.012, max: 0.03 },
        currentState: { regime: 'ranging', trend: 'sideways', volatility: 0.005 },
      },
    ]);
    expect(okLlm.chat).toHaveBeenCalledTimes(1);
    expect(judge.hadLastBatchFatalError()).toBe(false);
    expect(res[0]?.symbol).toBe('BTC');

    const failLlm: LLMProvider = {
      name: 'fake-fail',
      isAvailable: async () => false,
      chat: vi.fn(async () => {
        throw new Error('HTTP 410');
      }),
    };
    judge.setLLMProvider(failLlm);
    const failRes = await judge.judgeBatch([
      {
        symbol: 'ETH',
        assetType: 'crypto',
        histVol: { p25: 0.004, median: 0.008, p75: 0.015, max: 0.04 },
        currentState: { regime: 'ranging', trend: 'sideways', volatility: 0.007 },
      },
    ]);
    expect(failLlm.chat).toHaveBeenCalledTimes(1);
    expect(judge.hadLastBatchFatalError()).toBe(true);
    expect(failRes).toEqual([null]);
  });

  it('normalizes AssetFilterRegistry keys so BTC/btc and xyz:gold/XYZ:GOLD share one instance', () => {
    const registry = new AssetFilterRegistry();
    const btcUpper = registry.getFilter('BTC');
    const btcLower = registry.getFilter('btc');
    expect(btcUpper).toBe(btcLower);
    expect(registry.hasFilter('btc')).toBe(true);
    expect(registry.hasFilter('BTC')).toBe(true);

    const goldLower = registry.getFilter('xyz:gold');
    const goldUpper = registry.getFilter('XYZ:GOLD');
    expect(goldLower).toBe(goldUpper);
    expect(registry.getAllFilters().size).toBe(2);

    registry.assignProfile('btc', 'low_vol_crypto');
    expect(registry.getProfileType('BTC')).toBe('low_vol_crypto');
    expect(registry.getAllFilters().size).toBe(2);
  });
});
