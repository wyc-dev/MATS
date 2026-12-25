// ─── Root Command Prompt Rule Evaluator ───
// Pure deterministic checks for Phase -1 (pre-cycle) and Phase 6 (post-decision)
// user directives configured via the Terminal Agent Root Command Prompt.

import { normalizeSymbol } from '../trading/portfolio.ts';

export interface RuleCheckResult {
  passed: boolean;
  reason?: string;
  rulesChecked: number;
}

export interface DecisionRuleResult {
  allowed: boolean;
  reason?: string;
}

export interface RiskPreferenceOverride {
  preference: string;
  minConfidenceForTrade: number;
}

export function getCurrentHourInTZ(now: Date, tz: string): number {
  try {
    const tzMap: Record<string, string> = {
      gmt: 'Europe/London',
      utc: 'UTC',
      hkt: 'Asia/Hong_Kong',
      et: 'America/New_York',
      est: 'America/New_York',
      pst: 'America/Los_Angeles',
      jst: 'Asia/Tokyo',
      cst: 'America/Chicago',
    };
    const ianaTz = tzMap[tz] ?? 'UTC';
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: ianaTz,
      hour: 'numeric',
      hour12: false,
    });
    return parseInt(formatter.format(now), 10);
  } catch {
    return now.getUTCHours();
  }
}

export function checkRootCommandPromptRules(
  prompt: string,
  context: { activeSymbol: string; tradingMarkets: readonly string[]; now?: Date },
): RuleCheckResult {
  const rules = prompt
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('- '))
    .map((l) => l.slice(2).trim());

  if (rules.length === 0) return { passed: true, rulesChecked: 0 };

  let rulesChecked = 0;
  const now = context.now ?? new Date();
  const allSymbols = [...new Set([context.activeSymbol, ...context.tradingMarkets])].filter(Boolean);

  for (const rule of rules) {
    rulesChecked += 1;
    const ruleLower = rule.toLowerCase();

    const dayMatch = ruleLower.match(/only.*trade.*on\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)/);
    if (dayMatch) {
      const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
      const allowedDay = dayMatch[1]!;
      const currentDay = days[now.getDay()];
      if (currentDay !== allowedDay) {
        return { passed: false, reason: `Time rule: only trade on ${allowedDay}, today is ${currentDay}`, rulesChecked };
      }
      continue;
    }

    const timeRangeMatch = ruleLower.match(/(\d{1,2}):(\d{2})\s*[-–]\s*(\d{1,2}):(\d{2})/);
    const afterMatch = ruleLower.match(/(?:after|before)\s+(\d{1,2}):(\d{2})/);
    const tzMatch = ruleLower.match(/(gmt|utc|hkt|et|est|pst|jst|cst)/);
    const tz = tzMatch?.[1] ?? 'gmt';

    if (timeRangeMatch) {
      const startH = parseInt(timeRangeMatch[1]!, 10);
      const startM = parseInt(timeRangeMatch[2]!, 10);
      const endH = parseInt(timeRangeMatch[3]!, 10);
      const endM = parseInt(timeRangeMatch[4]!, 10);
      const currentH = getCurrentHourInTZ(now, tz);
      const currentM = now.getUTCMinutes();
      const currentTotalMin = currentH * 60 + currentM;
      const startTotalMin = startH * 60 + startM;
      const endTotalMin = endH * 60 + endM;
      if (currentTotalMin < startTotalMin || currentTotalMin > endTotalMin) {
        return {
          passed: false,
          reason: `Time rule: only trade ${startH}:${String(startM).padStart(2, '0')}-${endH}:${String(endM).padStart(2, '0')} ${tz.toUpperCase()}, current is ${currentH}:${String(currentM).padStart(2, '0')} ${tz.toUpperCase()}`,
          rulesChecked,
        };
      }
      continue;
    }

    if (afterMatch) {
      const targetH = parseInt(afterMatch[1]!, 10);
      const targetM = parseInt(afterMatch[2]!, 10);
      const isAfter = ruleLower.includes('after');
      const currentH = getCurrentHourInTZ(now, tz);
      const currentM = now.getUTCMinutes();
      const currentTotalMin = currentH * 60 + currentM;
      const targetTotalMin = targetH * 60 + targetM;
      if (isAfter && currentTotalMin > targetTotalMin) {
        return {
          passed: false,
          reason: `Time rule: no trading after ${targetH}:${String(targetM).padStart(2, '0')} ${tz.toUpperCase()}, current is ${currentH}:${String(currentM).padStart(2, '0')} ${tz.toUpperCase()}`,
          rulesChecked,
        };
      }
      if (!isAfter && currentTotalMin < targetTotalMin) {
        return {
          passed: false,
          reason: `Time rule: no trading before ${targetH}:${String(targetM).padStart(2, '0')} ${tz.toUpperCase()}, current is ${currentH}:${String(currentM).padStart(2, '0')} ${tz.toUpperCase()}`,
          rulesChecked,
        };
      }
      continue;
    }

    const excludeMatch = ruleLower.match(/(?:exclude|no)\s+([a-z:]+)/);
    if (excludeMatch) {
      const excludedAsset = excludeMatch[1]!.trim();
      const isExcluded = allSymbols.some((s) => normalizeSymbol(s).toLowerCase().includes(excludedAsset));
      if (isExcluded) {
        return { passed: false, reason: `Asset rule: ${excludedAsset} is excluded but is in current trading markets`, rulesChecked };
      }
      continue;
    }

    const onlyMatch = ruleLower.match(/only.*trade\s+([a-z:,\s]+)/);
    if (onlyMatch) {
      const allowedAssets = onlyMatch[1]!.split(/[,\s]+/).map((a) => a.trim()).filter((a) => a.length > 0);
      const hasDisallowed = allSymbols.some((s) => {
        const norm = normalizeSymbol(s).toLowerCase();
        return !allowedAssets.some((a) => norm.includes(a));
      });
      if (hasDisallowed && allowedAssets.length > 0) {
        return {
          passed: false,
          reason: `Asset rule: only trade ${allowedAssets.join(', ')}, but current markets include other assets`,
          rulesChecked,
        };
      }
      continue;
    }
  }

  return { passed: true, rulesChecked };
}

