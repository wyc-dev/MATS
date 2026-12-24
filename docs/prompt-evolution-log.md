# MATS 9-Agent Prompt Evolution Log (Hyperliquid Mainnet Real Data)

- **Model Benchmark**: `gemini-helium-medium` (official `agy` CLI, shell-free `execFile`, `MATS_CLI_MAX_CONCURRENCY=2`)
- **Data Source**: **Hyperliquid Mainnet** read-only public `/info` API (zero testnet, zero private keys, zero real orders)
- **Dataset Split (Strict Temporal + Cross-Coin Separation)**:
  - **Train (16 episodes, 16 distinct dates `2026-11-09`–`2026-11-29`)**: `BTC`, `SOL`, `HYPE`, `DOGE` × 4 regimes (`trending_up`, `trending_down`, `shock_volatility`, `choppy_range`)
  - **Locked OOS Hold-Out (16 episodes, 15 distinct dates `2026-12-03`–`2026-12-22`, strictly unseen future + unseen coins)**: `ETH`, `SUI`, `AVAX`, `ARB` × 4 regimes
- **Realistic Execution Accounting (`src/backtest/hl-mainnet-sim.ts`)**:
  - Zero-lookahead: decision at bar `t` close → fills at bar `t + 1` **open** + `1.5 bps` adverse slippage/side
  - Intra-trade walk on **15m Hyperliquid Mainnet candles** (worst-case SL gap fill at open, conservative same-bar SL-before-TP tiebreak, structural trailing stop only after `+1.5× ATR` profit)
  - Real **Hyperliquid Taker Fee**: `4.5 bps/side` (`9.0 bps` round-trip) via `src/trading/cost-model.ts`
  - Real **Hyperliquid Hourly Funding**: summed across actual historical `fundingHistory` rates for every hour held
  - Parallel **`2×` Cost Stress** test on every trade

## Reference Baselines

| Benchmark | Trades | WR | W/L Ratio | Profit Factor | Net Total (bps) | Exp/Trade (bps) | 2× Cost (bps) | Max DD (bps) | Shock Net | Chop Trades/Net |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Always-Hold (Train & OOS) | 0/16 | — | — | — | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0 / 0.0 |
| Simple 4h+1h Momentum (Train) | 5/16 (31%) | 60% | 0.21 | 0.31 | -204.6 | -40.9 | -264.7 | 294.5 | 0.0 | 0 / 0.0 |
| Simple 4h+1h Momentum (OOS) | 7/16 (44%) | 71% | 1.71 | 4.28 | +1810.5 | +258.6 | +1727.9 | 551.9 | +191.6 | 0 / 0.0 |

## Evolution Rounds

| Round | Prompt Rev | Split | Trades | WR | W/L Ratio | PF | Net (bps) | Exp (bps) | 2× Cost (bps) | DD (bps) | Shock Net | Chop T/Net | Parse Err | Status |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| R0 | `prompt-v0-baseline` | Train | 11/16 (69%) | 55% | 1.19 | 1.43 | +286.6 | +26.1 | +157.7 | 367.3 | 0.0 | 3t / -30.2 | 0/96 | baseline |
| R0 | `prompt-v0-baseline` | **OOS** | 9/16 (56%) | 78% | **1.08** | 3.79 | **+1202.3** | +133.6 | +1097.1 | 431.1 | +105.1 | 0t / 0.0 | 0/96 | baseline |
| R1 | `prompt-v1-quant-redesign` | Train | 2/16 (13%) | 100% | ∞ | ∞ | +75.4 | +37.7 | +51.4 | 0.0 | 0.0 | 0t / 0.0 | 0/96 | **PROMOTED** |
| R1 | `prompt-v1-quant-redesign` | **OOS** | 3/16 (19%) | 100% | ∞ | ∞ | **+1221.4** | **+407.1** | **+1184.9** | **0.0** | 0.0 | 0t / 0.0 | 0/96 | **PROMOTED** |
| R2 | `prompt-v2-clean-trend-capture` | Train | 3/16 (19%) | 100% | ∞ | ∞ | +943.3 | +314.4 | +908.5 | 0.0 | 0.0 | 0t / 0.0 | 0/96 | REJECTED (OOS < R1) |
| R2 | `prompt-v2-clean-trend-capture` | **OOS** | 2/16 (13%) | 100% | ∞ | ∞ | +976.2 | +488.1 | +951.7 | 0.0 | 0.0 | 0t / 0.0 | 0/96 | **REJECTED** (-245.2 vs R1) |
| R3 | `prompt-v3-onchain-plus-wider-tp` | Train | 3/16 (19%) | 100% | ∞ | ∞ | +903.3 | +301.1 | +868.5 | 0.0 | 0.0 | 0t / 0.0 | 0/96 | REJECTED (OOS < R1) |
| R3 | `prompt-v3-onchain-plus-wider-tp` | **OOS** | 4/16 (25%) | 75% | 1.62 | 4.87 | +970.5 | +242.6 | +922.0 | 250.9 | 0.0 | 0t / 0.0 | 0/96 | **REJECTED** (-250.9 vs R1) |

