// ─── Consolidated Exit, SL/TP & Deadweight Gates ───
// Consolidated cohesive module (formerly 6 single-caller micro-files).

import type { TradeRecord } from '../types/index.ts';

// ═══════════════════════════════════════════════════════════════
// Section: src/analysis/regime-sl-width.ts
// ═══════════════════════════════════════════════════════════════

/**
 * v2.0.870-P43: Regime-aware SL 寬度(組件 1)
 *
 * 背景(主神 SKHX 案例):SL 0.8% 太貼,趨勢中途嘅正常回抽就打爆 SL →
 * 重複進出 whipsaw(方向啱但蝕錢)。反事實回測(1986 筆實際交易):
 * trending 情況闊 SL 到 2% → 91% 贏單保留、58% 輸單防住。
 *
 * 紀律:
 * - 只闊 SL,TP 唔郁(驗證證明改 TP 破壞贏單 86% vs 91%)
 * - trending_bear/bull → 2%;其他(mean_reverting/low_vol/unknown)→ 0.8%
 * - 純函數,無副作用;NaN/unknown 安全
 */

export const TRENDING_SL_PCT = 0.02;
export const DEFAULT_SL_PCT = 0.008;

export function regimeSLWidth(regime: string | undefined | null): number {
  if (regime === 'trending_bear' || regime === 'trending_bull') return TRENDING_SL_PCT;
  return DEFAULT_SL_PCT;
}

/** 判斷 regime 係咪 trending(供 SL 闊化決策用) */
export function isTrendingRegime(regime: string | undefined | null): boolean {
  return regime === 'trending_bear' || regime === 'trending_bull';
}

// ═══════════════════════════════════════════════════════════════
// Section: src/analysis/gate-deadweight.ts
// ═══════════════════════════════════════════════════════════════

// ─── Gate Deadweight 自動評估（v2.0.873-P9-got-deadweight, 2026-09-09）───
// 市場適應機制: GOT(gate-outcome)量度每個 close/entry gate 嘅攔截 hit rate——
// hit rate < 45% 且樣本 ≥ 30 → 該 gate 係「deadweight」(攔截錯多過啱)→ 自動停用。
// 純函數——零 I/O、可單測。garbage 統計 → skip(唔誤判)。
export interface DeadweightEntry {
  hits: number;
  misses: number;
}

/** 評估 GOT stats——抽 deadweight gate(hit rate < 45% + n ≥ 30)。
 *  garbage(非 object/NaN/負)→ skip——唔可以扮「零命中」誤停。
 *  純函數契約(攻擊輪固化): Proxy ownKeys/descriptor/get bomb 任何 throw → 保守 []。 */
export function evaluateDeadweightGates(stats: Record<string, DeadweightEntry> | null | undefined): string[] {
  try {
    if (!stats || typeof stats !== 'object') return [];
    const dead: string[] = [];
    const entries = Object.entries(stats);
    if (entries.length > 5000) return []; // 巨型垃圾(10000 gate)——唔係真實 GOT
    for (const [gate, s] of entries) {
      if (!s || typeof s !== 'object') continue;
      const hits = s.hits, misses = s.misses;
      if (typeof hits !== 'number' || typeof misses !== 'number') continue;
      if (!Number.isFinite(hits) || !Number.isFinite(misses) || hits < 0 || misses < 0) continue;
      if (hits > 1e9 || misses > 1e9) continue; // clamp 上限(同 GOT 持久化 clamp 一致)
      const total = hits + misses;
      if (total < 30) continue; // 樣本門檻(市場適應——唔可以細樣本誤停)
      if (hits / total < 0.45) dead.push(sanitizeGateName(gate));
    }
    return dead;
  } catch { return []; } // getter bomb/ownKeys throw → 保守 []（純函數唔可以 throw）
}

/** clean gate 名(去垃圾/控制字符)——deadweight set key 安全 */
export function sanitizeGateName(name: unknown): string {
  if (typeof name !== 'string') return '';
  return name.replace(/[\x00-\x1F]/g, '').slice(0, 48);
}

// ═══════════════════════════════════════════════════════════════
// Section: src/analysis/mae-mfe-sltp.ts
// ═══════════════════════════════════════════════════════════════

