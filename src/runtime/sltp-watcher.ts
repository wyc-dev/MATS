// ─── Local Real SL/TP Fallback Watcher ───
// Extracted from src/index.ts. Monitors open Hyperliquid real positions when
// exchange trigger orders are absent and routes closes through the caller's
// per-symbol locked closeTrade() callback.

import { decideLocalSltp, hasHlTriggerForSymbol } from '../analysis/real-sltp-watcher.ts';
import type { GateOutcomeTracker } from '../analysis/gate-outcome-tracker.ts';
import { createLogger } from '../observability/logger.ts';
import { normalizeSymbol, type PortfolioTracker } from '../trading/portfolio.ts';
import type { TradeRecord } from '../types/index.ts';
import { isSellSide } from './config-helpers.ts';

const log = createLogger({ phase: 'local-sltp-watch' });

export interface SltpWatcherEngine {
  getOpenOrders(): Promise<unknown>;
  getMidPrices?(symbols: string[]): Promise<Map<string, number>>;
}

export interface SltpWatcherDeps {
  engine: SltpWatcherEngine | null | undefined;
  portfolio: PortfolioTracker;
  unprotectedWarnMap: Map<string, number>;
  totalCycles: number;
  gateOutcomeTracker: GateOutcomeTracker;
  getMarkPriceStrict: (normalizedSym: string) => number | null;
  closeTrade: (symbol: string, exitThesis: string, closeReason?: TradeRecord['closeReason']) => Promise<boolean>;
}

export async function runLocalSltpWatchTask(deps: SltpWatcherDeps): Promise<void> {
  const { engine } = deps;
  if (!engine) return;

  let hlOrders: Array<{ coin?: unknown; reduceOnly?: unknown; triggerPx?: unknown; orderType?: unknown }> = [];
  try {
    const raw = await engine.getOpenOrders();
    if (Array.isArray(raw)) hlOrders = raw as typeof hlOrders;
  } catch (err) {
    log.warn(`[local-sltp-watch] getOpenOrders failed (non-fatal): ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  const openSymbols = deps.portfolio.getOpenSymbols().filter((s) => {
    const p = deps.portfolio.getPosition(s);
    return p && p.agentId === 'hyperliquid-real' && (p.quantity ?? 0) > 0;
  });

  let xyzMids: Map<string, number> | null = null;
  if (openSymbols.some((s) => s.includes(':')) && typeof engine.getMidPrices === 'function') {
    try {
      xyzMids = await engine.getMidPrices(openSymbols);
    } catch (err) {
      log.warn(`[local-sltp-watch] getMidPrices failed (non-fatal): ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  for (const sym of openSymbols) {
    const pos = deps.portfolio.getPosition(sym);
    if (!pos) continue;

    let hlPrice: number | null = null;
    if (sym.includes(':')) {
      const mid = xyzMids?.get(sym.toLowerCase());
      if (mid !== undefined && Number.isFinite(mid) && mid > 0) hlPrice = mid;
    } else {
      hlPrice = deps.getMarkPriceStrict(normalizeSymbol(sym));
    }
    if (hlPrice === null || !Number.isFinite(hlPrice) || hlPrice <= 0) continue;

    const hasTrigger = hasHlTriggerForSymbol(hlOrders, sym);
    const decision = decideLocalSltp({
      pos: {
        symbol: sym,
        side: isSellSide(pos.side) ? 'sell' : 'buy',
        stopLossPrice: pos.stopLossPrice,
        takeProfitPrice: pos.takeProfitPrice,
      },
      hlPrice,
      hlHasTrigger: hasTrigger,
      positionExists: pos.quantity > 0,
    });

    const localHasSltp = (pos.stopLossPrice ?? null) !== null || (pos.takeProfitPrice ?? null) !== null;
    if (localHasSltp && !hasTrigger) {
      if (deps.unprotectedWarnMap.size > 200) {
        const oldest = deps.unprotectedWarnMap.keys().next().value as string | undefined;
        if (oldest !== undefined) deps.unprotectedWarnMap.delete(oldest);
      }
      const unprotKey = `unprot:${normalizeSymbol(sym)}`;
      const lastWarn = deps.unprotectedWarnMap.get(unprotKey) ?? 0;
      if (deps.totalCycles - lastWarn >= 3) {
        deps.unprotectedWarnMap.set(unprotKey, deps.totalCycles);
        log.warn(
          `🚨 [sltp-unprotected] ${sym} ${String(pos.side ?? '?').toUpperCase()}: local SL/TP (SL=${pos.stopLossPrice?.toFixed(2) ?? '-'} TP=${pos.takeProfitPrice?.toFixed(2) ?? '-'}) but no HL trigger order — fallback watcher active (price=$${hlPrice.toFixed(2)})`,
        );
      }
    }

    if (decision.action === 'skip') continue;

    log.warn(`🛡️ [local-sltp-watch] ${sym} ${String(pos.side ?? '?').toUpperCase()} @ $${hlPrice.toFixed(2)} — ${decision.reason === 'sl_tp' ? 'SL' : 'TP'} breached (HL trigger absent, local fallback)`);
    const exitThesis = `[LOCAL SLTP WATCH] ${sym} ${pos.side.toUpperCase()} ${decision.reason === 'sl_tp' ? 'SL' : 'TP'} triggered @ $${hlPrice.toFixed(2)} (HL mark price, local fallback — HL trigger absent)`;
    try {
      const ok = await deps.closeTrade(sym, exitThesis, decision.reason);
      if (ok) {
        deps.gateOutcomeTracker.record({
          symbol: sym,
          gate: 'local-sltp-watch',
          direction: pos.side === 'sell' ? 'sell' : 'buy',
          side: pos.side === 'sell' ? 'sell' : 'buy',
          entryPrice: hlPrice,
          cycle: deps.totalCycles,
        });
      }
    } catch (err) {
      log.warn(`[local-sltp-watch] closeTrade failed (non-fatal): ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
