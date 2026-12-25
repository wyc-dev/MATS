// ─── Consolidated Trade Execution & Lifecycle Guards ───
// Consolidated cohesive module (formerly 4 single-caller micro-files).

// ═══════════════════════════════════════════════════════════════
// Section: src/lib/close-reason-utils.ts
// ═══════════════════════════════════════════════════════════════

// ─── Close-Reason Utils — v2.0.876-ENTRY-ATTACK（2026-09-13）──
// A1 修復（紅先測試 entry-guard-attack）: cooldown 觸發條件統一判定——
// 原嚟 closeTrade 入面硬編碼 closeReason === 'exit_price_lock' || 'profit_lock',
// 容易喺其他入口（SL/consensus/反轉）誤觸發 or 漏觸發。
// 抽純函數單一 source of truth: 只有「鎖利類」close（exit_price_lock/profit_lock）
// 先觸發 re-entry cooldown——止血（SL/consensus 蝕）唔會 block re-entry（反手空間）。

/** 白名單: 鎖利類 closeReason（觸發 re-entry cooldown——防「鎖完即追」） */
const LOCK_PROFIT_REASONS = new Set(['exit_price_lock', 'profit_lock']);

/**
 * 判定 closeReason 係咪「鎖利類」（應觸發 re-entry cooldown）。
 * 毒輸入 → false（保守——唔可以無故 block re-entry）。
 * 嚴格全等（唔 trim）——垃圾 whitespace 唔可以冒充。
 */
export function isLockProfitCloseReason(reason: unknown): boolean {
  return typeof reason === 'string' && LOCK_PROFIT_REASONS.has(reason);
}

// ═══════════════════════════════════════════════════════════════
// Section: src/lib/olr-hard-gate.ts
// ═══════════════════════════════════════════════════════════════

// ─── OLR 硬門 — v2.0.870-olr-hard-gate（主神 2026-08-25）──────────────
// 判斷層硬防護: bnb case——thesis 自認「OLR BUY P(win)=29% is against」但照開
// BUY（LLM 用「1h momentum +1.2%」說服自己）——soft gate（×0.75）擋唔住。
// 規則: OLR P(win) < 0.35 且 live 樣本 ≥20 → 唔准開（buy/sell 雙向）。
// 冷啟動（effectiveSamples < 20）交 LLM 判斷——唔可以因樣本疏誤殺。
// env OLR_HARD_GATE=false 回退。純函數——零依賴可測。

export interface OlrHardGateInput {
  /** OLR P(win)（0-1）——任何垃圾 → 唔 block（保守——唔可以因垃圾值誤殺） */
  pWin: number | null | undefined;
  /** OLR live 樣本數（effectiveSamples——不含 backfill——P19 教訓） */
  samples: number | null | undefined;
}

/** OLR 硬門: P(win) < 門檻且樣本 ≥20 → block。垃圾值 → false（唔 block）。
 *  v2.0.870-high-winrate（主神 2026-08-25）: 0.35 → 0.45——只有統計支持
 *  （P≥45%）先准開——低 P 假訊號全部擋（每單賺優先, 少開但準）。 */
export function shouldOlrHardBlock(
  input: OlrHardGateInput | null | undefined,
  minPwin = 0.35,
  minSamples = 20,
): boolean {
  const p = input?.pWin;
  const n = input?.samples;
  if (typeof p !== 'number' || !Number.isFinite(p) || p <= 0) return false; // 垃圾 → 唔 block
  if (p >= 1) return false; // p=1（幻覺）唔係「低 P」問題
  const nn = typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
  const threshold = Number.isFinite(minPwin) && minPwin > 0 ? minPwin : 0.35;
  const floor = Number.isFinite(minSamples) && minSamples > 0 ? Math.floor(minSamples) : 20;
  if (nn < floor) return false; // 冷啟動交 LLM
  return p < threshold;
}

// ═══════════════════════════════════════════════════════════════
// Section: src/lib/churn-guard.ts
// ═══════════════════════════════════════════════════════════════

// ─── Churn Guard — v2.0.876-FIX-H3（2026-09-13, 主神「HACP/exploration 落單流程荒謬」）──
//
// 問題實錘（09-12 BNB）: 26 小時內 13 筆 BUY, close→reopen 間隔 0.0-0.4h,
//   全部 conf=0.4-0.6（冇高信心）——「鎖雞碎 → 幾分鐘再開 → 再鎖」loop。
//   即使 reentry-cooldown 修好（FIX-H1, close 統一 set）, 60min 後仍可再開——
//   「6h 內同方向 N 注」先係 churn 嘅根治量度（同 FIX-H1 互補, 唔重疊）。
//
// 規則（soft——唔 hard block 新方向/高信心）:
//   ① 6h 窗內同方向 ≥3 注 → block（churn 上限）
//   ② conf<0.5 ∧ 6h 窗內同方向 ≥2 注 → block（低信心重複）
//   ③ 其餘 → 放行（新方向 / 高信心 / 首次）
//
// 純函數零依賴——毒值保守（唔 block 現有行為）。

