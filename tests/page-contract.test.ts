// The page and the program are built apart: these are the places where they
// have to agree. The types are compared by `npm run typecheck`.

import { readFileSync } from 'node:fs';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { ProviderStatus } from '../src/llm/provider.ts';
import type { ListedDay } from '../src/report/reports.ts';
import type { LiveData } from '../src/runtime/live-data.ts';
import type { TelegramSettings } from '../src/runtime/telegram.ts';
import { routesOf } from '../src/runtime/routes.ts';
import type { AccountView } from '../src/trading/account-desk.ts';
import { AgentApproval } from '../src/trading/hyperliquid-approval.ts';
import type { TradeRecord } from '../src/trading/types.ts';
import type * as Page from '../ui/src/types.ts';
import { playedMats } from './played.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('what the program sends is what the page reads', () => {
  it('in every message, trade, report and answer', () => {
    expectTypeOf<LiveData>().toExtend<Page.LiveData>();
    expectTypeOf<TradeRecord>().toExtend<Page.TradeRecord>();
    expectTypeOf<ListedDay>().toExtend<Page.ReportDay>();
    expectTypeOf<AccountView>().toExtend<Page.AccountView>();
    expectTypeOf<ProviderStatus>().toExtend<Page.ProviderStatus>();
    expectTypeOf<TelegramSettings & { token: string }>().toExtend<Page.TelegramSettings>();
  });
});

describe('what the page asks for', () => {
  it('has an address in the program', async () => {
    const { mats } = await playedMats();
    const { routes } = routesOf(mats, () => undefined);
    const asked = [...read('../ui/src/api.ts').matchAll(/\b(call|post|ask)(?:<[^(]*>)?\(\s*[`'](\/[a-z/-]+)/g)].map(([, how, path]) => `${how === 'post' ? 'POST' : 'GET'} /api${path}`);
    expect(asked.length).toBeGreaterThan(25);
    // The connection to the AI programs answers for itself.
    expect(asked.filter((a) => !a.includes('/api/providers') && !(a in routes))).toEqual([]);
    await mats.stop();
  });

  it('and the wallet is asked for the permission to trade, by the name it has in the program', () => {
    const { primaryType } = new AgentApproval().begin(`0x${'1'.repeat(40)}`, '0x1')!;
    expect(read('../ui/src/wallet.ts')).toContain(`const PERMISSION = '${primaryType}';`);
  });

  it('and every refusal has words in both languages', () => {
    const words = read('../ui/src/i18n.tsx');
    const codes = new Set([...read('../src/runtime/routes.ts').matchAll(/new Refusal\('(\w+)'/g)].map(([, code]) => code!));
    expect(codes.size).toBeGreaterThan(8);
    expect([...codes].filter((code) => !words.includes(`  err_${code}: [`))).toEqual([]);
  });

  /** The words of a type that is nothing but a list of words. */
  const list = (file: string, type: string) => [...new RegExp(`^(?:export )?type ${type} =([\\s\\S]*?);`, 'm').exec(read(file))![1]!.matchAll(/'(\w+)'/g)].map(([, word]) => word!);

  it('and every reason why an AI gives no answer', () => {
    const words = read('../ui/src/i18n.tsx');
    const reasons = list('../src/llm/provider-health.ts', 'AiFailure');
    expect(reasons.length).toBeGreaterThan(7);
    expect(reasons.filter((r) => !words.includes(`  fail_${r}: [`) || !(r === 'other' || read('../ui/src/plain.ts').includes(`'${r}'`)))).toEqual([]);
  });

  it('and everything that can happen to an upgrade has its sentence', () => {
    const words = read('../ui/src/i18n.tsx');
    const texts = [
      ...list('../src/upgrade/steps.ts', 'StepState').map((x) => `up_${x}`),
      ...list('../src/upgrade/steps.ts', 'StepWhy').map((x) => `upWhy_${x}`),
      ...list('../src/upgrade/improve.ts', 'Stage').map((x) => `upStage_${x}`),
      ...list('../src/upgrade/workshop.ts', 'Obstacle').map((x) => `upNo_${x}`),
    ];
    expect(texts.length).toBeGreaterThan(20);
    expect(texts.filter((text) => !words.includes(`  ${text}: [`))).toEqual([]);
  });

  it('and every rule that can stop a trade has its sentence', () => {
    const rules = list('../src/team/rules.ts', 'Rule');
    const own = list('../ui/src/types.ts', 'Rule');
    const plain = read('../ui/src/plain.ts');
    const words = read('../ui/src/i18n.tsx');
    expect(rules.length).toBeGreaterThan(12);
    for (const rule of rules) {
      expect(own).toContain(rule);
      expect(plain.includes(`case '${rule}'`) || words.includes(`  no_${rule}: [`), rule).toBe(true);
    }
  });
});
