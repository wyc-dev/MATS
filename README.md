<p><picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/banner-phone-dark.webp">
  <source media="(max-width: 600px)" srcset="docs/images/banner-phone-light.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/banner-dark.webp">
  <img src="docs/images/banner-light.webp" width="100%" alt="MATS, Multi Agent Trading System. An AI trading team on your own computer. Open source. Starts with practice money. No promise of profit.">
</picture></p>

MATS trades cryptocurrencies, shares, indices and commodities on [Hyperliquid](https://hyperliquid.xyz) for you. It runs on your own computer and begins with $1,000 of practice money. Real money is a later choice, and yours.

<p><picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/app-phone-dark.webp">
  <source media="(max-width: 600px)" srcset="docs/images/app-phone-light.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/app-dark.webp">
  <img src="docs/images/app-light.webp" width="100%" alt="The dashboard after a real look at Bitcoin, the S&P 500 and Nvidia with practice money: the AI decided to wait, and says why in plain words.">
</picture></p>

## Start

**Mac or Linux.** Open Terminal, paste these two lines and press Enter:

```bash
curl -L https://github.com/wyc-dev/MATS/archive/MATS_Backend.tar.gz | tar xz
./MATS-MATS_Backend/start.command
```

**Windows.** [Download MATS](https://github.com/wyc-dev/MATS/archive/refs/heads/MATS_Backend.zip), unzip it and double-click `start.bat`.

MATS needs [Node.js](https://nodejs.org) 22 or newer, a free program. If it is missing, its download page opens. The first start takes a minute or two, then the dashboard opens in your browser and asks how you want to trade.

Next time, double-click `start.command` (Mac) or `start.bat` in the folder `MATS-MATS_Backend`. To update MATS, turn it off and paste the two lines again: your settings and trades stay.

## Two ways to trade

| | Slow and steady | AI team |
|:--|:--|:--|
| What it does | Follows the long trend of the S&P 500 and bitcoin, about one trade a month | Studies the markets every few minutes and makes short trades |
| What it needs | Nothing | Your Google, ChatGPT or Claude account, an API key, or a free model on your own computer |
| What the AI costs | Nothing | About 20 questions a look, from your account's quota |
| Does it earn money? | It did on past prices, with setbacks | **Not proven** |

## What is proven, and what is not

Nobody can promise a profit. This is all the evidence there is.

**Slow and steady**, played through the prices of 2008 to 2026, after fees and funding, with about 5% of the account at risk in a trade:

| | A year, on average | Largest fall | Years with a loss |
|:--|--:|--:|--:|
| S&P 500 and bitcoin | +15.6% | −22% | 5 of 19 |
| S&P 500 alone | +3.0% | −10% | 7 of 19 |
| Gold alone, left out after this result | −0.6% | −48% | 11 of 19 |

These figures flatter. Bitcoin was chosen by people who knew that it had risen, and a single year, 2017, brought 121%. On Hyperliquid the S&P 500 is younger than a year, so for now MATS judges it by the last month and quarter alone. `npm run history` works everything out again on your computer.

**The AI team** was tested on 48 past situations of November and December 2026 with its present instructions. It made nine trades, won two and lost money overall. The [full record](docs/prompt-evolution-log.md) shows every attempt, also the failed ones. Let it practise.

## How the AI team decides

<p><picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/flow-phone-dark.webp">
  <source media="(max-width: 600px)" srcset="docs/images/flow-phone-light.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/flow-dark.webp">
  <img src="docs/images/flow-light.webp" width="100%" alt="The AI gives its opinion: 1. Four analysts study the price trend, the money flow, the odds and the news. 2. A doubter and a risk checker look for reasons not to trade. 3. The leader says buy, sell, close or wait. Fixed code has the last word: 4. Fees, size, stop-loss and loss limits are checked; one no and nothing is sent. 5. The order goes to Hyperliquid with its stop-loss.">
</picture></p>

## Your money

- **It stays at Hyperliquid.** Your wallet signs once and gives MATS a permission that can trade but never withdraw. It ends by itself after about six months.
- **Every real trade of MATS has a stop-loss at the exchange**, which also works while your computer is off. If the exchange refuses it, MATS closes the trade again.
- **Trades you open yourself stay yours.** MATS never touches them and stays out of those markets.
- **It stops itself.** After losing 5% within 24 hours MATS opens nothing new. After a fall of 20% from its best moment it pauses.
- **It can still go wrong.** In a fast market a stop-loss is filled at a worse price, and borrowed money makes losses larger. Only use money you can afford to lose.

## Good to know

- MATS only works while your computer is awake.
- Hyperliquid charges between 0.009% and 0.09% of the amount for every order. The dashboard shows the fees of each market.
- Your keys and your history stay in the folder of MATS on your computer. The AI you choose is told the prices and your open trades, never your keys.
- MATS is tested on macOS. Windows, Linux and Docker are prepared, but nobody has tried them yet.

## For developers

```bash
npm run dev        # with reload, dashboard on http://localhost:5173
npm test           # needs no account and no key
npm run typecheck
```

MATS needs no settings file; [.env.example](.env.example) lists what can be set. [ARCHITECTURE.md](ARCHITECTURE.md) and [CHANGELOG.md](CHANGELOG.md) hold the details, partly in Cantonese.

Rather not run it yourself? The hosted MATS is at [app.mats.trading](https://app.mats.trading).

[Apache 2.0](LICENSE). MATS is software, not investment advice.
