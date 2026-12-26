// ─── What the page may ask ───
// One line for every wish. Who may ask at all is decided in server.ts; what
// follows from a wish is done by the parts themselves.

import { saveEnvValues } from '../config/env-file.ts';
import { MOST_MARKETS, RISK_LEVELS, type RiskLevel, type TradeMode } from '../config/settings.ts';
import { candleCache, INTERVALS, type Interval } from '../data/candle-cache.ts';
import { getLLMRouter } from '../llm/index.ts';
import { MAX_NOTE_CHARS, MAX_NOTES, PlainWords } from '../llm/plain-words.ts';
import { handleProviderRoute } from '../llm/provider-routes.ts';
import { maskSecret } from '../llm/provider-store.ts';
import { findBrowser } from '../report/print.ts';
import type { ReportKind } from '../report/reports.ts';
import { LANGS, LANGUAGES, savedLanguage, type Lang } from '../shared/languages.ts';
import { Document, Refusal, type Routes, type ServerParts } from '../server.ts';
import { takeWords } from '../team/assistant.ts';
import { allAssignments, assign, modelFor, release } from '../team/models.ts';
import { MEMBERS, type Member } from '../team/types.ts';
import type { ActionResult } from '../trading/account-desk.ts';
import { isShuttingDown } from '../utils/shutdown.ts';
import type { Mats } from './mats.ts';

type Fields = Record<string, unknown>;

/** The owner often chooses several markets one after the other. */
const LOOK_AFTER_CHOICE_MS = 3_000;

const REPORT_KINDS: Record<ReportKind, string> = { html: 'text/html; charset=utf-8', pdf: 'application/pdf', png: 'image/png' };

const bad = (what: string) => new Refusal('bad_value', what);

function textIn(body: Fields, name: string, most = 200): string {
  const value = body[name];
  if (typeof value !== 'string' || !value.trim() || value.length > most) throw bad(`"${name}" is missing or too long`);
  return value.trim();
}
function numberIn(value: unknown, least: number, most: number): number {
  if (typeof value !== 'number' || !(value >= least && value <= most)) throw bad(`A number from ${least} to ${most} is needed`);
  return value;
}
function oneOf<T extends string>(value: unknown, words: readonly T[]): T {
  const word = words.find((w) => w === value);
  if (word === undefined) throw bad(`One of these is needed: ${words.join(', ')}`);
  return word;
}
/** A page from before an update still says `zh`. */
function languageIn(value: unknown): Lang {
  return savedLanguage(value) ?? oneOf(value, LANGS);
}
function yesOrNo(value: unknown): boolean {
  if (typeof value !== 'boolean') throw bad('true or false is needed');
  return value;
}

/** An answer of the account desk: a refusal becomes an error with its own word. */
function settled<T>(result: ActionResult<T>): T {
  if (!result.success) throw new Refusal(result.code, result.error);
  return result;
}

const CHOICES: Record<string, (mats: Mats, value: unknown) => void> = {
  risk: ({ settings }, value) => settings.setRisk(oneOf(value, Object.keys(RISK_LEVELS) as RiskLevel[])),
  positionSizePct: ({ settings }, value) => settings.setSize(numberIn(value, 0.01, 0.5)),
  maxPortionPct: ({ settings }, value) => settings.setMaxPortion(numberIn(value, 0.1, 1)),
  leverage: ({ settings }, value) => settings.setLeverage(numberIn(value, 1, 10)),
  cyclePeriodMinutes: ({ settings, trader }, value) => {
    settings.setPeriod(numberIn(value, 1, 60));
    trader.restartClock();
  },
  language: ({ settings }, value) => settings.setLanguage(languageIn(value)),
  dailyReport: ({ settings, reports }, value) => {
    settings.setDailyReport(yesOrNo(value));
    void reports.catchUp();
  },
  autoUpgrade: ({ settings }, value) => settings.setAutoUpgrade(yesOrNo(value)),
};