// ─── P81: per-symbol MAE/MFE SL/TP 校準 ───
// 主神洞察: Shadow Trade 主力判斷「S/R + ATR floor + 波動率」——加埋 per-symbol
// MAE/MFE（PAEL 分佈）必然更準——因為每個 symbol 波動特性完全唔同
// （SKHX MAE p95 90% vs BTC 8.3%——default 2% SL 對 BTC 合理但對 SKHX 太貼）。
// 驗證（200 筆 realTrades）: SL 噪音止蝕 61% → 20%（MAE p95 cap）;
// TP 可達性 29% → 57%（MFE p50×0.8）——per-symbol 校準有效。
// 冷啟動: PAEL 冇數據 → null（fallback 現有 S/R 或者 default）。
// 注意: PAEL getExitProfile 返回 price-basis（mfePricePct/maePricePct）——
// 唔需要 ÷ leverage。

export interface MaeMfeSLTPInput {
  /** price-basis MAE p95 %（PAEL getExitProfile——per-symbol） */
  maeP95: number | null;
  /** price-basis MFE p50 %（PAEL getExitProfile——per-symbol） */
  mfeP50: number | null;
  /** MAE p95 cap（price %——避免 SKHX 18% 太闊） */
  capPct?: number;
  /** MFE p50 乘數（TP 目標——保守） */
  mfeMultiplier?: number;
}

export interface MaeMfeSLTPResult {
  /** price-basis SL 距離 %（null = 冷啟動 fallback） */
  slPct: number | null;
  /** price-basis TP 距離 %（null = 冷啟動 fallback） */
  tpPct: number | null;
}

/** 純函數: per-symbol MAE/MFE SL/TP 校準（無 I/O、無 Date.now） */
export function computeMaeMfeSLTP(input: MaeMfeSLTPInput): MaeMfeSLTPResult {
  const cap = Number.isFinite(input.capPct) && input.capPct! > 0 ? input.capPct! : 6;
  const mfeMult = Number.isFinite(input.mfeMultiplier) && input.mfeMultiplier! > 0 ? input.mfeMultiplier! : 0.8;
  // 冷啟動: 冇 MAE/MFE 數據 → null（fallback 現有 S/R 或者 default）
  if (input.maeP95 == null || input.mfeP50 == null) return { slPct: null, tpPct: null };
  const mae = Number.isFinite(input.maeP95) ? Math.min(Math.max(0, input.maeP95), cap) : 0;
  const mfe = Number.isFinite(input.mfeP50) ? Math.max(0, input.mfeP50) : 0;
  // price-basis（PAEL 已返回 price-basis——唔需要 ÷ leverage）
  // FIX-1（攻擊輪 A1）: tpPct clamp——mfeP50 極大（1e308）→ tpPct 極大——TP 距離荒謬
  const slPct = mae;
  const tpPct = Math.min(mfe * mfeMult, 50); // TP 距離 cap 50%（唔應該超過半倍價格）
  return { slPct, tpPct };
}

// ═══════════════════════════════════════════════════════════════
// Section: src/analysis/close-pipeline-reason.ts
// ═══════════════════════════════════════════════════════════════

/**
 * resolveClosePipelineReason — 層級化 close 流水線嘅關倉原因解析（v2.0.873-P9-close-pipeline-fix）
 *
 * 問題（Fix A 邏輯實驗 E1/E2 實證）:
 *   層級化 close 流水線所有路徑（SL hit / MFE 鎖利 / 虧損止血 / 盈利止盈 / Skeptics 通過）
 *   統一 tag `closeReason='consensus'`（index.ts 12781）→ 學習歸因層污染:
 *   ① SL hit（真市場確認破位）被當「系統共識決策」→ computeLearningWeight 由應有嘅
 *      1.0 折半成 0.5（learning-weight.ts: 真 market signal 被打折）
 *   ② MFE 鎖利被當 consensus → close-decision-calibrator 收唔到 'exit_price_lock'
 *      歸因（CLOSE_REASONS_TO_CALIBRATE 有 exit_price_lock 但流水線冇用）
 *
 * 修復語義（以「實際離場機制」而非「執行入口」為準）:
 *   - closeStructureConfirmed（價格真穿 SL）→ 'sl_tp'——市場確認破位, 真風險訊號, weight 1.0
 *   - mfeLock（MFE 鎖利 advice 觸發）→ 'exit_price_lock'——系統鎖利決策, 歸因歸位
 *   - 其餘（共識 close / Meta-Agent override 止血 / 盈利共識止盈 / Skeptics 通過閉環）
 *     → 'consensus'——agents/仲裁者決策, 系統決策語義正確（0.5）
 *
 * 設計: 純函數 + 單一 source of truth——所有 call site 必須行過呢度先可以傳 reason
 * 落 closeTrade(), 唔可以再喺 call site 亂寫 reason（v2.0.855-attack sanitize 係最後防線,
 * 呢度係語義層第一防線）。
 */


