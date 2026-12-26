# Track record

From 8 August to 11 September 2026 version 2 of MATS traded a real account on Hyperliquid around the clock, and we published a report for every day on [LinkedIn](https://www.linkedin.com/company/mats-trading/). This page holds all of them, the bad days too.

<p><picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="images/record-phone-dark.webp">
  <source media="(max-width: 600px)" srcset="images/record-phone-light.webp">
  <source media="(prefers-color-scheme: dark)" srcset="images/record-dark.webp">
  <img src="images/record-light.webp" width="100%" alt="The daily results of a real account from 8 August to 11 September 2026, added up: +21.35 %. 22 of 33 days ended higher. The deepest fall on the way was 4.79 %. Before exchange fees.">
</picture></p>

| | |
|:--|--:|
| Days with results | 33 |
| Days that ended higher | 22 |
| All days added up | +21.35 % |
| Each day built on the one before | +22.91 % |
| Weeks that ended higher | 4 of 5 |
| Best day, worst day | +6.76 %, −3.53 % |
| Deepest fall from a high point | −4.79 % |
| Trades | 359 |
| Trades won | 190 (52.9 %) |

## How to read it

- **A day's result** is what the trades closed on that day won or lost, in percent of the account at the start of the day.
- **Fees are not taken off.** The reports of that time did not show them. Going by the account's own log of the month before, they come to roughly a tenth of the account in a month. That is why version 3 puts fees first: it refuses a trade whose probable move is not at least three times its cost, it holds its trades longer, and every figure it shows you is after fees.
- **Every trade was large:** worth roughly as much as the whole account. Version 3 begins with a fifth of the account per trade, so good and bad days are both smaller; you choose the size yourself.
- **Two days are missing.** The report of 16 August shows no trades, and the one of 20 August comes from a practice account.
- **Five weeks are a short time.** The average day brought +0.65 %. If the days had been pure chance, an average as good as that would come up about once in 25 tries.
- **It is the past.** Markets change, and nobody can promise you the next five weeks.

## Every day

| Day | Result | Trades | Won | Added up |
|:--|--:|--:|--:|--:|
| 8 Aug | +2.35 % | 16 | 14 | +2.35 % |
| 9 Aug | +0.86 % | 7 | 6 | +3.21 % |
| 10 Aug | −1.44 % | 33 | 20 | +1.77 % |
| 11 Aug | +2.40 % | 17 | 10 | +4.17 % |
| 12 Aug | +3.74 % | 7 | 5 | +7.91 % |
| 13 Aug | +3.08 % | 5 | 3 | +10.99 % |
| 14 Aug | −1.45 % | 11 | 2 | +9.54 % |
| 15 Aug | +0.30 % | 2 | 1 | +9.84 % |
| 16 Aug | no trades in the report | | | |
| 17 Aug | +1.81 % | 4 | 3 | +11.65 % |
| 18 Aug | −0.07 % | 10 | 3 | +11.58 % |
| 19 Aug | −2.03 % | 15 | 5 | +9.55 % |
| 20 Aug | report of a practice account, not counted | | | |
| 21 Aug | +6.76 % | 19 | 7 | +16.31 % |
| 22 Aug | +2.30 % | 9 | 4 | +18.61 % |
| 23 Aug | −0.49 % | 2 | 0 | +18.12 % |
| 24 Aug | +2.27 % | 9 | 3 | +20.39 % |
| 25 Aug | −0.78 % | 23 | 8 | +19.61 % |
| 26 Aug | +0.09 % | 6 | 3 | +19.70 % |
| 27 Aug | +0.18 % | 7 | 5 | +19.88 % |
| 28 Aug | −0.92 % | 6 | 3 | +18.96 % |
| 29 Aug | −0.01 % | 12 | 5 | +18.95 % |
| 30 Aug | +2.19 % | 11 | 9 | +21.14 % |
| 31 Aug | −3.53 % | 17 | 7 | +17.61 % |
| 1 Sep | +1.13 % | 17 | 11 | +18.74 % |
| 2 Sep | +1.82 % | 15 | 10 | +20.56 % |
| 3 Sep | +0.11 % | 13 | 5 | +20.67 % |
| 4 Sep | +1.63 % | 10 | 6 | +22.30 % |
| 5 Sep | +1.80 % | 5 | 5 | +24.10 % |
| 6 Sep | +1.24 % | 8 | 6 | +25.34 % |
| 7 Sep | +0.19 % | 7 | 4 | +25.53 % |
| 8 Sep | −3.00 % | 9 | 3 | +22.53 % |
| 9 Sep | −1.79 % | 6 | 1 | +20.74 % |
| 10 Sep | +0.59 % | 7 | 5 | +21.33 % |
| 11 Sep | +0.02 % | 14 | 8 | +21.35 % |

## What has changed since

The record was made with version 2.0.865 to 2.0.875; the default AI of that version was DeepSeek V4 Flash. Version 3 kept what the record rests on: short trades on Hyperliquid in both directions, a Leader who decides, fixed rules around that decision, a stop at the exchange, and out when the market turns.

It is stricter about the direction: nothing is bought in a falling market or sold in a rising one, and nothing goes against the last month and quarter. What that is worth stands [further down](#the-rules-for-opening-compared).

The team around the Leader is new. In version 2 most of the agents' answers never reached the decision; what they did, and what replaced it, stands in [What version 3.0 removed](removed-in-3.0.md). So this record belongs to the team before. The new one writes its own: switch on the daily report in the settings, and MATS makes one like ours for your account, every day and after fees.

## The rules for closing, compared

Version 2 closed its trades after three hours on average and paid fees each time. Before we changed that, we played both sets of rules through 100 days in twelve Hyperliquid markets, 16 September to 25 December 2026: 24,408 openings, in both directions at every step, fees taken off. Nobody chose a direction, so what remains is the work of the closing rules alone.

| Rules | A trade lasts | Result of a trade | Result of a day in the market |
|:--|--:|--:|--:|
| Stop and target alone | 37 hours | −0.045 % | −0.029 % |
| **Version 3** | 14 hours | −0.033 % | −0.057 % |
| Version 2 after ten trades | 5 hours | −0.048 % | −0.221 % |
| Version 2 on a new computer | 3 hours | −0.050 % | −0.407 % |

Without a direction every set loses its fees, and version 2 lost them up to seven times as fast. Between version 3 and a plain stop and target the difference is small enough to be chance. We chose the three rules because they cut a mistake early, protect a gain, and take a sudden run ([`src/trading/exits.ts`](../src/trading/exits.ts)).

## The rules for opening, compared

Then we asked what the way of the market is worth. 18 Hyperliquid markets, November 2025 to 20 December 2026: at every hour a trade in both directions, closed by the rules of version 3, fees taken off, one trade at a time in each market. The hourly payments, about 0.002 % a trade, are left out here. Every question was written down before we looked at the answer.

| A trade is opened | Trades a day in ten markets | Result of a trade |
|:--|--:|--:|
| at any time, in any direction | 23.8 | −0.043 % |
| the way the market is going | 9.4 | +0.011 % |
| the same, and not against the last 30 and 90 days | 7.5 | +0.054 % |
| **the same, and with the last 30 and 90 days** | 3.1 | **+0.117 %** |

Every step takes out worse trades, and version 3 has built them in ([`src/team/rules.ts`](../src/team/rules.ts)). They are a good wind, not a promise: of the four quarters of that time two were clearly up, one was level and one down. Which of these hours to take is the work of the team.

Some well-known rules did not hold, and the team does not use them:

- **"Do not run after a move."** Trades after a strong run in the direction of the market did better than the others, not worse.
- **"In a sideways market, buy low in the range and sell high."** Going with a price that leaves its range did better.
- **"Little volume, no trade."** It made no difference.
- **"Do not join a crowded side."** 1,068 openings on a side that paid the other one far more than usual did about as well as the rest. Going against such a crowd was not clearly better either.
- **"Do what has worked lately."** How a way of trading had done over 100 days said nothing about its next five days.

## Why a trade has this size

With the same prices and the same rules, still without a team, we played one account through all thirteen months, once in the ten markets of the record and once in the other eight. What counts here is how deep it falls on the way:

| Level | Value of a trade | Deepest fall, ten markets | Deepest fall, the other eight |
|:--|--:|--:|--:|
| Careful | 10 % of the account | −4.6 % | −3.8 % |
| Balanced | 20 % | −9.1 % | −7.6 % |
| Bold | 30 % | −13.4 % | −11.2 % |
| the most you can set by hand | 50 % | −20 %, where MATS stops itself | −18.0 % |

All three levels ended the time higher than they began it, by 1 to 14 %, with 1.4 to 1.5 trades a day, and after all fees and hourly payments. The figure still flatters, because the rules had been chosen on the same prices.

One more rule comes from here. Two trades in markets that move together are one bet of double size. Version 3 counts them as one from a likeness of 0.5; with 0.8 the Balanced account fell by 12.6 and 9.2 % instead of 9.1 and 7.6 %.

Prices for the last two parts: Hyperliquid, from the minute candles of [Hydromancer / Reservoir](https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir), CC BY 4.0. SanDisk split its shares on 20 November 2026; its prices before that day are divided by eight.
