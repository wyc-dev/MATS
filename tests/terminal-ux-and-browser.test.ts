import { describe, it, expect, vi } from 'vitest';
import {
  getBrowserOpenCommand,
  openBrowserUrl,
  shouldAutoOpenBrowser,
} from '../src/utils/open-browser.ts';
import {
  cleanUtterance,
  formatAdversarialBriefing,
  formatCycleHeader,
  formatDebateRoundBriefing,
  formatFinalVerdictBriefing,
  formatPhase1Briefing,
  formatSkepticsBriefing,
} from '../src/observability/agent-transcript.ts';
import type { AgentThought } from '../src/types/index.ts';

describe('Browser auto-open helper', () => {
  it('respects test/CI/headless opt-outs and enables on explicit flag or interactive TTY', () => {
    expect(shouldAutoOpenBrowser({ NODE_ENV: 'test' }, true)).toBe(false);
    expect(shouldAutoOpenBrowser({ VITEST: 'true' }, true)).toBe(false);
    expect(shouldAutoOpenBrowser({ CI: '1' }, true)).toBe(false);
    expect(shouldAutoOpenBrowser({ MATS_NO_OPEN: '1' }, true)).toBe(false);
    expect(shouldAutoOpenBrowser({ MATS_OPEN_BROWSER: 'false' }, true)).toBe(false);
    expect(shouldAutoOpenBrowser({ MATS_AUTO_OPEN_BROWSER: '0' }, true)).toBe(false);
    expect(shouldAutoOpenBrowser({ MATS_AUTO_OPEN_BROWSER: '1' }, false)).toBe(true);
    expect(shouldAutoOpenBrowser({}, true)).toBe(true);
    expect(shouldAutoOpenBrowser({}, false)).toBe(false);
  });

  it('builds shell-free platform commands and rejects unsafe/non-http URLs', () => {
    expect(getBrowserOpenCommand('http://127.0.0.1:3456', 'darwin')).toEqual({
      file: 'open',
      args: ['http://127.0.0.1:3456'],
    });
    expect(getBrowserOpenCommand('http://127.0.0.1:3456', 'linux')).toEqual({
      file: 'xdg-open',
      args: ['http://127.0.0.1:3456'],
    });
    expect(getBrowserOpenCommand('http://127.0.0.1:3456', 'win32')).toEqual({
      file: 'cmd',
      args: ['/c', 'start', '', 'http://127.0.0.1:3456'],
    });
    expect(getBrowserOpenCommand('file:///etc/passwd', 'darwin')).toBeNull();
    expect(getBrowserOpenCommand('javascript:alert(1)', 'darwin')).toBeNull();
    expect(getBrowserOpenCommand('http://127.0.0.1:3456 ; rm -rf /', 'darwin')).toBeNull();

    const unref = vi.fn();
    const runner = vi.fn(() => ({ unref }) as unknown as ReturnType<typeof import('node:child_process').execFile>);
    expect(openBrowserUrl('http://127.0.0.1:3456', 'darwin', runner)).toBe(true);
    expect(runner).toHaveBeenCalledWith('open', ['http://127.0.0.1:3456'], { windowsHide: true }, expect.any(Function));
    expect(unref).toHaveBeenCalledTimes(1);
    expect(openBrowserUrl('javascript:alert(1)', 'darwin', runner)).toBe(false);
  });
});

describe('Structured terminal agent transcript', () => {
  it('cleans stacked prefixes, markdown fences, A2A tags, and newlines', () => {
    expect(
      cleanUtterance('[Skeptics Modified] [Round 2] --- OBS:\n  BTC   flat inside range  ', 120),
    ).toBe('BTC flat inside range');
    expect(cleanUtterance('```json\nASSESS: BTC range bound\n```', 120)).toBe('BTC range bound');
    expect(
      cleanUtterance('{"marketTicker":{"symbol":"BTC","rationale":"Range-bound chop, waiting for breakout."}}', 120),
    ).toBe('Range-bound chop, waiting for breakout.');
    expect(cleanUtterance('word '.repeat(50), 40).endsWith('…')).toBe(true);
  });

  it('formats readable desk briefings without raw JSON dumps', () => {
    expect(formatCycleHeader('BTC', 6, 1)).toContain('HACP DESK BRIEFING · BTC · 6 analysts · 1 open');

    const thoughts: AgentThought[] = [
      {
        agentId: '1',
        agentRole: 'fractal_momentum_sentinel',
        thought: 'BTC inside 8h range; ADX weak.',
        confidence: 0.62,
        timestamp: 0,
        metadata: {
          latency: 500,
          decision: { action: 'hold', symbol: 'BTC', positionSizePct: 0, rationale: '', urgency: 'patient' },
        },
      },
    ];
    const p1 = formatPhase1Briefing(thoughts);
    expect(p1).toContain('1. Analyst Views');
    expect(p1).toContain('Momentum');
    expect(p1).toContain('HOLD');
    expect(p1).toContain('62%');
    expect(p1).toContain('[0.5s]');

    expect(
      formatSkepticsBriefing([{ agentRole: 'news_reporter', approved: true, skepticismRationale: 'ok' }]),
    ).toContain('All 1 analysts consistent');
    expect(
      formatSkepticsBriefing([{ agentRole: 'news_reporter', approved: false, skepticismRationale: 'stale catalyst' }]),
    ).toContain('News: stale catalyst');

    const adv = formatAdversarialBriefing('Higher lows forming', 'Macro headwind persists', {
      side: 'buy',
      rating: 'Overweight',
    });
    expect(adv).toContain('Bull Case: Higher lows forming');
    expect(adv).toContain('Bear Case: Macro headwind persists');
    expect(adv).toContain('BUY (Overweight)');

    const round = formatDebateRoundBriefing(2, 3, 'attack', [
      {
        agentRole: 'onchain_whisperer',
        targetAgentRole: 'fractal_momentum_sentinel',
        content: 'DIS: BTC funding flipped negative',
        confidence: 0.71,
      },
    ]);
    expect(round).toContain('Debate Round 2/3 · Cross-Examination');
    expect(round).toContain('→ Momentum');
    expect(round).toContain('BTC funding flipped negative');

    const verdict = formatFinalVerdictBriefing({
      symbol: 'BTC',
      action: 'hold',
      confidence: 0.74,
      reasoning: 'Wait for clean breakout above range high.',
      votes: [{ action: 'hold' }, { action: 'hold' }, { action: 'buy' }],
      roundsUsed: 1,
      durationMs: 4200,
      riskVetoed: false,
    });
    expect(verdict).toContain('Meta-Agent: HOLD (74%)');
    expect(verdict).toContain('Votes: 1 BUY · 0 SELL · 2 HOLD');
    expect(verdict).toContain('Risk Audit: PASS');
    expect(verdict).toContain('Time: 4.2s');
  });
});
