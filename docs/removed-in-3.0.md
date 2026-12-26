# What version 3.0 removed, and why

Version 2 had grown to 190 files and 95,000 lines. One look at three markets asked the AI 29 questions, 440,000 characters in all. We recorded such a look, followed every answer to the point where it was used, and kept what changed a decision.

One of the 29 answers did: the Leader's last word. Everything below had no effect, did harm, or did the work of something else a second time. Version 3 asks seven questions at most, each with a job of its own and only where the answer can change something, in about 100 files and 16,000 lines.

Nothing is lost: `git show d0b55e0:<file>` prints any file named here. The daily record from August and September was made with version 2.0.865 to 2.0.875 ([track record](track-record.md)).

## How the agents talked

| Removed | Why | Does the job now |
|---|---|---|
| Three rounds of debate and the vote: `cognition/hacp`, `a2a-utils`, `adversarial-debate`, `risk-stance`, `rating`, `thesis-validation-guard`, `A2A-PROTOCOL.md` | Twelve questions per look ended in a vote with a constant result: 0.3 or 0.5, against the 0.49 a trade needed. The Leader decided alone, and its first question held not one word of the analysts. | `team/team.ts`: the analysts work at the same time, the Leader reads all of them, the Doubter can stop the Leader |
| The same page for everybody: `agents/agents`, `base-agent`, `meta-agent`, `agent-models` | Three of four analysts got an identical text of 22,500 characters. Four times the same question is no second opinion. | `team/briefs.ts`: every analyst gets measured data that nobody else gets |
| The volatility judge: `analysis/volatility-threshold-judge` | One more question per look, based on "historical volatility" figures that were all 0 | `team/conditions.ts` measures the market |
| `cognition/reply-guard`, `observability/agent-transcript` | Checked and formatted the texts of the debate | `team/answers.ts` reads answers; `team/fit.ts` counts invented figures |

## Learning that taught nobody

The idea was right, the evidence was missing: some ten trades a day cannot feed a dozen learning systems at once. Their results reached the agents as lines cut off after 120 to 1,200 characters, or as weights in the vote that could not pass.

| Removed | What it was |
|---|---|
| `evolution/olr-engine`, `olr-backfill`, `bayesian-olr`, `analysis/llm-conviction-calibrator`, `evolution/meta-calibrator`, `risk/calibration-watchdog` | A formula for the chance of winning, and its corrections. Its main factor had turned out to be worthless (rank correlation with the result +0.02), and the prompt said so. |
| `evolution/thesis-experience`, `experience-digester`, `embeddings`, `ann-index`, `attnres-trade-embedder`, `numeric-autoencoder`, `em-clustering`, `episode-vector-memory`, `cycle-history-retrieval`, `cycle-summary`, `reason-analytics` | Memories of past trades and looks, most of them made to find "similar" ones |
| `evolution/trade-pattern-classifier`, `pattern-tag-tracker`, `anti-pattern-tracker`, `success-pattern-tracker`, `combo-win-rate-tracker`, `component-attribution`, `causal-reasoner`, `agent-outcomes`, `agent-evolution`, `direction-audit`, `trade-history`, `trade-history-archive`, `learning-weight`, `analysis/success-pattern`, `cycle-reviewer`, `profitability-analyzer`, `llm-direction-verifier` | Win rates by pattern, by agent, by reason, by component. Only trades that were made counted, so an agent that was overruled never learned whether it had been right. |
| `evolution/q-rl-table`, `active-exploration`, `replay-buffer`, `shadow-trade-engine`, `emr-select`, `first-passage`, `lib/exploration-direction`, `research/*` | Imagined trades, and real ones opened only to collect experience. The real ones cost you fees. |
| `evolution/meta-learner`, `self-improver`, `index`, `persistence`, `evolution-utils` | Tuned and stored the systems above |

Now `team/scoreboard.ts` compares **every** view of every agent, traded or not, with the price four hours later. That is hundreds of results a week instead of ten a day, and it costs no question. The result decides how much a voice counts, who has to sit out, and who has to work on its notes (`team/school.ts`).

## Rules for opening a trade

