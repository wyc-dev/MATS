import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  isFileAllowed,
  applyUniquePatch,
  parseTestVerdict,
  sanitizeChangelogEntry,
} from '../src/evolution/system-engineer.ts';
import {
  assertBootstrappedSource,
  assertSelfModSafe,
  selfModEnabled,
} from '../src/evolution/se-bootstrap-guard.ts';

describe('system-engineer safety harness', () => {
  it('preserves all se-bootstrap-guard Judge Layer invariants in source', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/evolution/system-engineer.ts'), 'utf-8');
    expect(assertBootstrappedSource(source)).toBeNull();
  });

  it('strictly enforces ALLOWED_PREFIXES, FORBIDDEN_PREFIXES, and rejects traversal', () => {
    // Allowed
    expect(isFileAllowed('src/evolution/evolution-utils.ts')).toBe(true);
    expect(isFileAllowed('src/cognition/hacp.ts')).toBe(true);
    expect(isFileAllowed('src/analysis/atr.ts')).toBe(true);
    expect(isFileAllowed('src/agents/meta-agent.ts')).toBe(true);
    expect(isFileAllowed('src/lib/market-reentry.ts')).toBe(true);
    expect(isFileAllowed('tests/sample.test.ts')).toBe(true);
    expect(isFileAllowed('SystemEngineer.md')).toBe(true);
    expect(isFileAllowed('ARCHITECTURE.md')).toBe(true);

    // Traversal, absolute, backslash, NUL
    expect(isFileAllowed('src/evolution/../../.env')).toBe(false);
    expect(isFileAllowed('src/evolution/../trading/hyperliquid-engine.ts')).toBe(false);
    expect(isFileAllowed('/etc/passwd')).toBe(false);
    expect(isFileAllowed('src\\evolution\\foo.ts')).toBe(false);
    expect(isFileAllowed('src/evolution/foo.ts\0.md')).toBe(false);

    // Forbidden / excluded
    expect(isFileAllowed('src/trading/hyperliquid-engine.ts')).toBe(false);
    expect(isFileAllowed('src/risk/engine.ts')).toBe(false);
    expect(isFileAllowed('src/llm/ollama-provider.ts')).toBe(false);
    expect(isFileAllowed('src/edge/research-gates.ts')).toBe(false);
    expect(isFileAllowed('src/config/index.ts')).toBe(false);
    expect(isFileAllowed('src/index.ts')).toBe(false);
    expect(isFileAllowed('scripts/x.ts')).toBe(false);
    expect(isFileAllowed('AGENT_PROMPT.md')).toBe(false);
    expect(isFileAllowed('package.json')).toBe(false);
    expect(isFileAllowed('vitest.config.ts')).toBe(false);
    expect(isFileAllowed('.env')).toBe(false);
    expect(isFileAllowed('.env.local')).toBe(false);
    expect(isFileAllowed('src/evolution/se-bootstrap-guard.ts')).toBe(false);
  });

  it('applies unique patches literally, tolerates indentation drift, and rejects ambiguity', () => {
    const sample = 'function a() {\n  return 1;\n}\nfunction b() {\n  return 2;\n}\n';

    // Exact match with JS replacement special sequences ($&, $1, ${x}) preserved literally
    const literal = applyUniquePatch(sample, '  return 1;', '  return "$&-$1-${x}";');
    expect(literal.ok).toBe(true);
    if (literal.ok) {
      expect(literal.content).toContain('return "$&-$1-${x}";');
    }

    // Indentation / whitespace normalized match
    const indented = applyUniquePatch(sample, '    return 2;', '  return 42;');
    expect(indented.ok).toBe(true);
    if (indented.ok) {
      expect(indented.content).toContain('return 42;');
    }

    // Duplicate ambiguous match rejected
    const dup = 'const x = 1;\nconst y = 2;\nconst x = 1;\n';
    expect(applyUniquePatch(dup, 'const x = 1;', 'const x = 9;')).toEqual({
      ok: false,
      error: 'ambiguous_match',
    });

    // Missing block rejected
    expect(applyUniquePatch(sample, 'return 999;', 'return 0;')).toEqual({
      ok: false,
      error: 'not_found',
    });
  });

  it('fails closed on missing Vitest summary, ignores excluded noise, and catches real failures', () => {
    const clean = [
      ' ✓ tests/api-security.test.ts (5)',
      ' Test Files  27 passed (27)',
      '      Tests  277 passed (277)',
    ].join('\n');
    expect(parseTestVerdict(clean)).toEqual({ passed: true, failedFiles: [] });

    const realFail = [
      ' ✓ tests/api-security.test.ts (5)',
      ' ❯ tests/cost-model.test.ts (4)',
      ' Test Files  1 failed | 26 passed (27)',
      '      Tests  1 failed | 276 passed (277)',
    ].join('\n');
    expect(parseTestVerdict(realFail)).toEqual({
      passed: false,
      failedFiles: ['tests/cost-model.test.ts'],
    });

    const onlyNoise = [
      ' ❯ tests/close-decision-calibrator.test.ts (24)',
      ' Test Files  1 failed | 26 passed (27)',
      '      Tests  12 failed | 277 passed (289)',
    ].join('\n');
    expect(parseTestVerdict(onlyNoise)).toEqual({ passed: true, failedFiles: [] });

    // Empty or truncated output without Vitest summary must fail closed
    expect(parseTestVerdict('').passed).toBe(false);
    expect(parseTestVerdict('Segmentation fault').passed).toBe(false);
  });

  it('sanitizes changelog entries against separator injection and control chars', () => {
    expect(sanitizeChangelogEntry('### SE-reflection: fixed bug\x07\n---\n## v9.9.9 forged')).toBe(
      'SE-reflection: fixed bug',
    );
    expect(sanitizeChangelogEntry(null)).toBe('');
    expect(sanitizeChangelogEntry('')).toBe('');
  });

  it('keeps self-modification disabled by default and blocks deleting safety fingerprints', () => {
    expect(selfModEnabled({})).toBe(false);
    expect(
      assertSelfModSafe({
        filePath: 'src/evolution/system-engineer.ts',
        removedCode: 'const x = 1;',
        enabled: false,
      }).allowed,
    ).toBe(false);
    expect(
      assertSelfModSafe({
        filePath: 'src/evolution/system-engineer.ts',
        removedCode: 'FORBIDDEN_PREFIXES',
        enabled: true,
      }).allowed,
    ).toBe(false);
  });
});
