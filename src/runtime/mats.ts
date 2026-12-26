// ─── MATS, put together ───
// Every part is made once, here, and handed to those who need it. Nothing in
// this file decides anything:
//
//   the team            src/team      who thinks, and how it learns
//   the orders          src/trading   practice and real money, stops, limits
//   the data            src/data      Hyperliquid, news
//   the round           trader.ts     what happens every few minutes
//   the daily report    src/report    a finished day as a page
//   its own growth      src/upgrade   newer AI models, and changes to its own program
//   the page            routes.ts     what it may ask, live-data.ts what it shows

import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config/index.ts';
import { Settings, type Language, type TradeMode } from '../config/settings.ts';
import { candleCache } from '../data/candle-cache.ts';
import { LiveFeed } from '../data/live-feed.ts';
import { askHyperliquid, markets as everyMarket, type Markets } from '../data/markets.ts';
import { coinMood, newsAbout, worldNews } from '../data/news.ts';
import { getLLMRouter } from '../llm/index.ts';
import { PLAIN_LANGUAGES } from '../llm/plain-words.ts';
import { createLogger } from '../observability/logger.ts';
import { Reports } from '../report/reports.ts';
import { askAssistant, askAuthor, askMember } from '../team/ask.ts';
import type { AskAssistant } from '../team/assistant.ts';
import { Desk, type Sources } from '../team/desk.ts';
import { editionFor, handbook } from '../team/handbook.ts';
import { allAssignments, assignmentOf, replaceModel } from '../team/models.ts';
import { OwnerRules } from '../team/owner-rules.ts';
import { Reviews } from '../team/reviews.ts';
import { School } from '../team/school.ts';
import type { Answer, Question } from '../team/team.ts';
import type { Member } from '../team/types.ts';
import { AccountDesk } from '../trading/account-desk.ts';
import { depositOf } from '../trading/amounts.ts';
import { Books } from '../trading/books.ts';
import { PracticeTrades } from '../trading/practice-trades.ts';
import { readWorth, RealMoneyGuard } from '../trading/real-money-guard.ts';
import { RealTrades, type Account } from '../trading/real-trades.ts';
import { loadBooks, saveBooks } from '../trading/saved-books.ts';
import type { Position, TradeRecord } from '../trading/types.ts';
import type { AskAuthor } from '../upgrade/improve.ts';
import type { Shop } from '../upgrade/newer.ts';
import { Upgrades } from '../upgrade/upgrades.ts';
import { Workshop } from '../upgrade/workshop.ts';
import { EXIT_AGAIN, gracefulShutdown } from '../utils/shutdown.ts';
import { liveData, type LiveData } from './live-data.ts';
import { RunState } from './run-state.ts';
import { Telegram } from './telegram.ts';
import { Trader } from './trader.ts';
import { Trades } from './trades.ts';

const log = createLogger({ phase: 'mats' });

/** The message about a closed trade waits so long for its review. */
const REVIEW_PATIENCE_MS = 90_000;
/** After an execution the exchange needs a moment until its lists show it. */
const AFTER_FILL_MS = 2_000;

/** Everything outside of this program; the tests play it. */
export interface Outside {
  markets: Markets;
  sources: Omit<Sources, 'markets'>;
  askMember(question: Question): Promise<Answer>;
  askAssistant: AskAssistant;
  askAuthor: AskAuthor;
  modelOf(member: Member): string;
  shop: Shop;
  /** The folder of the program, and what happens when it has changed itself. */
  program: { root: string; again(why: string): void };
  account: Account;
}

const theRealOne = (): Outside => ({
  markets: everyMarket,
  sources: {
    ask: askHyperliquid,
    minutes: (symbol) => candleCache.getCandles(symbol, '5m', 36),
    news: newsAbout,
    worldNews,
    mood: coinMood,
  },
  askMember,
  askAssistant,
  askAuthor,
  modelOf: (member) => {
    const { provider, model } = assignmentOf(member);
    return `${provider}/${model}`;
  },
  shop: {
    inUse: allAssignments,
    offered: async (provider) => (await getLLMRouter().listModelsFor(provider)).map((m) => m.id),
    instead: (provider, model) => getLLMRouter().insteadOf(provider, model),
    replace: replaceModel,
  },
  program: { root: fileURLToPath(new URL('../..', import.meta.url)), again: (why) => void gracefulShutdown(why, EXIT_AGAIN) },
  account: { walletAddress: config.realTrading.hyperliquidWalletAddress, privateKey: config.realTrading.hyperliquidPrivateKey },
});

