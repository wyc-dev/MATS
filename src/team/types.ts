// ─── Words the team shares ───

import type { AiFailure } from '../llm/provider-health.ts';
import type { Quiet } from './quiet.ts';

/** What a market is doing now, measured from its hourly prices. */
export type Condition = 'rising' | 'falling' | 'sideways' | 'stormy';

export type Side = 'buy' | 'sell';

/** Where somebody expects the price to be four hours later. */
export type View = 'up' | 'down' | 'none';

export const ANALYSTS = ['fractal_momentum_sentinel', 'onchain_whisperer', 'rbc_sentiment_analyst', 'news_reporter'] as const;
export type Analyst = (typeof ANALYSTS)[number];
/** The seven who ask an AI in a look, in the order in which they speak. */
export const MEMBERS = [...ANALYSTS, 'independent_risk_auditor', 'meta_agent', 'skeptics'] as const;
export type Member = (typeof MEMBERS)[number];

export interface Opinion {
  symbol: string;
  view: View;
  /** 0 to 1. */
  strength: number;
  why: string;
  wrongIf: string;
  /** Given by the program: the figures of this member are the usual ones here. */
  quiet?: Quiet;
}

/** What came of one question. */
export interface Heard {
  failure?: AiFailure;
  /** The provider's own words about it. */
  detail?: string;
  model: string | null;
  latencyMs: number;
}
