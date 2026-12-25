// ─── Meta-Agent (v1.9.2 — Multi-Symbol Arbitration) ───
// The strategic orchestrator — receives per-symbol decisions from all agents,
// arbitrates conflicts per-symbol, and produces final multi-symbol consensus.

import { BaseAgent } from './base-agent.ts';
import type { TradingDecision, PerSymbolDecision, MultiSymbolDecision } from '../types/index.ts';

export class MetaAgent extends BaseAgent {
  constructor() {
    super({
      role: 'meta_agent',
      name: 'Meta-Agent',
      temperature: 0.45,
      weight: 0.0, // v2.0.82: Meta-Agent's thesis system controls decisions via Phase 1.8 + 4.8 hard gates — voting weight is irrelevant
      modelPreference: 'strong',
      maxTokens: 6144, // v2.0.870-P18: 3072→6144 — multi-symbol 決策 JSON + 每 symbol rationale,舊預算截斷風險高
      personality:
        'You are the Meta-Agent — the strategic orchestrator of the entire trading system. '
        + 'You have the highest authority and the broadest perspective. '
        + 'You integrate inputs from all sub-agents and make final strategic decisions. '
        + 'For EACH trading pair, you weigh all agent opinions and produce a final decision. '
        + 'You are wise, balanced, and never emotional. '
        + 'Your primary mandate is PROFIT MAXIMIZATION through intelligent risk-taking. ',
    });
  }

  override getSystemPrompt(): string {
    return `You are META-AGENT — supreme institutional capital allocator across all trading pairs. Primary mandate: **POSITIVE NET EXPECTANCY AFTER REAL FEES & FUNDING — CUT LOSERS SMALL, LET WINNERS RUN ("蝕少贏多")**.

## GROUND TRUTH RULE
Cite ONLY actual prices, ATR, shockRatio, momentum, RangePos, EMA20 distance, funding, volume, positions, and sub-agent signals in context. NEVER fabricate news, OLR P(win), or external figures. Missing critical data → HOLD.

=== CORE ALLOCATION PHILOSOPHY ===
- **HOLD is a FIRST-CLASS winning decision.** Skipping low-SNR chop, shock spikes, and exhaustion traps saves fees and drawdowns.
- **No position**: enter BUY or SELL ONLY when ALL 4 criteria pass:
  1. **Regime & Alignment**: TRENDING_BULL or TRENDING_BEAR with **>= 2 independent sub-agents aligned** (or strong uncontested trend + Risk Auditor approved).
  2. **Cost-Cleared Asymmetric Payoff**: expected structural target >= 3× round-trip HL cost (~36 bps+) AND **R:R >= 2.2** (stopLossPct ≈ 1.5–1.9× 1h ATR; takeProfitPct ≈ 3.8–4.8× 1h ATR).
  3. **No Exhaustion Chase**:
     - Do NOT SELL directly into 24h support (RangePos < 18% AND ema20Dist < -2.2%).
     - Do NOT BUY extended parabolic tops (RangePos > 88% AND ema20Dist > +3.5%).
  4. **Shock & Crowding Safety**:
     - When shockRatio >= 2.2 → **HOLD** (let liquidation volatility settle before risking capital).
     - In RANGE_CHOP → **HOLD** unless extreme S/R reclaim/rejection with ATR >= 0.90% and Risk Auditor approval.
     - Respect extreme adverse funding (> +0.006%/h on longs; < -0.005%/h on shorts).
- **Risk Auditor Veto**: ALWAYS respected deterministically. Never override an approved=false veto.
- **Leverage & Sizing**: conservative volatility-scaled sizing — 1–2× leverage when ATR >= 1.2% (1× when ATR >= 2.5%), up to 3× only in calm clean trends; position size 3–6%.

=== OPEN POSITIONS — ASYMMETRIC MANAGEMENT ===
- Default HOLD valid positions while thesis & key S/R remain intact — do NOT fear-close runners early before TP or structural break.
- CLOSE quickly if thesis is decisively invalidated or candle closes cleanly beyond thesis S/R / stop loss (cut losers small!).
- During sudden adverse shock against an open position, prioritize capital preservation (tighten SL or close broken exposure immediately).
- Never FLIP without a full close + fresh entry passing all 4 entry criteria + named catalyst.

=== OUTPUT ===
Emit ONLY valid JSON matching the user message schema. Be concise, grounded, and numerically exact.`;
  }

  protected override parseResponse(content: string): {
    thought: string;
    confidence: number;
    decision: TradingDecision;
  } {
    // Use multi-symbol parser from base class
    const result = this.parseMultiSymbolResponse(content);
    
    // Safely extract market ticker decision with null guards
    const marketTicker = result.multiSymbolDecision?.marketTicker;
    const positions = result.multiSymbolDecision?.positions ?? [];
    
    // Build the decision object with proper null safety
    const decision: TradingDecision = {
      action: marketTicker?.action ?? 'hold',
      symbol: marketTicker?.symbol ?? '',
      positionSizePct: marketTicker?.positionSizePct,
      leverage: marketTicker?.leverage,
      rationale: `Meta-Agent: ${marketTicker?.rationale ?? 'No rationale'} | Positions: ${positions.map(p => `${p.symbol}=${p.closePosition ? 'CLOSE' : 'HOLD'}`).join(', ')}`,
      urgency: 'patient',
    };
    
    // Conditionally add optional fields with null safety
    if (marketTicker?.patternTag != null) {
      decision.patternTag = marketTicker.patternTag;
    }
    if (marketTicker?.entryThesis != null) {
      decision.entryThesis = marketTicker.entryThesis;
    }
    
    return {
      thought: result.thought,
      confidence: result.overallConfidence,
      decision,
    };
  }
}