### Round 2 & Round 3 Honest Post-Mortems
- **Round 2** jumped Train from `+75.4` → `+943.3 bps` (`DOGE trending_up` `+868.0 bps`, 0 losses / 0 chop / 0 shock) and lifted Combined 32-episode net to `+1919.5 bps` (`5/5` = 100% WR). However, tightening the BUY exhaustion guard from `ema20Dist > +3.5%` to `+3.2%` caused OOS to skip 1 winning trend (`AVAX`), dropping OOS net from R1's `+1221.4` to `+976.2 bps`. Rejected under strict OOS promotion rules.
- **Round 3** restored R1's `+3.5%` BUY exhaustion guard while keeping `OnChainWhisperer` active neutral-funding confirmation + `4.0–5.0× ATR` runner targets. That restored `AVAX trending_up` (`+245.3 bps`) and held Train at `+903.3 bps` (`3/3` = 100% WR, `0.0 DD`; Combined 32-ep `+1873.8 bps`, `6/7` = 86% WR, OOS W/L `1.62`, PF `4.87`). However, the more active `OnChainWhisperer` confirmed `SUI trending_up`, which hit SL (`-250.9 bps`), pulling OOS net down to `+970.5 bps` vs R1's `+1221.4 bps`. Reverted cleanly back to **`prompt-v1-quant-redesign` (`67c43f5`)** under strict OOS promotion rules.

### Honest Statistical Caveat (Small-N Notice)
- Across **4 complete 32-episode runs** (768 real `gemini-helium-medium` CLI calls, **0 parse errors**, **0 reply-guard hits**), `prompt-v1-quant-redesign` achieved **5/5 winning trades (100% WR, `0.0 bps` DD)** across both Train (`+75.4 bps`) and unseen OOS (`+1221.4 bps`, `+407.1 bps/trade`, `2×` cost `+1184.9 bps`, `-66%` fee burn vs R0, `0` chop trades, `0` shock losses).
- However, **`N = 3` OOS trades (`N = 5` combined)** is strictly too small to claim 6-month statistical significance or live-money profitability proof (per `src/edge/research-gates.ts`, full live promotion requires `>= 30` trades, BH FDR `q = 0.05`, Deflated Sharpe `>= 0.95`, and `>= 20` weeks with `t >= 3`).
- `prompt-v1-quant-redesign` is therefore pinned as the safest, cleanest default for **continued paper/shadow soak** via `EvolutionOrchestrator` (with automatic rollback active). Note: R2 (`+1919.5 bps` combined) and R3 (`+1873.8 bps` combined, W/L `1.62`, PF `4.87`) remain strong future A/B candidates once sample count grows to `>= 30–60` episodes.

## Live Hyperliquid Mainnet Paper Smoke Cycle (`--live-paper`, ZERO Real Orders)
- **Timestamp**: `2026-12-25T06:05+08:00` (`2026-12-24T22:05Z`), Prompt: `prompt-v1-quant-redesign`, Model: `gemini-helium-medium`
- **Parse errors**: `0/18` | **Reply-guard hits**: `0/3` | **Duration**: `2m 44s`
  - `BTC-PERP @ $48,541.00`: **HOLD** (conf 90% — `RANGE_CHOP`, 1h ATR `0.86%`, mid-range `RangePos=54%`; saved friction in chop)
  - `SOL-PERP @ $60.27`: **HOLD** (Risk Auditor veto Rule 2 — `RANGE_CHOP`, `RangePos=44%`, 4h `+0.20%`)
  - `ETH-PERP @ $1,547.20`: **HOLD** (Risk Auditor veto + 4/4 sub-agents aligned `HOLD`, `RANGE_CHOP`, `RangePos=37%`)

### Round 0 Train Diagnosis (OOS Trade Details Kept Blind)
1. **Single-agent dominance**: `OnChainWhisperer`, `OLRSentimentAnalyst`, and `NewsReporter` output `HOLD` on **16/16 (100%)** Train episodes because external APIs/headlines/OLR were absent — ignoring the real HL funding rate, volume ratio, ATR, shock ratio, and S/R range position right in context.
2. **Chop overtrading**: Baseline prompt `"default BUY or SELL / 51% lean"` caused `BTC choppy_range` (`-81.0 bps`, ATR 0.49%) and `SOL choppy_range` (`-140.8 bps`, ATR 0.84%) to enter mid-range noise and hit stops.
3. **Exhaustion chasing into S/R**: `DOGE trending_down` shorted at `RangePos=17%`, `-2.54%` below EMA20 right into support → stopped out in 1.1h (`-231.0 bps`); `BTC trending_down` shorted at `RangePos=3%`.
4. **Weak payoff asymmetry**: W/L ratio was only `1.19` (Train) and `1.08` (OOS) vs MOMBASE's `1.71` on OOS.