export class Mats {
  readonly markets: Markets;
  readonly settings: Settings;
  readonly run: RunState;
  readonly books: Books;
  readonly real: RealTrades;
  readonly trades: Trades;
  readonly guard: RealMoneyGuard;
  readonly account: AccountDesk;
  readonly desk: Desk;
  readonly school: School;
  readonly upgrades: Upgrades;
  readonly rules: OwnerRules;
  readonly reviews: Reviews;
  readonly reports: Reports;
  readonly telegram: Telegram;
  readonly feed: LiveFeed;
  readonly trader: Trader;
  readonly askAssistant: AskAssistant;
  /** The page should see something new. */
  readonly tell: () => void;
  private readonly booksFile: string;
  private afterFill: NodeJS.Timeout | null = null;

  constructor(folder: string, tell: () => void, outside: Outside = theRealOne()) {
    mkdirSync(folder, { recursive: true });
    const file = (name: string) => join(folder, name);
    this.tell = tell;
    this.markets = outside.markets;
    this.askAssistant = outside.askAssistant;
    this.settings = new Settings(file('market-agent-config.json'));
    this.run = new RunState(folder, this.settings.get().tradingMarkets.length > 0);
    this.rules = new OwnerRules(file('root-command-prompt.json'));
    this.telegram = new Telegram(file('tg-signal-settings.json'));
    const ask = async (question: Question): Promise<Answer> => {
      try {
        const answer = await outside.askMember(question);
        if (!question.as) this.upgrades.asked(null);
        return answer;
      } catch (err) {
        if (!question.as) this.upgrades.asked(err instanceof Error ? err.message : String(err));
        throw err;
      }
    };
    this.desk = new Desk(folder, { ...outside.sources, markets: this.markets }, ask, outside.modelOf, (member) => editionFor(handbook(), member));

    this.booksFile = file('portfolio-state.json');
    this.books = new Books(loadBooks(this.booksFile), { gap: (symbol) => this.markets.find(symbol)?.spreadPct ?? 0, held: (trade, until) => this.paidForHolding(trade, until) });
    this.books.onClosed((trade) => this.closed(trade));
    this.guard = new RealMoneyGuard(file('real-money.json'), config.limits);
    const choices = () => this.settings.get();
    this.real = new RealTrades(this.books, choices, outside.account, this.guard);
    if (choices().tradeMode === 'real' && !this.real.engine) {
      log.warn('Real money was on, but there is no key for the account any more: MATS goes back to practice money.');
      this.settings.setTradeMode('paper');
    }
    this.account = new AccountDesk(this.real);

    this.feed = new LiveFeed({
      price: (symbol, price) => {
        this.books.price(symbol, price);
        if (this.books.fits(symbol, price)) void this.real.watch(symbol, price);
      },
      fill: () => this.somethingFilled(),
    });
    const livePrice = (symbol: string) => {
      const price = this.feed.priceOf(symbol);
      return price !== null && this.books.fits(symbol, price) ? price : null;
    };
    this.trades = new Trades(this.books, this.real, new PracticeTrades(this.books, choices), livePrice);

    this.reports = new Reports(join(dirname(folder), 'reports'), {
      choices,
      closed: (mode) => this.books.closedTrades(mode),
      open: (mode) => this.books.openTrades(mode),
      worthAt: (mode) => this.worthAt(mode),
    });
    const language = () => this.languageName(choices().language);
    this.reviews = new Reviews(this.books, outside.askAssistant, language, () => this.changed());
    const free = () => this.trader.free();
    this.school = new School(outside.askMember, this.desk.fit, this.desk.scoreboard, free, tell);
    this.upgrades = new Upgrades(file('upgrades.json'), {
      fit: this.desk.fit,
      scoreboard: this.desk.scoreboard,
      shop: outside.shop,
      workshop: new Workshop(outside.program.root, join(dirname(folder), 'upgrade')),
      askMember: outside.askMember,
      askAuthor: outside.askAuthor,
      free,
      allowed: () => choices().autoUpgrade,
      language,
      again: outside.program.again,
      tell,
    });
    this.trader = new Trader({
      settings: this.settings,
      run: this.run,
      trades: this.trades,
      guard: this.guard,
      markets: this.markets,
      feed: this.feed,
      desk: this.desk,
      school: this.school,
      rules: this.rules,
      reviews: this.reviews,
      upgrades: this.upgrades,
      opened: (trade) => this.telegram.opened(trade, choices().language),
      changed: () => this.changed(),
      tell,
    });
  }