| Removed | Why |
|---|---|
| `analysis/mom24-guard`: buy only after a rise of 0.5 % in 24 hours | It chose nothing better. Over thirteen months in 18 markets on Hyperliquid, the purchases it allowed ended at −0.04 % on average and the ones it stopped at −0.06 % (147,000 openings), and it said nothing about sales. In its place stand two rules for both directions: never against the way the market is going, never against the last 30 and 90 days (`team/rules.ts`, [compared here](track-record.md#the-rules-for-opening-compared)). |
| `analysis/momentum-5m-gate`, `momentum-directional-bias`, `momentum-trend`, `momentum-persistence`: only with the last minutes | It decided nothing. In sideways markets, trades with the last quarter of an hour ended at +0.02 % and trades against it at +0.01 % (17,400 openings). One rule of this kind is left: nobody steps in front of a strong move of the last four hours (`team/rules.ts`). |
| `lib/reentry-cooldown`, `market-reentry`, `trade-guards`, `evolution/premature-close-guard`: waiting times | Four clocks for one thing. Now the same direction rests in a market for one hour after a trade, and for six after two losses in a row (`team/rules.ts`). |
| `analysis/ev-filter`, `entry-quality`, `entry-gates`, `dynamic-threshold`, `hybrid-penalty-decay`, `base-split`, `chart-conviction`, `distribution-shape`, `timing-edge`, `gate-outcome-tracker`, `reversal-point`, `readout-reversal-monitor`, `pathway-break`, `data-quality`, `thesis-catalyst`, `edge/*` | A chain of multipliers on one number. A trade that everybody agreed on came out at 42 % of its size on average, and nobody could say which link had done it. Now a trade is made in the size you chose, or not at all. |
| `risk/engine`, `correlation-budget`, `strong-trend-guard`, `volatility-protection`, `tail-watchdog`, `system-guard/*` | Advice without force: the veto of the Risk check had not been binding since version 2.0.82. What must hold is now a rule in code: costs, trades that are the same bet, your limits. |

## Rules for closing a trade

| Removed | Why |
|---|---|
| `analysis/exit-price-learner` (the "exit-price lock"), `lib/live-mfe`, `trading/mae-mfe-healer`, `analysis/mfe-calibrator` | It took small profits early and left the losses at full size. At its start it closed at +0.5 % of the deposit against a stop of at least 1.5 % of the price, and so needed more than nine wins in ten. |
| `analysis/smart-sltp`, `atr`, `support-resistance`, `exit-gates`, `close-trend-sentinel`, `close-decision-calibrator`, `light-loss-protection`, `trend-hold-gate`, `regime-win-rate-learner`, `lib/breakeven-protection`, `trend-defer`, `evolution/close-path-recorder` | Each was made for one bad day, and they contradicted each other. |
| `analysis/real-sltp-watcher`, `runtime/sltp-watcher` | Two watchers on this computer for the same stop. The stop belongs on the exchange, and `trading/real-trades.ts` checks that it is there. |

`trading/exits.ts` has three rules: leave when the market has turned, risk nothing more once the trade has earned what it risked, take the profit of a burst. Tested on 24,000 openings in both directions, they hold a trade 14 hours on average instead of 3, and so pay the fees far less often. How they compare with the older sets stands in the [track record](track-record.md#the-rules-for-closing-compared).

## Figures and sources

| Removed | Why |
|---|---|
| `analysis/planck-chaos`, `sigmoid-ga`, `sentiment-engine`, `adaptive-filter`, `kline-structure`, `market-facts` | Many names for the last few price moves. `team/sheet.ts` measures them once and says how unusual they are. |
| `analysis/options-data` | Needed a paid key and covered only part of the markets. |
| `data/hyperliquid-websocket`, `multi-exchange-ws`, `market-state`, `market-agent/index`, `analysis/news-sentiment` | Prices of other exchanges, and headlines sorted by lists of words. Now: Hyperliquid for everything that is traded (`data/`), and an agent that reads the headlines itself. |
| `backtest/*` | An AI has read about the past: it cannot be tested on it. Judged on the exam and on new days instead. |

## Around it

| Removed | Why |
|---|---|
| `index.ts` with 17,500 lines, `api-server`, `runtime/*-presenter`, `root-prompt-rules`, `config-helpers`, `utils/with-timeout` | One file that did everything. Now `runtime/`, `server.ts` and a start file of under 50 lines. |
| `trading/portfolio`, `trading-manager`, `paper-engine`, `execution-tracker`, `decision-utils`, `position-utils`, `cost-model`, `hl-rounding`, `risk/perp-leverage-safety`, `services/execution-metadata` | Practice and real money each had a bookkeeping of their own. Now `trading/books.ts` keeps both. (The old practice account took the opening fee twice while a trade was open.) |
| `evolution/system-engineer`, `se-bootstrap-guard`, `services/deployment-timeline` | An AI that patched the running program in place, in five folders, checked by tests it could change as well. Its successor `upgrade/` may propose text for four files. It is tried in a copy, examined against the present version, and taken back when it does harm. |
| `services/supabase-*`, `analysis-matrix` | A copy of your trades in a database on the internet. Your data stays on your computer. |
| `services/tg-signal` | One Telegram message per look. Now one when a trade opens and one when it closes (`runtime/telegram.ts`). |
| The way "Slow and steady": `strategy/slow-trend` | A second program beside the first. There is one way to start: connect an AI, choose markets, start. |
