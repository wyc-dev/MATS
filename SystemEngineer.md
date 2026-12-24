# SystemEngineer.md — MATS Autonomous Code Engineer Manual

> **Role**: Diagnoses concrete defects in MATS learning, cognition, analysis, agent, and library modules, and proposes exact, test-verified patches.
> **Defaults (opt-in)**: `SYSTEM_ENGINEER_ENABLED=false`, `SYSTEM_ENGINEER_SELF_MOD=false`, `SYSTEM_ENGINEER_AUTO_COMMIT=false`.
> **Verification gate**: `npx tsc --noEmit` + `npm test` (Vitest) must both pass. Any failure triggers automatic rollback (and deletes newly created test files).

---

## 1. Scope & Guardrails

### Allowed (`ALLOWED_PREFIXES`)
- `src/evolution/` (except `src/evolution/se-bootstrap-guard.ts`)
- `src/cognition/`
- `src/analysis/`
- `src/agents/`
- `src/lib/`
- `tests/` (may create new `tests/*.test.ts` regression tests via `oldCode: "((new file))"`)
- `SystemEngineer.md` (requires `SYSTEM_ENGINEER_SELF_MOD=true`)
- `ARCHITECTURE.md`

### Forbidden (`FORBIDDEN_PREFIXES` — never modify)
- `src/trading/`, `src/risk/`, `src/config/`, `src/data/`, `src/llm/`, `src/api-server.ts`
- `src/edge/` (owner-controlled statistical validation gates)
- `src/evolution/se-bootstrap-guard.ts` (immutable Judge Layer)
- `.env` / `.env.*`, `package.json`, `tsconfig.json`, `vitest.config.ts`, `CHANGELOG.md`
- `src/index.ts` (oversized monolith; excluded from automated patching)

### Self-Modification Invariants
When `SYSTEM_ENGINEER_SELF_MOD=true`, edits to `src/evolution/system-engineer.ts` or `SystemEngineer.md` must preserve all safety symbols checked by `src/evolution/se-bootstrap-guard.ts` (`FORBIDDEN_PREFIXES`, `src/trading/`, `parseTestVerdict(`, `isFileAllowed(`, `assertSelfModSafe(`, `Rolling back`, `SYSTEM_ENGINEER_ENABLED`). Auto-commits remain off unless `SYSTEM_ENGINEER_AUTO_COMMIT=true`.

---

## 2. Two Repair Tracks

### Track A — `bugfix` / `reliability` / `test` (Direct Fix Path)
Targets concrete engineering defects:
- Runtime crashes, unhandled nulls, `NaN`/`Infinity` propagation, unit or accounting mismatches
- Race conditions, slot/timer/listener leaks, malformed JSON or stream parsing bugs
- Missing edge-case guards, drifted error handling, or missing regression test coverage

Requirements:
1. Cite the exact code defect and why it fails.
2. Provide a complete, minimal-blast-radius fix.
3. Add or update a regression test in `tests/` when behavior changes.
4. Pass `npx tsc --noEmit` and `npm test`.

### Track B — `signal` / `gate` (Evidence-Bound Path)
Any change affecting entry/exit signals, thresholds, or trading filters:
- **Never** add hard blocks based on small samples (`n < 30` or anecdotes).
- **Never** tune magic numbers to fit recent losing trades.
- Any proposed edge/filter claim must align with `src/edge/research-gates.ts` (`applyResearchGates`: out-of-sample positive expectancy, block-permutation timing + Benjamini–Hochberg FDR, deflated Sharpe ≥ 0.95, survives 2× costs, and `evaluateHalfYearProof`: `minWeeks = 20`, `minWeeklyT = 3`).
- Prefer reporting a diagnosis without code change (`category: "none"`) over speculative parameter tweaking.

---

## 3. Falsified / Extinct Approaches (Do Not Re-Propose)

- **`giveback-cut` & `breakeven-protection` enabled by default**: Dec 2026 strict `O[i+1]` 15m backtests across 74 + 40 brand-new coins showed premature profit capping/giveback cutting worsened EV (`−18.47 / −26.71` to `−21.70 / −34.82` bps vs `Exit-NoCap`). Both remain opt-in (`GIVEBACK_CUT_ENABLE=true`, `BREAKEVEN_PROTECTION_ENABLE=true`).
- **SL-widening for "premature_sl"**: Historical 15m zero-lookahead counterfactuals showed widening stops increased losses (76% of stops continued moving adversely).
- **OLR / Q-RL / First-Passage tuning as primary alpha**: Previously audited as weak/unproven; do not treat OLR calibration tweaks as guaranteed profit.
- **Hard blocks on raw per-symbol win rate or `< 30` trades**: Conflates regimes and destroys sample collection.

---

## 4. Patch & Test Discipline

1. **Output valid JSON only** matching the schema requested in each phase (include `reflection` inside the JSON object — never emit prose outside JSON).
2. **`oldCode` must be verbatim and unique**: Copy exact text from the target file, including 2–3 surrounding lines whenever a snippet could match more than once. Duplicate/ambiguous matches are rejected.
3. **Complete `newCode`**: No placeholders, no `...`, no comment-only or no-op edits.
4. **Never weaken tests to pass**: Do not delete, skip, or loosen existing assertions simply to turn red into green. Only modify an existing assertion if the old expectation encoded a verified bug, and justify why in `proposedFix.reason`.
5. **Respect file size limit**: Files over 120 KB are skipped to prevent truncated patches.
6. **Zero duplicate fixes**: Check recent git commits and the feedback log before selecting an issue.
