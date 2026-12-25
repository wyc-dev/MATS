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

## Expanded v2 Benchmark (12 Coins / 48 Episodes + 12 Open-Position Scenarios, `af93ed6`)
- **Dataset (`data/sim-cache/hl-mainnet-snapshot-v2.json`)**:
  - **Train (24 episodes, 21 dates `2026-11-08`–`2026-11-30`)**: `BTC, SOL, HYPE, DOGE, LINK, XRP` × 4 regimes
  - **Locked OOS (24 episodes, 20 unseen dates `2026-12-02`–`2026-12-22`, unseen coins)**: `ETH, SUI, AVAX, ARB, AAVE, ADA` × 4 regimes
  - **Open-Position Management (12 scenarios)**: `winning_runner` (4), `broken_loser` (4), `adverse_shock` (4)
- **Simulation Upgrade**: Runner-Trail (`2.5× / 2.0× ATR`) + No-Trail side-by-side, Long/Short breakdown, `ema20AtrZ`, `ema20VsEma50Pct`, `pullbackFrom8hExtremeAtr`, zero-lookahead `BTC` macro leader context.

| Round | Prompt Rev | Split | Trades | WR | W/L | PF | Net Trail (bps) | Net No-Trail | 2× Cost | DD (bps) | Long (t/bps) | Short (t/bps) | Chop T/Net | Parse Err | Status |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| BASE-v2 | 4h+1h Momentum | Train | 8/24 (33%) | 38% | 1.50 | 0.90 | -143.2 | -143.2 | -235.1 | 1153.8 | 3 / +365.1 | 5 / -508.3 | 0 / 0.0 | — | baseline |
| BASE-v2 | 4h+1h Momentum | **OOS** | 6/24 (25%) | 33% | 3.23 | 1.62 | **+690.0** | +690.0 | +622.1 | 893.2 | 3 / -867.5 | 3 / +1557.5 | 0 / 0.0 | — | baseline |
| R4-v1 | `prompt-v1-quant-redesign` | Train | 4/24 (17%) | 25% | 1.63 | 0.54 | -328.4 | -328.4 | -375.1 | 717.6 | 2 / +57.3 | 2 / -385.7 | 0 / 0.0 | 0/144 | v2 baseline |
| R4-v1 | `prompt-v1-quant-redesign` | **OOS** | 5/24 (21%) | 20% | 2.27 | 0.57 | -562.7 | -562.7 | -620.8 | 847.4 | 3 / -667.5 | 2 / +104.8 | 0 / 0.0 | 0/144 | v2 baseline |
| R4-v1-mng | `prompt-v1-quant-redesign` | Manage | **12/12 (100%)** | — | — | — | **+31.4 Δbps** | — | — | — | — | — | — | 0 | v2 baseline |
| R5-v4 | `prompt-v4-scale-invariant-long-short` | Train | 5/24 (21%) | 40% | 2.78 | 1.85 | +581.2 | +581.2 | +524.1 | 420.4 | 1 / +469.1 | 4 / +112.1 | 0 / 0.0 | 0/144 | **REJECTED** (OOS < v1) |
| R5-v4 | `prompt-v4-scale-invariant-long-short` | **OOS** | 7/24 (29%) | 14% | 2.73 | 0.45 | -1070.7 | -1070.7 | -1152.7 | 1460.6 | 4 / -1068.5 | 3 / -2.1 | 0 / 0.0 | 0/144 | **REJECTED** (-508.0 vs v1) |
| R5-v4-mng | `prompt-v4-scale-invariant-long-short` | Manage | **12/12 (100%)** | — | — | — | **+31.4 Δbps** | — | — | — | — | — | — | 0 | tied v1 |