export function verifyDecisionAgainstRootPrompt(
  prompt: string,
  action: 'buy' | 'sell' | 'hold',
  symbol: string,
): DecisionRuleResult {
  if (!prompt || prompt.trim().length === 0) return { allowed: true };
  if (action === 'hold') return { allowed: true };

  const rules = prompt
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('- '))
    .map((l) => l.slice(2).trim().toLowerCase());

  for (const rule of rules) {
    if ((rule.includes('buy only') || rule.includes('no sell') || rule.includes('no short')) && action === 'sell') {
      return { allowed: false, reason: `Root Command Prompt directive violated: "${rule}" — SELL blocked` };
    }
    if ((rule.includes('sell only') || rule.includes('no buy') || rule.includes('no long')) && action === 'buy') {
      return { allowed: false, reason: `Root Command Prompt directive violated: "${rule}" — BUY blocked` };
    }
    const excludeMatch = rule.match(/(?:exclude|no)\s+([a-z:]+)/);
    if (excludeMatch) {
      const excludedAsset = excludeMatch[1]!.trim();
      if (normalizeSymbol(symbol).toLowerCase().includes(excludedAsset)) {
        return { allowed: false, reason: `Root Command Prompt directive violated: "${rule}" — ${symbol} is excluded` };
      }
    }
  }

  return { allowed: true };
}

export function parseRiskPreference(prompt: string): RiskPreferenceOverride | null {
  const p = prompt.toLowerCase();
  if (
    p.includes('激進') || p.includes('aggressive') || p.includes('高風險') ||
    p.includes('high risk') || p.includes('進取') || p.includes('bold') ||
    p.includes('攻擊') || p.includes('attack')
  ) {
    return { preference: 'aggressive', minConfidenceForTrade: 0.20 };
  }
  if (
    p.includes('保守') || p.includes('conservative') || p.includes('低風險') ||
    p.includes('low risk') || p.includes('謹慎') || p.includes('cautious') ||
    p.includes('防守') || p.includes('defensive')
  ) {
    return { preference: 'conservative', minConfidenceForTrade: 0.60 };
  }
  if (
    p.includes('平衡') || p.includes('balanced') || p.includes('moderate') ||
    p.includes('適中') || p.includes('neutral')
  ) {
    return { preference: 'balanced', minConfidenceForTrade: 0.40 };
  }
  return null;
}
