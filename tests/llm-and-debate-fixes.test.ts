import { describe, it, expect, afterEach, vi } from 'vitest';
import { runRiskStanceDebate } from '../src/cognition/risk-stance.ts';
import { OllamaProvider } from '../src/llm/ollama-provider.ts';
import { figuresIn, unsuppliedFigures, executionClaim } from '../src/cognition/reply-guard.ts';

describe('LLM, debate, and reply-guard fixes', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('invokes LLM exactly 3 times per round in runRiskStanceDebate (no double call)', async () => {
    const llm = vi.fn().mockResolvedValue('action: hold — balanced view');
    const result = await runRiskStanceDebate(
      llm,
      { symbol: 'BTC', tradePlan: 'long BTC', analystContext: 'neutral momentum' },
      1,
      5_000,
    );
    expect(llm).toHaveBeenCalledTimes(3);
    expect(result.aggressive).toContain('hold');
    expect(result.conservative).toContain('hold');
    expect(result.neutral).toContain('hold');
  });

  it('omits format:json for responseFormat=text and sets it for default/json', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        return new Response(
          JSON.stringify({ model: 'm', message: { role: 'assistant', content: 'ok' }, done: true }),
          { status: 200 },
        );
      }),
    );

    const provider = new OllamaProvider();
    await provider.chat({
      messages: [{ role: 'user', content: 'argue prose' }],
      temperature: 0.2,
      responseFormat: 'text',
    });
    await provider.chat({
      messages: [{ role: 'user', content: 'return json' }],
      temperature: 0.2,
    });

    expect('format' in bodies[0]!).toBe(false);
    expect(bodies[1]!['format']).toBe('json');
  });

  it('releases the exact symbol slot on out-of-order concurrent completions', async () => {
    const resolvers: Array<() => void> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolvers.push(() =>
              resolve(
                new Response(
                  JSON.stringify({ model: 'm', message: { role: 'assistant', content: 'done' }, done: true }),
                  { status: 200 },
                ),
              ),
            );
          }),
      ),
    );

    const provider = new OllamaProvider();
    const activeSlots = (provider as unknown as { activeSlots: Map<symbol, number> }).activeSlots;

    const p1 = provider.chat({ messages: [{ role: 'user', content: '1' }], temperature: 0 });
    const p2 = provider.chat({ messages: [{ role: 'user', content: '2' }], temperature: 0 });
    await new Promise((r) => setTimeout(r, 20));
    expect(activeSlots.size).toBe(2);

    // Finish second request before first
    resolvers[1]!();
    await p2;
    expect(activeSlots.size).toBe(1);

    resolvers[0]!();
    await p1;
    expect(activeSlots.size).toBe(0);
  });

  it('assembles NDJSON stream chunks and aborts stalled streams on idle timeout', async () => {
    const encoder = new TextEncoder();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode('{"model":"m","message":{"content":"hel"},"done":false}\n'));
            controller.enqueue(encoder.encode('{"model":"m","message":{"content":"lo"},"done":true,"eval_count":2}\n'));
            controller.close();
          },
        });
        return new Response(stream, { status: 200 });
      }),
    );

    const provider = new OllamaProvider();
    const okRes = await provider.chat({
      messages: [{ role: 'user', content: 'hi' }],
      temperature: 0,
      stream: true,
      responseFormat: 'text',
      streamIdleTimeoutMs: 500,
    });
    expect(okRes.content).toBe('hello');

    // Stalled stream never emits chunks and rejects when idle timer aborts the signal
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        const signal = init?.signal;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            signal?.addEventListener('abort', () => {
              controller.error(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
            });
          },
        });
        return new Response(stream, { status: 200 });
      }),
    );

    await expect(
      provider.chat({
        messages: [{ role: 'user', content: 'stall' }],
        temperature: 0,
        stream: true,
        streamIdleTimeoutMs: 50,
        timeoutMs: 5_000,
      }),
    ).rejects.toThrow();
  }, 15_000);

  it('extracts figures, flags unsupplied hallucinations, and catches execution claims', () => {
    expect(figuresIn('1. Entry 65,000 and target 百分之二十五 / １２．５')).toEqual(['65,000', '12.5', '25']);
    expect(unsuppliedFigures('Entry 65000, stop 62000', 'Price is 65,000')).toEqual(['62000']);
    expect(unsuppliedFigures('Entry 65000', 'Price is 65,000')).toEqual([]);

    expect(executionClaim('Your order has already been placed.')).not.toBeNull();
    expect(executionClaim('我已經為你下單 BTC。')).not.toBeNull();
    expect(executionClaim('No order has been placed yet.')).toBeNull();
    expect(executionClaim('如果突破，才會開倉。')).toBeNull();
  });
});