export function routesOf(mats: Mats, turnOff: () => void): Pick<ServerParts, 'routes' | 'others'> {
  const { settings, run, books, real, trades, trader, guard, account, markets, desk, rules, school, upgrades, telegram, reports, tell } = mats;
  const plainWords = new PlainWords((request) => getLLMRouter().chat(request));
  let lookLater: NodeJS.Timeout | undefined;

  const useMoney = async (mode: TradeMode) => {
    if (mode === trades.kind) return;
    if (mode === 'real' && account.get().state !== 'ready') throw new Refusal('needs_account', 'Hyperliquid has to accept the connected account first', 409);
    const changed = await real.betweenOrders(() => {
      if (trades.running().length > 0) return false;
      if (mode === 'real') guard.begin();
      settings.setTradeMode(mode);
      return true;
    });
    if (!changed) throw new Refusal('open_trades', 'Close the open trades first', 409);
    real.engine?.clearCaches();
    mats.followAccount();
    if (mode === 'real') await trader.readAccount();
    tell();
    trader.lookSoon(false);
  };

  const telegramView = () => ({ ...telegram.getSettings(), token: maskSecret(process.env['TELEGRAM_BOT_API']) ?? '' });

  const routes: Routes = {
    'GET /api/status': () => mats.view(),
    'GET /api/trades': () => ({ trades: books.closedTrades(trades.kind) }),

    // ─── Running ───
    'POST /api/start': ({ body }) => {
      if (body['language'] !== undefined) CHOICES['language']!(mats, body['language']);
      if (!run.paused) return;
      // Whoever starts again after a loss limit goes on on purpose: what was lost before no longer counts.
      if (trader.lossStop() === 'fall') trades.kind === 'real' ? guard.begin() : books.clearLosses();
      run.start();
      tell();
      trader.lookSoon(true);
    },
    'POST /api/pause': () => {
      run.pause();
      tell();
    },
    'POST /api/look': () => {
      if (isShuttingDown()) throw new Refusal('shutting_down', '', 409);
      if (run.paused) throw new Refusal('paused', '', 409);
      if (trader.lookingSince !== null) throw new Refusal('busy', '', 409);
      trader.lookSoon(true);
    },
    // The page gets its answer first.
    'POST /api/shutdown': () => void setTimeout(turnOff, 100),

    // ─── Choices ───
    'POST /api/settings': ({ body }) => {
      const wanted = Object.entries(body);
      const unknown = wanted.find(([name]) => !Object.hasOwn(CHOICES, name));
      if (unknown || wanted.length === 0) throw bad(`There is no setting "${unknown?.[0] ?? ''}"`);
      for (const [name, value] of wanted) CHOICES[name]!(mats, value);
      tell();
    },
    'POST /api/trade-mode': ({ body }) => useMoney(oneOf(body['mode'], ['paper', 'real'])),
    'GET /api/markets': async () => ({ markets: await markets.all() }),
    'POST /api/markets': async ({ body }) => {
      const wanted = body['markets'];
      if (!Array.isArray(wanted) || wanted.length > MOST_MARKETS) throw bad(`A list of at most ${MOST_MARKETS} markets is needed`);
      await markets.all();
      const found = wanted.flatMap((name) => (typeof name === 'string' ? (markets.find(name)?.symbol ?? []) : []));
      // A market that has just been closed for good may still be on the owner's list.
      if (wanted.length > 0 && found.length === 0) throw bad('None of these markets can be traded');
      settings.setMarkets(found);
      tell();
      clearTimeout(lookLater);
      lookLater = setTimeout(() => trader.lookSoon(false), LOOK_AFTER_CHOICE_MS);
    },
    'GET /api/candles': async ({ query }) => {
      const symbol = query.get('symbol') ?? '';
      const interval = oneOf(query.get('interval'), Object.keys(INTERVALS) as Interval[]);
      await markets.all();
      if (!markets.find(symbol)) throw bad('This market is not known');
      const bars = await candleCache.getCandles(symbol, interval, 200);
      if (!bars) throw new Refusal('no_data', 'Hyperliquid did not answer', 502);
      return { candles: bars.slice(-200).map(({ t, o, h, l, c }) => ({ time: Math.floor(t / 1000), open: o, high: h, low: l, close: c })) };
    },

    // ─── Trades ───
    'POST /api/trades/close': async ({ body }) => {
      if (!(await trades.close(textIn(body, 'symbol'), 'manual'))) throw new Refusal('not_closed', 'It is still open', 409);
    },
    'POST /api/trades/close-all': async () => {
      let closed = 0;
      for (const { symbol } of trades.running()) if (await trades.close(symbol, 'manual')) closed++;
      if (trades.running().length > 0) throw new Refusal('not_closed', `${closed} closed, ${trades.running().length} still open`, 409);
      return { closed };
    },
    'POST /api/trades/delete': ({ body }) => {
      if (!books.forget(textIn(body, 'id'))) throw new Refusal('not_found', 'There is no such trade', 404);
      mats.changed();
    },
    'POST /api/start-over': () => {
      books.startOver();
      desk.startOver();
      mats.changed();
    },

    // ─── The daily reports ───
    'GET /api/reports': async () => ({ days: await reports.days(), canPrint: findBrowser() !== null }),
    'GET /api/report': async ({ query }) => {
      const kind = oneOf(query.get('as') ?? 'html', Object.keys(REPORT_KINDS) as ReportKind[]);
      const report = await reports.of(query.get('day') ?? '');
      if (!report) throw new Refusal('no_report', 'Nothing is known about this day', 404);
      const language = languageIn(query.get('language') ?? settings.get().language);
      const file = await reports.file(report, kind, language, oneOf(query.get('look') ?? 'dark', ['dark', 'light']));
      if (file === null) throw new Refusal('cannot_print', 'No browser on this computer could print it', 501);
      return new Document(REPORT_KINDS[kind], file, kind === 'html' ? undefined : reports.nameOf(report, kind));
    },

    // ─── The owner's rules ───
    'POST /api/rules': async ({ body }) => {
      const words = textIn(body, 'words', 4_000);
      const { language, tradingMarkets: chosen } = settings.get();
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const taken = await takeWords(words, rules.get(), { language: LANGUAGES[language].forAi, zone, chosen }, mats.askAssistant).catch((err: unknown) => {
        throw new Refusal('ai_failed', err instanceof Error ? err.message : String(err), 502);
      });
      rules.set(taken.rules, taken.reply);
      tell();
      return { reply: taken.reply };
    },
    'POST /api/rules/remove': ({ body }) => {
      const text = textIn(body, 'text', 400);
      rules.set(rules.get().filter((r) => r.text !== text), '');
      tell();
    },
    'POST /api/plain-words': async ({ body }) => {
      const notes = body['notes'];
      if (!Array.isArray(notes) || notes.length === 0 || notes.length > MAX_NOTES || !notes.every((n) => typeof n === 'string' && n.trim() && n.length <= MAX_NOTE_CHARS)) throw bad('Notes are needed');
      const explained = await plainWords.explain(notes as string[], languageIn(body['language']), modelFor('terminal_agent')).catch((err: unknown) => {
        throw new Refusal('ai_failed', err instanceof Error ? err.message : String(err), 502);
      });
      return { notes: explained };
    },

    // ─── The agents ───
    'GET /api/models': () => ({ assignments: allAssignments() }),
    'POST /api/models/assign': ({ body }) => {
      if (!assign(String(body['role']), body['provider'], body['model'])) throw bad('No such agent or model');
      tell();
    },
    'POST /api/models/reset': ({ body }) => {
      release(textIn(body, 'role'));
      tell();
    },
    'POST /api/agents/exam': ({ body }) => {
      if (run.paused) throw new Refusal('paused', '', 409);
      school.examine(oneOf<Member>(body['role'], MEMBERS));
      tell();
    },
    'POST /api/agents/back': ({ body }) => {
      if (!desk.fit.goBack(oneOf<Member>(body['role'], MEMBERS), Number(body['version']))) throw bad('There is no such version');
      tell();
    },

    // ─── Upgrades ───
    'POST /api/upgrades/look': () => {
      if (run.paused) throw new Refusal('paused', '', 409);
      upgrades.lookNow();
    },
    'POST /api/upgrades/accept': ({ body }) => {
      if (run.paused) throw new Refusal('paused', '', 409);
      if (!upgrades.accept(numberIn(body['id'], 1, 1e9))) throw new Refusal('busy', '', 409);
    },
    'POST /api/upgrades/back': async ({ body }) => {
      if (!(await upgrades.back(numberIn(body['id'], 1, 1e9)))) throw new Refusal('not_back', 'It could not be taken back', 409);
    },

    // ─── The account ───
    'GET /api/account': () => ({ account: account.get() }),
    'POST /api/account': async ({ body }) => settled(await account.connect(textIn(body, 'privateKey', 300))),
    'POST /api/account/wallet': async ({ body }) => settled(await account.beginWallet(textIn(body, 'address'), textIn(body, 'chainId'))),
    'POST /api/account/wallet/finish': async ({ body }) => settled(await account.finishWallet(textIn(body, 'signature', 400))),
    'POST /api/account/remove': async () => settled(await account.remove()),

    // ─── Telegram ───
    'GET /api/telegram': telegramView,
    'POST /api/telegram': ({ body }) => {
      const { token, ...change } = body;
      if (token !== undefined) {
        if (typeof token !== 'string') throw bad('The token is a text');
        try {
          saveEnvValues({ TELEGRAM_BOT_API: token });
        } catch (err) {
          throw bad(err instanceof Error ? err.message : String(err));
        }
      }
      telegram.updateSettings(change);
      return telegramView();
    },
    'POST /api/telegram/find': async () => {
      const chatId = await telegram.discoverChatId();
      if (!chatId) throw new Refusal('not_found', 'The bot has not been written to in a group yet', 404);
      telegram.updateSettings({ chatId });
      return telegramView();
    },
  };

  const others: ServerParts['others'] = async (method, pathname, { query, body }) => {
    const reply = await handleProviderRoute(method, pathname, query, body);
    if (reply?.status === 200 && method === 'POST') tell();
    return reply;
  };

  return { routes, others };
}