export type ClosePipelineReasonInput = {
  /** 價格已穿 SL（買倉 cur<=SL / 賣倉 cur>=SL）——市場確認 thesis 破位 */
  closeStructureConfirmed: boolean;
  /** close-calibrator MFE 鎖利 advice 觸發（唔 hold, 直接 close） */
  mfeLock: boolean;
};

/**
 * 解析層級化 close 流水線嘅真實離場原因。
 * Priority: SL hit（市場）> MFE 鎖利（系統鎖利）> consensus（決策）。
 * 返回永遠合法（白名單內）——唔需要再 sanitize。
 */
export function resolveClosePipelineReason(input: ClosePipelineReasonInput): TradeRecord['closeReason'] {
  const { closeStructureConfirmed, mfeLock } = input;
  if (closeStructureConfirmed === true) return 'sl_tp'; // 真市場確認——最高權重訊號
  if (mfeLock === true) return 'exit_price_lock'; // 系統鎖利——歸因歸位
  return 'consensus'; // 共識 / 止血 / 止盈——系統決策
}

/** 兼容 helper：將 raw 值（可能係 garbage）轉成 boolean（attack-hardening 一致） */
export function asBool(v: unknown): boolean {
  return v === true || v === 1 || v === 'true';
}

// ═══════════════════════════════════════════════════════════════
// Section: src/analysis/giveback-cut.ts
// ═══════════════════════════════════════════════════════════════

/**
 * giveback-cut.ts — v2.0.915-P9-giveback-cut (Master Lord approved PLAN_architecture-profit-audit P1)
 *
 * Background (57 consensus-close evidence, after margin-basis fix):
 *   57/89 consensus closes (64%) "floated ≥0.5% margin but ended losing" —
 *   MFE median 1.46% → final pnl median −3.58% (Σ −207%).
 *   Market offered profit margin but the exit chain (exit_price_lock/MAE-MFE
 *   lock) never acted while pnl was still positive; closed underwater later.
 *
 * Design (giveback circuit-breaker — soft stop, not blanket):
 *   Condition: MFE(was ≥ GIVEBACK_CUT_MFE_MIN, default 0.5% margin) ∧ pnl now < 0
 *        = had profit + retraced >100% = clear exit-timing failure
 *   → cut immediately instead of waiting for consensus to close slowly.
 *
 * Collateral check: big winners are float→win (pnl>0 never triggers) — only
 * "took profit then lost it back" cuts.
 * env: GIVEBACK_CUT_DISABLE=true / GIVEBACK_CUT_MFE_MIN (default 0.005)
 */
export const GIVEBACK_CUT_MFE_MIN_DEFAULT = 0.005; // was floating ≥0.5% margin

export const GIVEBACK_CUT_MFE_CAP = 10.0; // margin-basis 浮盈上限(~1000% margin)——超過 = 污染
/** v2.0.918(PLAN_giveback-cut-deepening, Master Lord 批 P1-verify): 回吐深度比例——
 *  pnl ≤ −givebackRatio×mfe 先觸發(唔係任何負就斬)。
 *  驗證(89 單 counterfactual): 原條件誤斬 SP500 −0.03%(回吐僅 4%, 大浮盈回調);
 *  新條件(0.5)只斬真走蝕 47 單(回吐>50%, Σ −200.4% 保留 82%), 俾 10 單大浮盈淺回吐(3-41%)空間。
 *  default 0.5 = 回吐超過浮盈一半先斬; 0 = 任何負即斬(舊行為, 向後兼容回退)。 */
export const GIVEBACK_CUT_RATIO_DEFAULT = 0.5;

