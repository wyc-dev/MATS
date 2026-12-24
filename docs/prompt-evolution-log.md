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

### Round 0 Train Diagnosis (OOS Trade Details Kept Blind)
1. **Single-agent dominance**: `OnChainWhisperer`, `OLRSentimentAnalyst`, and `NewsReporter` output `HOLD` on **16/16 (100%)** Train episodes because external APIs/headlines/OLR were absent — ignoring the real HL funding rate, volume ratio, ATR, shock ratio, and S/R range position right in context.
2. **Chop overtrading**: Baseline prompt `"default BUY or SELL / 51% lean"` caused `BTC choppy_range` (`-81.0 bps`, ATR 0.49%) and `SOL choppy_range` (`-140.8 bps`, ATR 0.84%) to enter mid-range noise and hit stops.
3. **Exhaustion chasing into S/R**: `DOGE trending_down` shorted at `RangePos=17%`, `-2.54%` below EMA20 right into support → stopped out in 1.1h (`-231.0 bps`); `BTC trending_down` shorted at `RangePos=3%`.
4. **Weak payoff asymmetry**: W/L ratio was only `1.19` (Train) and `1.08` (OOS) vs MOMBASE's `1.71` on OOS.
