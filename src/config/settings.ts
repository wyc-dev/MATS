// ─── What the owner has chosen ───
// Practice or real money, the markets, the amounts and how often the team
// looks. Kept on this computer, so that a restart changes nothing.

import { existsSync, readFileSync } from 'node:fs';
import { createLogger } from '../observability/logger.ts';
import { savedLanguage, type Lang } from '../shared/languages.ts';
import { atomicWriteFileSafe } from '../utils/concurrency.ts';
import { dataPath } from './data-dir.ts';

const log = createLogger({ phase: 'settings' });

export type TradeMode = 'paper' | 'real';
export type RiskLevel = 'calm' | 'balanced' | 'bold';

export interface Choices {
  tradeMode: TradeMode;
  tradingMarkets: string[];
  /** The value of one trade, as a share of the account. The deposit behind it is this divided by the leverage. */
  positionSizePct: number;
  /** All deposits together, at most, as a share of the account. */
  maxPortionPct: number;
  leverage: number;
  /** One choice for the three amounts; missing when they were set by hand. */
  risk?: RiskLevel;
  /** Minutes between two looks. */
  cyclePeriodMinutes: number;
  /** The language the owner reads. */
  language: Lang;
  /** Write a report of every day, ready to be shown to others. */
  dailyReport: boolean;
  /** Newer AI models may take over, and MATS may change its own program, when the tests are passed. */
  autoUpgrade: boolean;
}

type Amounts = Pick<Choices, 'positionSizePct' | 'leverage' | 'maxPortionPct'>;

/**
 * No stop is further away than a twentieth of the price, so a wrong trade costs at most about 0.5, 1 or 1.5% of the
 * account. Played through thirteen months of prices without an AI, the deepest falls were 5, 9 and 14%; with half of
 * the account per trade the limit of 20% was reached (docs/track-record.md).
 */
export const RISK_LEVELS: Record<RiskLevel, Amounts> = {
  calm: { positionSizePct: 0.1, leverage: 2, maxPortionPct: 0.2 },
  balanced: { positionSizePct: 0.2, leverage: 3, maxPortionPct: 0.3 },
  bold: { positionSizePct: 0.3, leverage: 5, maxPortionPct: 0.5 },
};

export const MOST_MARKETS = 10;

const FIRST: Choices = { tradeMode: 'paper', tradingMarkets: [], ...RISK_LEVELS.balanced, risk: 'balanced', cyclePeriodMinutes: 5, language: 'en', dailyReport: false, autoUpgrade: false };

const between = (value: unknown, least: number, most: number, otherwise: number) => {
  const n = Number(value);
  return Number.isFinite(n) && value !== null && value !== undefined ? Math.max(least, Math.min(most, n)) : otherwise;
};
const names = (value: unknown): string[] =>
  Array.isArray(value) ? [...new Set(value.filter((s): s is string => typeof s === 'string' && s.length > 0 && s.length <= 50))].slice(0, MOST_MARKETS) : [];

/** An update may give a level other amounts. The owner's own stay as they are; they only lose the name of the level. */
function levelOf(value: unknown, amounts: Amounts): { risk?: RiskLevel } {
  if (typeof value !== 'string' || !(value in RISK_LEVELS)) return {};
  const risk = value as RiskLevel;
  return (Object.keys(amounts) as Array<keyof Amounts>).every((key) => amounts[key] === RISK_LEVELS[risk][key]) ? { risk } : {};
}

/** Whatever a file or an older version holds becomes something usable. */
function readChoices(saved: Record<string, unknown>): Choices {
  const amounts: Amounts = {
    positionSizePct: between(saved['positionSizePct'], 0.01, 1, FIRST.positionSizePct),
    leverage: Math.round(between(saved['leverage'], 1, 10, FIRST.leverage)),
    maxPortionPct: between(saved['maxPortionPct'], 0.1, 1, FIRST.maxPortionPct),
  };
  return {
    tradeMode: saved['tradeMode'] === 'real' ? 'real' : 'paper',
    tradingMarkets: names(saved['tradingMarkets']),
    ...amounts,
    ...levelOf(saved['risk'], amounts),
    cyclePeriodMinutes: Math.round(between(saved['cyclePeriodMinutes'], 1, 60, FIRST.cyclePeriodMinutes)),
    language: savedLanguage(saved['language']) ?? FIRST.language,
    dailyReport: saved['dailyReport'] === true,
    autoUpgrade: saved['autoUpgrade'] === true,
  };
}

export class Settings {
  private readonly file: string;
  private choices: Choices = FIRST;

  // The name of the file is older than this module; keeping it keeps the owner's settings.
  constructor(file = dataPath('evolution', 'market-agent-config.json')) {
    this.file = file;
    if (!existsSync(file)) return;
    try {
      this.choices = readChoices(JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>);
    } catch (err) {
      log.warn(`The saved settings could not be read, the usual ones are used: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  get(): Readonly<Choices> {
    return this.choices;
  }

  private change(change: Partial<Choices>): void {
    this.choices = readChoices({ ...this.choices, ...change });
    atomicWriteFileSafe(this.file, JSON.stringify(this.choices, null, 2));
  }

  setTradeMode(tradeMode: TradeMode): void {
    this.change({ tradeMode });
  }

  setMarkets(tradingMarkets: string[]): void {
    this.change({ tradingMarkets });
  }

  setRisk(risk: RiskLevel): void {
    this.change({ risk, ...RISK_LEVELS[risk] });
  }

  /** One trade is never larger than everything together. */
  setSize(pct: number): void {
    this.change({ risk: undefined, positionSizePct: Math.min(pct, this.choices.maxPortionPct) });
  }

  setMaxPortion(pct: number): void {
    const maxPortionPct = between(pct, 0.1, 1, this.choices.maxPortionPct);
    this.change({ risk: undefined, maxPortionPct, positionSizePct: Math.min(this.choices.positionSizePct, maxPortionPct) });
  }

  setLeverage(leverage: number): void {
    this.change({ risk: undefined, leverage });
  }

  setPeriod(cyclePeriodMinutes: number): void {
    this.change({ cyclePeriodMinutes });
  }

  setLanguage(language: Lang): void {
    if (language !== this.choices.language) this.change({ language });
  }

  setDailyReport(dailyReport: boolean): void {
    this.change({ dailyReport });
  }

  setAutoUpgrade(autoUpgrade: boolean): void {
    this.change({ autoUpgrade });
  }
}
