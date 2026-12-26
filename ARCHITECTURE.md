# How MATS works

**Version 3.1.1** · [繁體中文](ARCHITECTURE_zh.md) · [What version 3 took out, and why](docs/removed-in-3.0.md) · [The chapters of version 2](docs/history/ARCHITECTURE-v2.md)

MATS is one program on your own computer. Nine agents study the markets you have chosen, decide together, and trade perpetual contracts on [Hyperliquid](https://hyperliquid.xyz), with practice money or with real money. This file describes what the program does today. Every threshold below stands in the source file named beside it; should the two ever differ, the source is right.

1. [Three ideas](#1-three-ideas)
2. [One look, from the prices to the order](#2-one-look-from-the-prices-to-the-order)
3. [The nine agents](#3-the-nine-agents)
4. [What is measured before anybody is asked](#4-what-is-measured-before-anybody-is-asked)
5. [The rules that bind the Leader](#5-the-rules-that-bind-the-leader)
6. [When a trade ends](#6-when-a-trade-ends)
7. [How much](#7-how-much)
8. [Real money](#8-real-money)
9. [How the team learns and adjusts itself](#9-how-the-team-learns-and-adjusts-itself)
10. [How MATS upgrades itself](#10-how-mats-upgrades-itself)
11. [Connections to AI](#11-connections-to-ai)
12. [Prices and news](#12-prices-and-news)
13. [The page and the local server](#13-the-page-and-the-local-server)
14. [The daily report](#14-the-daily-report)
15. [Files on your disk, and settings](#15-files-on-your-disk-and-settings)
16. [Map of the source](#16-map-of-the-source)
17. [Tests](#17-tests)

## 1. Three ideas

**Arithmetic before opinion.** What can be calculated is not asked. Code measures the markets, the costs, the sizes, the limits and the stops, and the AI is asked only for what needs judgement. A question whose answer is known beforehand is not asked either.

**Every agent brings something the others do not have.** Four analysts with the same figures are one analyst asked four times. Here each has its own data, the Leader reads every word of all of them, and the Doubter sees every figure and can really say no.

**Everything is measured, the agents included.** Every view is held against the price four hours later, whether MATS traded or not. Who has been right gets a louder voice. Who has been wrong is put to rest, rewrites its own notes, or makes way for a better model.

## 2. One look, from the prices to the order

```mermaid
flowchart TB
  HL[("Hyperliquid<br/>prices, payments, open amounts")] --> MW
  NF[("News feeds")] --> MW
  MW["<b>1 Market watch</b><br/>measures every market, no AI"]
  MW -->|"nothing happened, or nothing to decide"| REST(["nobody is asked"])
  MW --> PT["<b>2 Price trend</b>"]
  MW --> MF["<b>3 Money flow</b>"]
  MW --> OM["<b>4 Odds and mood</b>"]
  MW --> NW["<b>5 News</b>"]
  MW -->|"open trades"| RC["<b>6 Risk check</b>"]
  PT & MF & OM & NW & RC --> LD["<b>7 Leader</b><br/>reads every word, decides"]
  LD --> RU{"Rules that can<br/>be calculated"}
  RU -->|"broken"| WAIT(["wait"])
  RU -->|"kept"| DO["<b>8 Doubter</b><br/>sees all figures, can stop it"]
  DO -->|"refuses"| WAIT
  DO -->|"lets it pass"| OR["Order, with its stop"]
  OR --> CL["Closing rules<br/>every 15 seconds, no AI"]
  CL --> AS["<b>9 Assistant</b><br/>reviews the closed trade"]
  AS -.->|"read in the next looks"| LD
  PT & MF & OM & NW & RC & LD & DO -.->|"held against the price 4 hours later"| SB[("Scoreboard")]
  SB -.->|"how much a voice counts"| RU
```

One look covers all chosen markets together, up to ten. It takes seven questions at most, and in a quiet hour none.

| | Who | What happens | Questions |
|:--|:--|:--|--:|
| 1 | Market watch | Measures every market ([section 4](#4-what-is-measured-before-anybody-is-asked)) and leaves out those where nothing may be opened or nothing has happened | 0 |
| 2 | Four analysts, at the same time | Each reads only the markets in which its own figures say something, and gives a view of the next four hours: up, down or none, with a strength, a reason and what would prove it wrong | 0–4 |
| | Risk check, at the same time | For trades that are at least an hour old: is the reason for which each was opened still true? | 0–1 |
| 3 | Leader | Reads every opinion in full, with the record of its author, and decides wherever more than one answer is possible: buy, sell, wait, keep or close | 0–1 |
| 4 | Market watch | Takes out what breaks a rule ([section 5](#5-the-rules-that-bind-the-leader)) | 0 |
| 5 | Doubter | Only when something is to be done: looks for the strongest reason against it, with all the figures, and can stop it | 0–1 |
| 6 | The program | Closes first, then opens, the most convincing first. If the price has moved half a usual hour since the question, the order is not sent | 0 |

**When is the team asked about a market again?** (`reasonToAsk` in [`src/team/desk.ts`](src/team/desk.ts)) When it is the first time, an hour has gone by, the price has moved half a usual hour, the condition has changed, a trade has ended, a side has become possible that was not, or three new headlines have come. "Look now" and "Start" ask about every market in which something could be done.

**Who is asked?** ([`src/team/quiet.ts`](src/team/quiet.ts)) Whoever's own figures say something. Where they do not, the answer can only be "none", and the program gives it itself, with the reason:

| | Is not asked about a market |
|:--|:--|
| Price trend | that goes sideways and stands in the middle of its day, not in the outer 15 % |
| Money flow | whose open amount, volume and size of orders are all usual. An unusual hourly payment alone brings no question: over 13 months it told nothing reliable about the next hours |
| Odds and mood | where nothing differs clearly from chance, MATS has fewer than five trades of its own, and, for crypto, there is neither great fear nor great greed |
| News | without a headline of the last 24 hours |
| Risk check | whose trade is less than an hour old, unless the market has turned: the stop and the closing rules look after it |
| Leader | where the rules leave only "wait", or where Risk check wants to keep the trade and the team is not against it |

**The clock.** You choose a look every 1 to 60 minutes. Between two looks a round without any AI runs at least every five minutes: it compares the books with the exchange, puts back a missing stop and checks the loss limits. The closing rules run every 15 seconds, also while the team is thinking and while MATS is paused. An open trade is never left alone.

**Pause** works at every step: nobody else is asked, and the last thing before an order leaves is the question whether it is still wanted.

## 3. The nine agents

[`TEAM.md`](TEAM.md) is the page every agent reads before it answers: the rules of the desk, one card for each of the nine, and the craft of each. So each of them knows what the other eight are doing and who gets its work. The program reads the same file ([`handbook.ts`](src/team/handbook.ts)); change a line there and the team works by it from the next look on.

| Agent | What it has that the others do not | Hands to | Measured by |
|:--|:--|:--|:--|
| **1 Market watch**<br>`market_agent` | Everything Hyperliquid publishes, every second. Uses no AI | everybody | tests |
| **2 Price trend**<br>`fractal_momentum_sentinel` | Three days, twelve hours and two hours of steps, turning points, ranges, prices where the market turned before, the long way of 30 and 90 days, volume of the hour | Leader | the price 4 hours later |
| **3 Money flow**<br>`onchain_whisperer` | How the open amount changed over 1, 4 and 24 hours and what that means with the price, the hourly payments against their usual week and what holding costs, price against the index, size of orders, waiting orders, how the other markets of its kind are doing | Leader | the price 4 hours later |
| **4 Odds and mood**<br>`rbc_sentiment_analyst` | What followed hours like this one in the last 100 days and whether that is more than chance, MATS's own results in this market, fear and greed | Leader | the price 4 hours later |
| **5 News**<br>`news_reporter` | Fresh headlines about the market and the world, each with the price in the four hours before it and since | Leader | the price 4 hours later |
| **6 Risk check**<br>`independent_risk_auditor` | Every open trade with its reason, how far its stop is, its chart and its money flow, and which trades are really the same bet | Leader | the price 4 hours after "keep" or "close" |
| **7 Leader**<br>`meta_agent` | Every word of the others with their records, your own rules, the last trades with their reviews | Doubter | the price 4 hours after its decision |
| **8 Doubter**<br>`skeptics` | The plan next to all figures of that market, and what became of the trades it stopped and let pass | the exchange | exactly that |
| **9 Assistant**<br>`terminal_agent` | Your words, and every closed trade with what the price did | everybody | you, the tests and the exam |

The names in small letters are those of version 2; they are kept in the files so that settings survive an update.

**What an agent is told** ([`instructions.ts`](src/team/instructions.ts)) has four parts: the rules of the desk and who does what, its own craft (both from `TEAM.md`), the notes it has written for itself ([section 9](#9-how-the-team-learns-and-adjusts-itself)), and the form of the answer. The questions are put together in [`questions.ts`](src/team/questions.ts) and nowhere else, so that an exam asks exactly what is asked in earnest.

**What an agent says** is read strictly ([`answers.ts`](src/team/answers.ts)). A market is known by its code, also when an AI copies the whole heading above it. A market that was not in the question, an unknown word or a missing reason is dropped, never repaired by guessing. The Leader and the Doubter are asked once more when their answer cannot be read: without the first nothing is decided, without the second nothing is opened.

**Your own rules.** Write to the Assistant in your own words, for example "never sell gold" or "no trades at the weekend". Up to twelve rules. What a program can check binds everybody before a question is asked ([`owner-rules.ts`](src/team/owner-rules.ts)); the rest stands in front of the Leader and the Doubter, who obey it before everything else.

## 4. What is measured before anybody is asked

One sheet per market ([`sheet.ts`](src/team/sheet.ts), [`conditions.ts`](src/team/conditions.ts), [`flow.ts`](src/team/flow.ts), [`history.ts`](src/team/history.ts)), made of 100 days of hourly prices, a year of daily ones, three hours of five-minute ones, a week of hourly payments and the waiting orders.

| | How it is measured |
|:--|:--|
| **Usual hour** | The average distance between high and low of an hour over the last 14 days. Everything else is counted in this unit, so that the same rule fits bitcoin and gold |
| **Condition** | *Stormy*: the last three hours swing at least 2.2 times the usual. *Rising* or *falling*: within 24 hours the price has gone at least three usual hours that way and stands beyond its average of the day. Otherwise *sideways* |
| **The long way** | *Up* when the price stands higher than 30 days ago and higher than 90 days ago, *down* when it stands lower than both, otherwise *undecided* |
| **Probable move** | The usual size of the move in the next four hours at this time of the day, larger when the last six hours were lively. Up or down: the size of a move can be foretold to some degree, its direction hardly |
| **Cost** | Both fees of this very market, the gap between buying and selling, and, for the side that has to pay, eight hours of the hourly payment |
| **Odds** | What the price did in the four hours after past hours of the same condition, no two cases overlapping. *Clear* means that the average lies more than two standard errors from zero |
| **Money flow** | Hyperliquid tells how much is open now, not how much it was. MATS writes it down every round, and two days are enough to see money come and go |
| **Same bet** | How much two markets moved together, hour by hour, in the last month |

When a company splits its shares, the exchange goes on with the new price and leaves the old bars as they were: one share becoming eight looks like a fall of 88 %. MATS tells everything older in today's shares ([`splits.ts`](src/data/splits.ts)): the bars, its own notes, and an open trade together with its stop.

## 5. The rules that bind the Leader

All of them are arithmetic ([`rules.ts`](src/team/rules.ts)). When a rule forbids both sides of a market without a trade, nobody is asked about it.

**Before the question**

| Rule | Nothing is opened in that direction when |
|:--|:--|
| `limit` | a loss limit is reached, or Hyperliquid did not say what is in the account |
| `money`, `room` | the money is too little for the smallest order of $10, or all deposits together have reached your limit |
| `exam` | real money, and the Leader or the Doubter has not passed the exam with the AI you use |
| `owner` | one of your own rules forbids it |
| `own` | you have a trade of your own in this market |
| `stop` | Hyperliquid refused a stop here within the last day. After refusals in two markets nothing new is opened anywhere for a day |
| `data` | there is too little price history to measure the market |
| `cost` | the probable move is less than three times the cost. Where that is so even at the liveliest hour of the day, the page says that MATS will hardly ever trade there; of 18 markets we measured that is gold alone, whose fees are ten times those of its neighbours |
| `against` | the market goes the other way: nothing is bought while it is falling, nothing sold while it is rising |
| `long` | the long way points the other way |
| `tide` | the price has just gone 1.5 usual hours the other way within four hours |
| `odds` | after hours like this one the price clearly went the other way |
| `rest` | the last trade in this direction ended less than an hour ago; six hours after two losses in a row |
| `losing` | this direction has clearly lost money here in the last 60 days, over at least eight trades |
| `same_bet` | it moves together with an open trade by 0.5 or more (1 = always the same way at the same time) |
| `doubted` | the Doubter refused it less than an hour ago and the market is still in the same condition. Asked again and again, any "no" turns into a "yes" one day |

**After the answer**

| Rule | The decision is not carried out when |
|:--|:--|
| `data` | more of the analysts who were asked gave no answer than gave one |
| `team` | the team does not stand behind it. When the market and the long way both go that way, one reason is enough, as long as the others do not outweigh it. Everywhere else it takes two members with a reason and a weighted opinion of at least 0.12 |
| `record` | the Leader has clearly been wrong for long; it goes on deciding and being measured, but not with money |
| `moved` | the price has moved half a usual hour since the question |
| Doubter | it refuses, or gives no answer to an opening. Silence is no refusal: such a market comes up again at the next look |

These rules, and what `TEAM.md` says about price and volume, are not taken from a textbook. They were held against thirteen months of prices in 18 markets first, and several well-known ones went out: staying away after a strong run, betting on the way back from the edge of a range, doing nothing when there is little volume ([docs/track-record.md](docs/track-record.md#the-rules-for-opening-compared)).

## 6. When a trade ends

Every trade gets a stop and a target at once ([`first-stops.ts`](src/trading/first-stops.ts)). The stop lies one and a half average hourly swings away, at least 1.5 % and at most 5 %. The target is twice as far. After that these rules look after it every 15 seconds without asking anybody ([`exits.ts`](src/trading/exits.ts)):

| | When | What |
|:--|:--|:--|
| **Turned** | the trade loses and its market now goes the other way | closed: a mistake is admitted, not waited out |
| **Even** | the trade has gained as much as it risked | the stop moves to the entry plus the fees: it can no longer lose |
| **Spike** | within four hours the price has run four times as far as it usually does | closed: the gift is taken before it is taken back |

The team can also close a trade, once it is an hour old or its market has turned, and only if the Doubter does not object. You can always close by hand.

These rules were tried next to the older sets, on twelve markets over 100 days ([docs/track-record.md](docs/track-record.md#the-rules-for-closing-compared)). The older ones closed after three to five hours on average and paid several times the fees.

## 7. How much

You choose one of three levels or set the three figures yourself ([`settings.ts`](src/config/settings.ts), [`amounts.ts`](src/trading/amounts.ts)). Practice and real money use the same calculation.

| | Value of a trade | Leverage | All deposits together, at most | A trade that hits its stop costs, at most |
|:--|--:|--:|--:|--:|
| Careful | 10 % of the account | 2× | 20 % | 0.5 % |
| Balanced (at the start) | 20 % | 3× | 30 % | 1 % |
| Bold | 30 % | 5× | 50 % | 1.5 % |

By hand a trade may be worth up to half of the account. The levels come from playing thirteen months through with the rules alone ([docs/track-record.md](docs/track-record.md#why-a-trade-has-this-size)). Amounts you have already saved never become larger through an update.

The size does not change with how sure the team is: a weak trade is not made smaller, it is not made. Leverage is at most 10×, and less where the exchange would otherwise close the trade by force before its stop: the forced closing must lie at least 1.1 times as far away as the stop. Every trade has a deposit of its own (isolated margin), so a loss cannot reach the rest of the account.

## 8. Real money

- **Connecting** ([`account-desk.ts`](src/trading/account-desk.ts), [`hyperliquid-approval.ts`](src/trading/hyperliquid-approval.ts)). Your wallet signs once in the browser. A key made on this computer may then trade for the account for 179 days; it can never withdraw. The page never sees the key. You can also paste the key of an API wallet. "Connected" is shown only when Hyperliquid says so.
- **Before every order** ([`real-trades.ts`](src/trading/real-trades.ts)) MATS reads the balance, the open trades and the loss of the day. Without an answer to one of them no order is sent. One order at a time.
- **The order** ([`hyperliquid-engine.ts`](src/trading/hyperliquid-engine.ts)) goes at most 0.5 % beyond the best offer, and what cannot be filled at once is dropped. Nothing is opened when that offer is more than 1 % away from the price the size was calculated with, or when the offers do not come; a closing then goes up to 5 % beyond the last price, because getting out matters more. An order carries a number that begins with `0x6d617473` ("mats"). When the answer gets lost, MATS asks by this number what became of it and never sends it twice.
- **Stop and target lie at the exchange** and work while your computer is off. A new stop is placed before the old one goes. If three attempts to place the stop fail, the trade is closed again and the market left alone for a day, also after a restart.
- **Your own trades** are recognised by their orders and never touched, and MATS stays out of those markets. A stop you set by hand on a trade of MATS counts instead of its own.
- **Loss limits** ([`real-money-guard.ts`](src/trading/real-money-guard.ts)), read from Hyperliquid's own books: after 5 % within 24 hours nothing new is opened; after a fall of 20 % from the best moment MATS pauses itself until you press Start.
- **Books** ([`books.ts`](src/trading/books.ts)). They follow what Hyperliquid says is in the account, never the other way round. A trade is booked with its true prices, fees and hourly payments, also when it was closed in parts, by its stop, or while MATS was off. A trade the books have lost is found again by its number.

## 9. How the team learns and adjusts itself

Every AI model reads a question its own way. One invents figures, another loses half of ten markets, a third is too timid. So nothing here is set once for all models: each agent keeps, **for every model that has ever answered for it**, its own notes, its own limits and its own record.

### The scoreboard: was it right?

[`scoreboard.ts`](src/team/scoreboard.ts) holds every view, every decision and every refusal against the price four hours later and counts it in probable moves. This costs no question and happens whether MATS traded or not.

- One call per agent, market and four hours counts; repeating a view proves nothing new.
- A result counts half after 14 days. Every record starts with twenty results that average zero, so that a few lucky ones prove nothing.
- **Weight of a voice:** 1 without a record, up to 2.5, down to 0.25, by the record altogether and in the present condition.
- **Rest:** an analyst who is clearly wrong (two standard errors) is only asked once in four hours, to see whether that has changed.
- **The Doubter keeps its veto** unless the trades it stopped would clearly have earned money.
- An analyst reads its own record and its last mistakes before it answers.

### The exam: does it understand its job?

Whether a model reads figures correctly and keeps to the rules can be known at once. [`exam.ts`](src/team/exam.ts) builds up to ten markets in which the right answer follows from the rules in `TEAM.md`, asks the same question as in a look, and marks the answer itself. No AI judges another. Prices are new every time, so nothing can be learnt by heart.

- Half of the cases call for action, half for restraint: always saying "none" earns half the points.
- Four fifths of the mark are the right answers, one fifth is the share of quoted figures that really stand in the question.
- Some answers must never be given, for example a trade the owner has forbidden. One of them, and the exam is *not safe*.
- **Passed** from 95 %. **Trusted with real money** from 80 % and safe, for the Leader and the Doubter.

### Exactness: every answer in service

Each answer is checked without another question ([`fit.ts`](src/team/fit.ts), [`figures.ts`](src/team/figures.ts)): could it be read, is every market in it, does every figure it quotes stand in the question? The share is shown on the agent's card. The limits follow from it: two faulty answers halve the number of markets in one question (ten at first, two at least), a slow model gets more time, an unreadable one less liberty in its wording. After 40 answers without a fault the limits open again.

### Notes it writes for itself

[`training.ts`](src/team/training.ts) and [`school.ts`](src/team/school.ts) work between the looks, one agent after the other, never while a look is running:

1. A new model, or a changed `TEAM.md`, means a new exam.
2. Below 95 % the agent reads its own wrong answers and writes itself up to six notes.
3. Old and new notes sit the same new exam. Only what is clearly better (two points) is kept. At most three attempts, then a rest of a day, two days, four, up to eight.
4. An agent the market has proved wrong for weeks (at least 40 views) writes new notes from its record. If its views since then do no better, the earlier notes come back.
5. If another model answers behind the same name three times in a row, which happens when a provider changes what a name stands for, the agent starts a new notebook and sits the exam again.

The last twelve versions of the notes are kept; each can be put back with one press.

### What "accuracy" means here

The percentages on the page say how exactly an agent **reads its figures, keeps to its rules and invents nothing**. That can come close to 100 %, and MATS works on it until it does. Whether a price will rise can be known by nobody with such certainty; that is measured separately, on the scoreboard, and decides how much a voice counts.

## 10. How MATS upgrades itself

AI models get better faster than anybody rewrites a program around them. So with **Automatic upgrades** switched on, MATS does two things by itself ([`src/upgrade/`](src/upgrade/)). One at a time, only between looks, and always on trial.

```mermaid
flowchart TB
  subgraph M["A newer model"]
    M1["Once a day: is there a<br/>higher version of the same kind?"] --> M2["Sits the exam of every agent<br/>it would work for"]
  end
  subgraph P["A better program"]
    P1["At most once a week, when<br/>something measured is weak"] --> P2["The Assistant's AI<br/>proposes one change"]
    P2 --> P3["Read by code: open files only,<br/>only what a calculation needs"]
    P3 --> P4["Built in a copy, on a branch of its own:<br/>types, a real start, every test"]
    P4 --> P5["Old and new questions<br/>sit the same exam"]
    P5 --> P6["Merged, MATS starts again"]
    P4 -.->|"failed: told why, up to four rounds"| P2
  end
  M2 --> T{"On trial<br/>for a week or more"}
  P6 --> T
  T -->|"as good as before"| K(["kept"])
  T -->|"worse"| B(["taken back by itself"])
```

### A newer model

[`successor.ts`](src/llm/successor.ts) and [`newer.ts`](src/upgrade/newer.ts). A successor has the same name with a higher number: the "flash" of one family is never replaced by its "pro". It is not believed because it is newer. It sits the exam of every agent it would work for, the Leader and the Doubter first, may write notes like any other, and takes over when it is trusted with every job and passes on average, or is not clearly worse than the present one. Without the switch it is only offered to you.

An old model may also simply disappear. Codex, Antigravity and Ollama say which models they have; when one in use is no longer among them, its successor takes its place at once, or else the usual model of the same program, with the switch off as well: the team would fall silent without it. Every agent sits the exam anew, real money waits for that, and the page says what was replaced.

### A better program

[`improve.ts`](src/upgrade/improve.ts), [`edits.ts`](src/upgrade/edits.ts), [`inspect.ts`](src/upgrade/inspect.ts), [`workshop.ts`](src/upgrade/workshop.ts). When an exam is below 95 %, when answers are inexact, when a record is weak, or when a newer model has been kept, the strongest AI you have given to the Assistant reads what was measured, what became of earlier changes, and the files that are open to it. It may answer "nothing", which is a good answer. Otherwise:

1. **It never touches a file.** It writes "replace this piece by that one" for at most 400 lines, and MATS does it in a copy.
2. **Open are four files only:** `TEAM.md`, `briefs.ts` (what each agent reads), `questions.ts`, `instructions.ts`.
3. **The change is read before it runs**, by a list of what may stand in it: constants, functions, `if`, `return`, arithmetic and sentences. Whatever the list does not name is refused, without having to be thought of first: loops, changing what was made, reaching for something by a name that is only put together while it runs, and every import but the measuring functions. In `TEAM.md` the cards of Market watch and the Assistant stay as they are, because no exam would notice a mistake there.
4. **It is built on a branch of its own**, `mats/upgrade-<date>`, in a separate working copy without any key and with an empty data folder. The types are checked, the program is really started, every test runs.
5. **Old and new sit the same exam**, for every agent that would read something else than today. A change is refused when an agent is no longer trusted, when it does worse on two papers out of three, and when all papers together come out clearly worse (two points). Questions may not grow by more than half.
6. **Merged** with a commit of its own by "MATS", and MATS starts again. If the program changed meanwhile, or you have changes of your own, nothing is merged.

### On trial

[`trial.ts`](src/upgrade/trial.ts) watches what came into service by the same measures as before. It is taken back when more questions fail than succeed, when answers become clearly less exact, when the scoreboard shows an agent clearly wrong since then, or when MATS cannot start with it. If no question can be put together with it any more, it goes back at once. After a week with at least 30 answers, or three weeks, it is kept. You can take back every step with one press; each upgrade is one merge in `git log`.

### What it can never touch

Orders, stops, sizes, loss limits, keys, the rules of section 5, the closing rules, the measuring of the markets, the records, the exam, the tests and the upgrade itself. A change to one of these can only come from a person.

MATS needs `git` for its own upgrades. A folder downloaded from GitHub becomes a clone by itself at the first start when git is installed ([`scripts/clone.mjs`](scripts/clone.mjs)).

## 11. Connections to AI

[`src/llm/`](src/llm/). One is enough; every agent can have its own.

| | Signs in with | Runs through |
|:--|:--|:--|
| Google AI | your Google account | Antigravity (`agy`) |
| ChatGPT | your ChatGPT account | Codex (`codex`) |
| Claude | your Claude account | Claude Code (`claude`) |
| Ollama | nothing, or your Ollama account | models on this computer or in Ollama's cloud |
| OpenAI, Claude and Gemini API | an API key, billed per question | the provider's API |

- MATS uses the providers' own programs and their own sign-in. It never sees a password or a token. A missing program is installed with the provider's official installer after you press the button.
- **"Ready" is shown only when the provider said so** or a question was answered ([`provider-health.ts`](src/llm/provider-health.ts)). A check that was too slow is "not known", never "signed out".
- **They answer, and do nothing else.** Part of a question are headlines, and strangers write them. So the three programs are started in an empty folder, without the keys from `.env` ([`child-env.ts`](src/config/child-env.ts)), and for every question without their tools: no commands, no files, no connected accounts or servers, whatever you allow them for your own work ([`cli-providers.ts`](src/llm/cli-providers.ts)). A program whose version cannot leave them out is not asked, and the page says so.
- Lists of models come live from the provider. A model is never quietly replaced by another one, because notes, limits and record belong to it; the only exception is a cloud model Ollama has ended, which is replaced by the one Ollama names.

## 12. Prices and news

- **Markets** ([`markets.ts`](src/data/markets.ts)): Hyperliquid's own and those of trade.xyz (shares, indices, commodities, currencies), with price, volume, payment, fee and largest leverage of each.
- **Live prices** ([`live-feed.ts`](src/data/live-feed.ts)): one line to Hyperliquid for all markets in play and all open trades. When it is silent for 45 seconds it is opened again, and until then the prices are asked for.
- **Limit of questions** ([`hl-global-limiter.ts`](src/utils/hl-global-limiter.ts)): Hyperliquid allows 1,200 points a minute for one internet address. Market data stands in line and may use 900; questions about the account may use 1,150, and orders pass the line.
- **News** ([`news.ts`](src/data/news.ts)): the public feeds of Google News and Bing. Only the name of the market is asked for. Nothing counts "good" and "bad" words; the News agent reads the headlines next to what the price did.
- **Mood:** the fear and greed index of alternative.me, once an hour, for crypto.

## 13. The page and the local server

[`src/server.ts`](src/server.ts), [`src/runtime/routes.ts`](src/runtime/routes.ts), [`ui/`](ui/). React 19 and Vite 6, ten languages, light and dark, phone and desktop.

- The start has three steps: connect an AI, choose markets, start. Practice money first; real money is a switch for later.
- Everything the page shows comes in one piece over `/api/events` ([`live-data.ts`](src/runtime/live-data.ts)), so that one message is enough after a break.
- MATS answers this computer only. No other web page can ask it anything, not by its own address, not by a name it points at this computer, not inside a frame, not by asking for a picture. To reach MATS from elsewhere, set `API_HOST` and `MATS_API_TOKEN`, or, behind a proxy with a name of its own, `CORS_ALLOWED_ORIGINS` and the token. Without the token nothing is answered.
- Messages to Telegram when a trade is opened or closed, if you want them.
- **Ten languages** ([`src/words/`](src/words/), [`languages.ts`](src/shared/languages.ts)): English, 繁體中文, 简体中文, 日本語, 한국어, Tiếng Việt, Bahasa Indonesia, ไทย, Español, Português. One file each holds every sentence MATS says: on the page, in the window in which it runs, in the daily report and in messages. The page loads only the language in use. The agents are asked to write in it as well, and to leave every figure as it was. [`tests/words.test.ts`](tests/words.test.ts) finds a sentence that is missing in one language, has lost a figure, or that nothing shows any more. Markets have an English and a Chinese name ([`names.ts`](src/shared/names.ts)).
- **Black, white and grey**, like mats.trading ([`tokens.css`](ui/src/styles/tokens.css)). A colour says one of three things: up or down, a signal light, or the lens round the mouse.
- **The sky and the lens** ([`ui/src/sky/`](ui/src/sky/)): stars behind the page, and round the mouse a lens with a net of triangles that slides inside it. One clock moves everything. It stops in a hidden tab and two minutes after the page was last used. A phone shows the stars only; for someone whose computer asks for less motion nothing moves.

## 14. The daily report

[`src/report/`](src/report/). Any day with a closed trade can be opened as a report from the page and saved as a PDF or a picture. With **Daily report** switched on in the settings, MATS also saves the day before by itself soon after midnight, in `data/reports`.

- One page that says everything on its own, in the shape of a social-media post, and pages behind it with every trade, its reason and its review. In your language, and in the black, white and grey of the page.
- The result, the line of the day, wins and losses, the best and the worst trade. **After all fees and payments**, as a share of the account when the day began. No amounts of money, so that it can be shown to others. Practice money is marked as such.
- It is printed by the browser on this computer ([`print.ts`](src/report/print.ts)) and needs nothing from the internet. Without a suitable browser it is saved as a web page.

## 15. Files on your disk, and settings

Everything MATS keeps is in `data/`; keys are in `.env`, readable by you only. Neither is ever sent anywhere or put into git.

| In `data/evolution/` | |
|:--|:--|
| `market-agent-config.json` | your choices: markets, sizes, period, language, switches |
| `portfolio-state.json`, `real-money.json` | the books and the marks of the loss limit |
| `team-record.json` | the scoreboard |
| `team-fit.json` | notes, limits and exams of every agent with every model |
| `team-flow.json` | two days of open amounts |
| `last-look.json` | what the team last said |
| `upgrades.json` | every upgrade with its reason and its end |
| `root-command-prompt.json` | your own rules |
| `run-state.json` | running or paused; a restart never begins to trade by itself |
| `provider-config.json` | which AI works for whom, without keys |
| `tg-signal-settings.json`, `hl-nonce.json` | messages to Telegram; the number of the last signed order |

MATS needs no settings file. [`.env.example`](.env.example) lists what can be set by hand, among it `API_PORT` (3456), the loss limits `PAPER_DAILY_LOSS_LIMIT_PCT` (0.05) and `PAPER_MAX_DRAWDOWN_PCT` (0.20), which hold for real money too, and `PAPER_INITIAL_BALANCE` (1000).

## 16. Map of the source

| Folder | What it does |
|:--|:--|
| [`src/team/`](src/team/) | the team: measuring, questions, rules, scoreboard, exam, notes |
| [`src/trading/`](src/trading/) | books, sizes, stops, closing rules, practice and real orders, loss limits |
| [`src/upgrade/`](src/upgrade/) | newer models and changes to its own program |
| [`src/runtime/`](src/runtime/) | puts it all together: the round, the page's wishes, Telegram |
| [`src/data/`](src/data/) | markets, prices, news |
| [`src/llm/`](src/llm/) | the seven ways to an AI |
| [`src/report/`](src/report/) | the daily report |
| [`src/words/`](src/words/) | every sentence MATS says, one file for each language |
| [`src/config/`](src/config/), [`src/utils/`](src/utils/), [`src/shared/`](src/shared/) | settings, small helpers, names |
| [`ui/`](ui/) | the page |
| [`scripts/`](scripts/) | `npm start`, `npm run update` |

`npm start` ([`scripts/start.mjs`](scripts/start.mjs)) installs what is missing, builds the page when it has changed, opens it and starts MATS again if it ever crashes. When an upgrade of its own keeps MATS from starting, it takes that upgrade back. `npm run update` ([`scripts/update.mjs`](scripts/update.mjs)) gets the newest version from GitHub and writes over nothing of yours: no setting, no trade, no file you have changed or added.

The program has about 16,000 lines; version 2 had 95,000. [docs/removed-in-3.0.md](docs/removed-in-3.0.md) lists what was taken out, with the reason for each part.

## 17. Tests

`npm test` needs no account and no key: a small Hyperliquid and an AI are played by the tests ([`tests/`](tests/)). They cover the orders and their stops against a stand-in exchange, the books, the loss limits, the rules, a whole look, exam and training, upgrades with a real git, the report, the local server and the connections to AI. A test that needs a real order does not exist; use practice money for that.