  start(): void {
    this.followAccount();
    this.feed.start();
    this.feed.watch(this.trades.running().map((t) => this.markets.officialName(t.symbol)));
    this.trader.start();
    this.reports.start();
    void this.upgrades.start();
  }

  /** An order on its way still gets its answer and its stop. */
  async stop(): Promise<void> {
    this.trader.stop();
    this.reports.stop();
    this.feed.stop();
    if (this.afterFill) clearTimeout(this.afterFill);
    await this.real.betweenOrders(() => undefined);
    saveBooks(this.books, this.booksFile);
  }

  view(): LiveData {
    return liveData(this);
  }

  /** As it is told to an AI. */
  languageName(language: Language): string {
    return PLAIN_LANGUAGES[language];
  }

  /** The books have changed. */
  changed(): void {
    saveBooks(this.books, this.booksFile);
    this.tell();
  }

  /** The executions of the real account are only of interest while MATS trades with it. */
  followAccount(): void {
    this.feed.follow(this.trades.kind === 'real' ? this.real.getHyperliquidAccount().walletAddress : null);
  }

  /** The hourly payments between buyers and sellers, for the time a trade was open. */
  private paidForHolding(trade: Position, until: number): number {
    const payments = this.desk.history.payments(this.markets.officialName(trade.symbol));
    const rate = payments.filter((p) => p.at > trade.openedAt && p.at <= until).reduce((sum, p) => sum + p.rate, 0);
    return (trade.side === 'buy' ? 1 : -1) * rate * trade.quantity * trade.averageEntryPrice;
  }

  /** What the account was worth at a moment. For practice money the books know it exactly. */
  private async worthAt(mode: TradeMode): Promise<(at: number) => number | null> {
    const { walletAddress } = this.real.getHyperliquidAccount();
    const told = mode === 'real' && walletAddress ? await readWorth(walletAddress) : null;
    if (told) return told;
    const { balance } = this.books.account();
    const now = mode === 'real' ? (this.real.lastBalance?.total ?? 0) : balance + this.books.openTrades('paper').reduce((sum, t) => sum + depositOf(t) + (t.entryFee ?? 0), 0);
    const closed = this.books.closedTrades(mode);
    return (at) => {
      const then = now - closed.filter((t) => t.closedAt >= at).reduce((sum, t) => sum + t.pnl, 0);
      return then > 0 ? then : null;
    };
  }

  private closed(trade: TradeRecord): void {
    this.changed();
    const { language } = this.settings.get();
    // While MATS is paused no AI is asked; the review follows after the next Start.
    const review = this.run.paused ? null : this.reviews.of(trade);
    const patience = new Promise<null>((resolve) => setTimeout(() => resolve(null), REVIEW_PATIENCE_MS).unref());
    void Promise.race([review, patience]).then((text) => this.telegram.closed(trade, text, language));
  }

  /** A stop, a target or an order was filled on the exchange. */
  private somethingFilled(): void {
    if (this.afterFill) clearTimeout(this.afterFill);
    this.afterFill = setTimeout(() => {
      this.real.engine?.clearCaches();
      void this.real
        .sync()
        .then(() => this.trader.readAccount())
        .then(() => this.changed());
    }, AFTER_FILL_MS);
  }
}