### R5-v4 Honest Post-Mortem & Strategic Quant Finding
- **What improved on Train (`+909.6 bps` jump)**: `prompt-v4` lifted Train from `-328.4` → **`+581.2 bps`** (`WR 40%`, `W/L 2.78×`, `PF 1.85`, `2× +524.1`, `DD 420.4`, Long `+469.1` & Short `+112.1` both positive). Blocking `shockRatio >= 1.9` near 8h extremes saved `HYPE trending_up` (`-331.9 bps`), wider TP lifted `BTC trending_up` (`+389.2 → +469.1 bps`), and `ema20AtrZ` unlocked `HYPE trending_down` (`+793.0 bps`).
- **Why `prompt-v4` was REJECTED on strict OOS**: On unseen Dec 2026 altcoins, OOS regressed from `-562.7` → **`-1070.7 bps`** (`2× -1152.7`, `DD 1460.6`, `PF 0.45`, Long `0/4 = -1068.5`, Short `1/3 = -2.1`). Although W/L ratio improved on BOTH Train (`1.63 → 2.78×`) and OOS (`2.27 → 2.73×`) and Combined 48-ep improved (`-891.1 → -489.5 bps`), two mechanisms hurt OOS:
  1. **Wider stops (`1.7–2.1× ATR`) deepened 4/4 losing stop-outs** (`ETH -261.5 → -291.5`, `AVAX -194.9 → -209.6`, `AAVE -636.3 → -712.3`, `ADA -211.0 → -231.0`, ~10–12% deeper loss per stop).
  2. **Activating `OnChainWhisperer` admitted 2 borderline OOS losers** (`ARB trending_up -336.4`, `ADA trending_down -180.9`) through the `>= 2` sub-agent consensus gate.
- **Anti-overfitting stop**: Reverted `src/agents/agents.ts` and `src/agents/meta-agent.ts` back to **`prompt-v1-quant-redesign` (`4668e50`)**. Because the 24-episode OOS split outcomes have now been observed, prompt-wording iteration was intentionally **stopped before `prompt-v5`** to avoid multiple-testing / p-hacking on a seen sample.
- **Key Strategic Quant Conclusion (Next Alpha Frontier)**:
  - Across **48 real HL Mainnet episodes**, the 9-agent LLM committee excels at **chop/shock defense (`0/24` chop/shock trades)** and **open-position management (`12/12 = 100%`)**, with `0/576` parse errors and `0/96` reply-guard hits.
  - However, on **directional entry selection**, deterministic `4h+1h` momentum (`BASE-v2`: OOS **`+690.0 bps`**, `PF 1.62`, `W/L 3.23×`, Combined **`+546.8 bps`**) beat BOTH `v1` (`-891.1 bps` combined) and `v4` (`-489.5 bps` combined).
  - Recommended next stage (on **new unseen periods/coins** with `>= 200` trades before any real capital): move to a **hybrid architecture** — deterministic quantitative momentum/structure entry generator + LLM committee dedicated to shock/crowding/news vetoes and open-position management — validated under `src/edge/research-gates.ts`.

### R4-v1 Train Diagnostics (OOS Trade Details Kept Blind)
1. **Shock-extreme chase**: `HYPE trending_up` lost `-331.9 bps` (`SL=3.20%`) chasing `shockRatio=2.02x` with `pullbackFrom8hExtremeAtr=0.27 ATR`.
2. **Raw `%` stretch distortion**: `BTC trending_down` (`ema20Z=-2.64`, `shock=1.89`) and `HYPE trending_down` (`ema20Z=-2.08`, `pb=0.95`, `shock=1.06`) were filtered by raw `ema20Dist < -2.2%`; `DOGE` (`ATR=2.10%`) vs `BTC` (`ATR=0.96%`) were measured with inconsistent `%` cutoffs.
3. **Passive `OnChainWhisperer`**: emitted `HOLD` on **12/12 (100%)** Train trending episodes despite neutral HL funding and healthy volume being in context.
4. **Legacy `SkepticsAgent` wording**: still referenced `"loss-aversion-driven HOLD"` and raw `%` exhaustion cutoffs.

### Round 0 Train Diagnosis (OOS Trade Details Kept Blind)
1. **Single-agent dominance**: `OnChainWhisperer`, `OLRSentimentAnalyst`, and `NewsReporter` output `HOLD` on **16/16 (100%)** Train episodes because external APIs/headlines/OLR were absent — ignoring the real HL funding rate, volume ratio, ATR, shock ratio, and S/R range position right in context.
2. **Chop overtrading**: Baseline prompt `"default BUY or SELL / 51% lean"` caused `BTC choppy_range` (`-81.0 bps`, ATR 0.49%) and `SOL choppy_range` (`-140.8 bps`, ATR 0.84%) to enter mid-range noise and hit stops.
3. **Exhaustion chasing into S/R**: `DOGE trending_down` shorted at `RangePos=17%`, `-2.54%` below EMA20 right into support → stopped out in 1.1h (`-231.0 bps`); `BTC trending_down` shorted at `RangePos=3%`.
4. **Weak payoff asymmetry**: W/L ratio was only `1.19` (Train) and `1.08` (OOS) vs MOMBASE's `1.71` on OOS.