export interface ChurnGuardInput {
  /** 當前建議方向 */
  side: 'buy' | 'sell';
  /** 當前信心 [0,1] */
  confidence: number;
  /** 近 6h 同方向開倉數（含正在評估呢注之前嘅） */
  sameSideCount6h: number;
  /** 近 6h 異方向開倉數（對沖信號——唔計入 churn） */
  oppSideCount6h?: number;
}

export interface ChurnGuardResult {
  blocked: boolean;
  reason: string | null;
}

/** 6h 窗內同方向最大允許注數（超過 → churn block） */
export const CHURN_MAX_SAME_SIDE = 3;
/** 低信心門檻——低於此值且同方向已 2 注 → block */
export const CHURN_LOW_CONF_THRESHOLD = 0.5;
/** 低信心時同方向允許注數上限 */
export const CHURN_LOW_CONF_MAX = 2;

export function shouldBlockChurn(i: ChurnGuardInput): ChurnGuardResult {
  if (!i || typeof i !== 'object') return { blocked: false, reason: null };
  if (i.side !== 'buy' && i.side !== 'sell') return { blocked: false, reason: null };
  const conf = typeof i.confidence === 'number' && Number.isFinite(i.confidence) ? i.confidence : 1; // 毒 → 1（唔 block）
  const same = typeof i.sameSideCount6h === 'number' && Number.isFinite(i.sameSideCount6h) ? i.sameSideCount6h : 0;
  // ① churn 上限: 6h 內同方向 ≥3 注 → block
  if (same >= CHURN_MAX_SAME_SIDE) {
    return { blocked: true, reason: `churn-guard: ${i.side} 6h 內已開 ${same} 注（≥${CHURN_MAX_SAME_SIDE}）——斬斷「鎖雞碎→再追」loop` };
  }
  // ② 低信心重複: conf<0.5 ∧ 6h 內同方向 ≥2 注 → block
  if (conf < CHURN_LOW_CONF_THRESHOLD && same >= CHURN_LOW_CONF_MAX) {
    return { blocked: true, reason: `churn-guard: ${i.side} conf=${(conf * 100).toFixed(0)}%（<${(CHURN_LOW_CONF_THRESHOLD * 100).toFixed(0)}%）且 6h 內已開 ${same} 注 —— 低信心重複追` };
  }
  return { blocked: false, reason: null };
}

// ═══════════════════════════════════════════════════════════════
// Section: src/lib/reconcile-fill.ts
// ═══════════════════════════════════════════════════════════════

// ─── Reconcile Fill Resolver — v2.0.876-FIX-RC（2026-09-13, 主神「reconciliation close 錯價」）──
// 背景: reconcilePositions() 原用 pos.currentPrice（本地估價）close——HL 倉位消失
//   （SL/TP 觸發 = 有實際成交）但唔用 fill 實價 → 「一度 +6.5% 被 close 成 −16.9%」,
//   24 筆 giveback Σ194pp 實錘。
//
// 純函數: 喺 closing fills 中揾「真正 belong 呢個倉位」嘅 close fill，
//   回傳 HL 實際成交價 + 已結算 realizedPnl。毒值保守（唔 crash、唔胡亂 confirmed）。
//   冇 match / 毒輸入 → { confirmed: false }（唔 close——防幻影，同 v2.0.868 一致）。

export interface ClosingFill {
  symbol: string;
  side: string;
  timestamp: number;
  price: number;
  closedPnl: number;
}

export interface ReconcileFillInput {
  symbol: string;
  side: 'buy' | 'sell' | string;
  openedAt: number;
}

export interface ReconcileFillResult {
  confirmed: boolean;
  price?: number;
  realizedPnl?: number;
}

export function resolveReconcileFill(
  fills: ClosingFill[] | null | undefined,
  pos: ReconcileFillInput | null | undefined,
): ReconcileFillResult {
  if (!Array.isArray(fills) || fills.length === 0) return { confirmed: false };
  if (!pos || typeof pos !== 'object') return { confirmed: false };
  const locSym = String(pos.symbol ?? '').toLowerCase();
  const locSide = String(pos.side ?? '').toLowerCase();
  if (!locSym || !locSide) return { confirmed: false };
  const openTs = typeof pos.openedAt === 'number' && Number.isFinite(pos.openedAt) ? pos.openedAt : 0;
  // BUY 倉要 SELL fill 先係 close（side 大小寫 insensitive）
  const expectedCloseSide = locSide === 'sell' ? 'buy' : 'sell';
  for (const f of fills) {
    if (!f || typeof f !== 'object') continue;
    if (String(f.symbol ?? '').toLowerCase() !== locSym) continue;
    if (String(f.side ?? '').toLowerCase() !== expectedCloseSide) continue;
    const fts = Number(f.timestamp ?? 0);
    if (!Number.isFinite(fts) || fts < openTs) continue; // 唔 belong 呢個倉位（上一倉 fill）→ skip
    const price = Number(f.price ?? NaN);
    const pnl = Number(f.closedPnl ?? NaN);
    return {
      confirmed: true,
      price: Number.isFinite(price) && price > 0 ? price : undefined,
      realizedPnl: Number.isFinite(pnl) ? pnl : undefined,
    };
  }
  return { confirmed: false };
}
