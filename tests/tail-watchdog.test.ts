import { describe, expect, it } from 'vitest';
import { TailWatchdog } from '../src/risk/tail-watchdog.ts';

describe('a market after a large loss', () => {
  const NOW = Date.now();
  const loss = { symbol: 'btc', pnlPct: -0.16, closedAt: NOW - 60_000 };

  it('counts a loss once, however often MATS is started', () => {
    const first = new TailWatchdog();
    first.consumePnl('btc', loss.pnlPct); // at the moment it was closed
    expect(first.getStatus('btc')).toMatchObject({ state: 'caution', historyN: 1, tradeable: true });
    for (let start = 0; start < 3; start++) {
      const again = new TailWatchdog();
      again.load(first.save());
      expect(again.seedFromTrades([loss])).toBe(0);
      expect(again.getStatus('btc')).toMatchObject({ state: 'caution', historyN: 1, tradeable: true });
    }
  });

  it('learns from trades that were closed before it existed', () => {
    const watch = new TailWatchdog();
    expect(watch.seedFromTrades([loss, { ...loss, closedAt: NOW - 30_000 }])).toBe(2);
    expect(watch.getStatus('btc')).toMatchObject({ state: 'observe-only', tradeable: false });
  });
});
