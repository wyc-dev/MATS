<p><picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/banner-phone-dark.webp">
  <source media="(max-width: 600px)" srcset="docs/images/banner-phone-light.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/banner-dark.webp">
  <img src="docs/images/banner-light.webp" width="100%" alt="MATS, Multi Agent Trading System. Nine AI agents. One trading desk. Yours. Open source. On your own computer. With the AI you already have.">
</picture></p>

Day and night, nine AI agents study crypto, shares, indices and commodities on [Hyperliquid](https://hyperliquid.xyz), question each other, and trade when they see a good chance. The desk runs on your own computer, with the Google, ChatGPT or Claude account you already have, or with Ollama. It begins with $1,000 of practice money. Real money is a switch you turn when you are ready.

## 33 days in public

<p><picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/record-phone-dark.webp">
  <source media="(max-width: 600px)" srcset="docs/images/record-phone-light.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/record-dark.webp">
  <img src="docs/images/record-light.webp" width="100%" alt="The daily results of a real account from 8 August to 11 September 2026, added up: +21.35 %. 22 of 33 days ended higher. The deepest fall on the way was 4.79 %. Before exchange fees.">
</picture></p>

In August and September 2026 version 2 of MATS traded a real account around the clock, and we published every day on [LinkedIn](https://www.linkedin.com/company/mats-trading/): **+21.35 %**, 22 of 33 days up, the deepest fall 4.79 %, before exchange fees. [See all the days](docs/track-record.md), the bad ones too.

Version 3 is built on what those days taught us: every agent brings something nobody else has, nothing is bought in a falling market or sold in a rising one, and fees count in every decision.

## Start

**Mac or Linux.** Open Terminal, paste these two lines and press Enter:

```bash
curl -L https://github.com/wyc-dev/MATS/archive/MATS_Backend.tar.gz | tar xz
./MATS-MATS_Backend/start.command
```

**Windows.** [Download MATS](https://github.com/wyc-dev/MATS/archive/refs/heads/MATS_Backend.zip), unzip it and double-click `start.bat`.

The first start takes a minute or two and opens the dashboard in your browser. Then it is three steps: **connect an AI, choose your markets, press Start.** If [Node.js](https://nodejs.org) 22 or newer is missing, a free program, its download page opens first.

**In your language:** English, 繁體中文, 简体中文, 日本語, 한국어, Tiếng Việt, Bahasa Indonesia, ไทย, Español, Português. Choose at the top right.

<p><picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/start-phone-dark.webp">
  <source media="(max-width: 600px)" srcset="docs/images/start-phone-light.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/start-dark.webp">
  <img src="docs/images/start-light.webp" width="100%" alt="The first page: Google AI is connected, Bitcoin, the 500 large US companies, Nvidia and Micron are chosen, and the Start button is ready. You begin with $1,000 of practice money.">
</picture></p>

Next time, double-click `start.command` or `start.bat` in the folder `MATS-MATS_Backend`. To update, turn MATS off and paste the two lines again: your settings and trades stay.

## The team

<p><picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/team-phone-dark.webp">
  <source media="(max-width: 600px)" srcset="docs/images/team-phone-light.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/team-dark.webp">
  <img src="docs/images/team-light.webp" width="100%" alt="1. Market watch measures every market. When nothing has happened, it asks nobody. 2. Price trend, 3. Money flow, 4. Odds and mood and 5. News each study their own figures. 6. Risk check asks whether the open trades are still right. 7. The Leader reads every word of the others and decides: buy, sell, close or wait. 8. The Doubter looks for the strongest reason against the plan, and can stop it. Fixed rules check cost, size and limits, then the order goes out with its stop-loss. Four hours later the real price marks every opinion; whoever was right counts for more next time. 9. The Assistant turns your words into rules, reviews every trade, and prepares upgrades of the team.">
</picture></p>

- **Nine jobs, no copies.** Every agent has figures the others do not see, and every one reads [the same page](TEAM.md) about who does what.
- **No question is wasted.** Code does the arithmetic. Your AI is asked only when something has happened and its answer can change something: seven questions a look at most, none in a quiet hour.
- **You are the owner.** Tell the Assistant "no trades at the weekend" or "never sell gold", and it becomes a rule the whole desk obeys.

With practice money: eight markets, one trade, and its reason in plain words. In the seven others the team waits.

<p><picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/app-phone-dark.webp">
  <source media="(max-width: 600px)" srcset="docs/images/app-phone-light.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/app-dark.webp">
  <img src="docs/images/app-light.webp" width="100%" alt="The running dashboard on 26 December 2026, with practice money. The team has just sold Solana, with a stop-loss and a target: the price is falling, the last 30 and 90 days point down as well, and the probable move is 5.5 times what the trade costs. It also says what speaks against the trade, and at which price it would be wrong. In the seven other markets it waits.">
</picture></p>

## It keeps getting better

AI models improve every month, and the desk improves with them.

1. **Every opinion is marked** against the real price four hours later. Whoever is right gets a louder voice; whoever is wrong sits out.
2. **Every agent trains for the AI you use.** GPT, Claude, Gemini and DeepSeek each read the same question a little differently. So each agent takes an exam with your model, writes itself notes about its mistakes, and adjusts its own limits until it reads the figures right, keeps the rules and makes nothing up.
3. **A newer model takes over by itself**, once it has passed the exam of every agent it will work for.
4. **MATS upgrades its own program.** Your AI proposes an improvement, and MATS builds it on a branch of its own. It has to pass every test, and an exam against the version of today. Then it is merged, on trial, and taken back by itself if it does worse.

Steps 3 and 4 begin when you switch on **Automatic upgrades**. They can never touch orders, stop-losses, loss limits or your keys. [How it all works](ARCHITECTURE.md#9-how-the-team-learns-and-adjusts-itself).

## A report for every day

Switch on **Daily report** in the settings, and every morning the day before is waiting for you as a PDF, in your language and made to be shared: the result after all fees, the line of the day, every trade with its reason and what was learned from it. In percent only, so nobody sees how much you have.

## Your money stays yours

- **It never leaves Hyperliquid.** Your wallet signs once and gives MATS a permission that can trade but not withdraw.
- **Every trade has its stop-loss at the exchange.** It works while your computer is off.
- **Trades you open yourself are never touched.**
- **The desk stops itself:** nothing new after losing 5 % within a day, a full pause after falling 20 % from its best moment.
- Trading can lose money, and borrowed money makes losses larger. Use only what you can afford to lose.

## Good to know

- MATS works while your computer is awake.
- Hyperliquid charges between 0.009 % and 0.09 % of the amount for every order. The dashboard shows the fees of each market.
- Your keys and your history stay on your computer. The AI you choose sees prices and your open trades, never your keys. It answers questions and nothing else: MATS asks it without its tools, so it opens no file and runs no command.
- MATS runs on macOS, where we use and test it. The start files for Windows and Linux and the Docker file have not been tried on a real machine yet; tell us how it goes.

## For developers

```bash
npm run dev        # with reload, dashboard on http://localhost:5173
npm test           # needs no account and no key
npm run typecheck
npm run update     # the newest version from GitHub
```

[ARCHITECTURE.md](ARCHITECTURE.md) ([繁體中文](ARCHITECTURE_zh.md)) explains every part, [CHANGELOG.md](CHANGELOG.md) what is new, and [What version 3 removed](docs/removed-in-3.0.md) why the program is a sixth of its former size. MATS needs no settings file; [.env.example](.env.example) lists what can be set.

Rather not run it yourself? The hosted MATS is at [app.mats.trading](https://app.mats.trading).

[Apache 2.0](LICENSE). MATS is software, not investment advice.