export function shouldGivebackCut(
  mfePct: number | null | undefined,
  unrealizedPnlPct: number | null | undefined,
  mfeMin: number = GIVEBACK_CUT_MFE_MIN_DEFAULT,
  givebackRatio: number = GIVEBACK_CUT_RATIO_DEFAULT,
): boolean {
  // sanitize: garbage/NaN/non-finite → no cut (conservative — never cut on poisoned data)
  if (typeof mfePct !== 'number' || !Number.isFinite(mfePct)) return false;
  if (typeof unrealizedPnlPct !== 'number' || !Number.isFinite(unrealizedPnlPct)) return false;
  // v2.0.916-P9-attack9: 1e308 maxValueReached 持久化污染 → mfePct 爆大 → 誤觸發 cut 正常倉。
  // 合理 margin 浮盈 < 1000%;超過 = 污染 → 唔觸發(保守閉, 唔可能係真浮盈)。
  if (mfePct > GIVEBACK_CUT_MFE_CAP) return false;
  const safeMin = Number.isFinite(mfeMin) && mfeMin > 0 ? Math.min(Math.max(mfeMin, 0.0001), 0.05) : GIVEBACK_CUT_MFE_MIN_DEFAULT;
  const safeRatio = Number.isFinite(givebackRatio) ? Math.min(Math.max(givebackRatio, 0), 1) : GIVEBACK_CUT_RATIO_DEFAULT;
  // MFE reached material level + retraced PAST givebackRatio×MFE into underwater → giveback overflow.
  // (回吐到浮盈一半以下先斬——俾短暫回調空間, 唔斬返彈喺谷底)
  return mfePct >= safeMin && unrealizedPnlPct <= -safeRatio * mfePct;
}

// ═══════════════════════════════════════════════════════════════
// Section: src/analysis/consensus-reversal-exit.ts
// ═══════════════════════════════════════════════════════════════

/**
 * v2.0.870-P43: 加強版共識反轉止蝕(組件 2)
 *
 * 背景(主神 vision):「真係轉 trend 嘅時候識得用共識提早止蝕,先係真正智能」。
 * 闊 SL 防噪音(假反轉),共識反轉止蝕防真反轉(唔等闊 SL 被打)。
 *
 * 加強點(唔係單次 flip 就離場,係「確認反轉」):
 *   ① 共識方向反轉(SELL 倉 → 共識轉 BUY)
 *   ② 確認:連續 N 個 cycle 都反轉(過濾噪音 flip)
 *   ③ 信心:反轉信心 ≥ 門檻(過濾弱 flip)
 *   ④ 趨勢互證:trend 都反轉(雙重確認)
 * 四條件全中先離場。
 *
 * 紀律:純函數、無副作用;NaN/大小寫/unknown 安全;env flag 回滾。
 */

export interface ReversalExitConfig {
  /** 連續反轉 cycle 數門檻(過濾噪音) */
  confirmCycles: number;
  /** 反轉信心門檻(0-1) */
  minConfidence: number;
}

export const DEFAULT_REVERSAL_EXIT_CONFIG: ReversalExitConfig = {
  confirmCycles: 2,
  minConfidence: 0.55,
};

/** 持倉 side 正規化——hostile side(hold/''/__proto__/數字)返 null,
 *  唔准被當做 'sell' 誤觸發反轉止蝕(P43-attack2 A2)。 */
export function normalizePositionSide(side: unknown): 'buy' | 'sell' | null {
  const s = String(side ?? '').toLowerCase();
  if (s === 'buy' || s === 'long') return 'buy';
  if (s === 'sell' || s === 'short') return 'sell';
  return null;
}

/** 共識方向係咪同持倉方向相反 */
export function isOpposedDirection(positionSide: 'buy' | 'sell', consensusAction: string | undefined | null): boolean {
  const a = (consensusAction ?? '').toLowerCase();
  if (positionSide === 'sell') return a === 'buy';
  if (positionSide === 'buy') return a === 'sell';
  return false;
}

/** trend 係咪同持倉方向相反(雙重確認) */
export function isTrendOpposed(positionSide: 'buy' | 'sell', trend: string | undefined | null): boolean {
  const t = (trend ?? '').toLowerCase();
  if (positionSide === 'sell') return t === 'bullish';
  if (positionSide === 'buy') return t === 'bearish';
  return false;
}

export function shouldExitOnReversal(
  positionSide: 'buy' | 'sell',
  consensusAction: string | undefined | null,
  consensusConfidence: number,
  consecutiveOpposedCycles: number,
  trend: string | undefined | null,
  config: ReversalExitConfig = DEFAULT_REVERSAL_EXIT_CONFIG,
): boolean {
  // ① 共識方向反轉
  if (!isOpposedDirection(positionSide, consensusAction)) return false;
  // ② 確認:連續 N cycle(consecutiveOpposedCycles 由 caller 追蹤)
  if (!Number.isFinite(consecutiveOpposedCycles) || consecutiveOpposedCycles < config.confirmCycles) return false;
  // ③ 信心門檻(NaN/Infinity/污染值 >1 盾——信心必須 0-1)
  if (!Number.isFinite(consensusConfidence) || consensusConfidence < config.minConfidence || consensusConfidence > 1) return false;
  // ④ 趨勢互證
  if (!isTrendOpposed(positionSide, trend)) return false;
  return true;
}
