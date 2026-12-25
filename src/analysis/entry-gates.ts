// ─── Consolidated Entry Gates & Sizing Guards ───
// Consolidated cohesive module (formerly 9 single-caller micro-files).

// ═══════════════════════════════════════════════════════════════
// Section: src/analysis/breakout-confirmation.ts
// ═══════════════════════════════════════════════════════════════

// ─── Breakout Confirmation Gate (v2.0.870-P6) ─────────────────────────
//
// 主神質疑: 系統喺阻力位買入, thesis 自己都話「breakout or rejection」——
// 擲銀仔入場。40 單實證 trade 37(bnb -8.2%)thesis 白紙黑字「breakout or
// rejection within 1h」→ rejection → 蝕。
//
// 設計(時機層): 當 entry 喺阻力位下方(< 50bps)且 BUY → 未突破 → skip
// (等 5m close 突破確認);SELL 喺支撐位上方(< 50bps)→ 未跌破 → skip。
// 已突破(price 喺阻力位上方)→ 唔 skip(唔誤傷真突破贏單)。
//
// 純函數零依賴——可測。垃圾輸入保守(唔 skip)。

export interface BreakoutConfirmationInput {
  direction: 'buy' | 'sell';
  /** 距離阻力位(bps)——price 喺阻力位下方時為正,上方時為負 */
  distanceToResistanceBps: number | null | undefined;
  /** 距離支撐位(bps)——price 喺支撐位上方時為正,下方時為負 */
  distanceToSupportBps: number | null | undefined;
}

/** 近阻力/支撐位嘅閾值(bps)——< 50bps 先算「喺阻力位賭突破」 */
const NEAR_SR_BPS = 50;

/** v2.0.870-P6: 未突破就買/賣 → skip(等突破確認)。
 *  BUY 喺阻力位下方(< 50bps)→ 未突破 → skip;
 *  SELL 喺支撐位上方(< 50bps)→ 未跌破 → skip。
 *  已突破(price 喺阻力位上方 = distance 負)→ 唔 skip。
 *  垃圾輸入(NaN/Infinity/非 number)→ 保守唔 skip。 */
export function shouldSkipBreakoutEntry(input: BreakoutConfirmationInput): boolean {
  if (input?.direction !== 'buy' && input?.direction !== 'sell') return false;
  if (input.direction === 'buy') {
    const d = input.distanceToResistanceBps;
    if (typeof d !== 'number' || !Number.isFinite(d)) return false;
    return d > 0 && d < NEAR_SR_BPS;
  }
  const d = input.distanceToSupportBps;
  if (typeof d !== 'number' || !Number.isFinite(d)) return false;
  return d > 0 && d < NEAR_SR_BPS;
}

// ═══════════════════════════════════════════════════════════════
// Section: src/analysis/momentum-olr-conflict.ts
// ═══════════════════════════════════════════════════════════════

// ─── Momentum-OLR Conflict Gate (v2.0.870-sell-decay-attack G1) ────────
//
// 主神指令 2026-08-24: 以量化金融分析師思路（概率/分布）提升盈利，避免單向問題，
// 保持趨勢敏感。
//
// 問題: DRAM 案例——OLR BUY P(win)=63% 但 24h 動量 -7.3%。OLR 係「TP-before-SL」
// 條件概率模型，train 喺歷史分布上;當即時 24h 大勢（價格變化分布嘅近期位置）同
// OLR 方向嚴重對沖時，OLR edge 嘅可保真度下降——大勢分布對短期 mean-reversion
// 有決定性約束（趨勢市入面嘅反勢買單長期 WR 低）。
//
// 設計: soft gate——純函數，將 OLR edge 按「24h 動量與方向相反程度」打折。
//   |mom24h| < 1.5%        → ×1.00（噪音,唔懲罰）
//   |mom24h| ∈ [1.5, 4)%   → 普通 OLR ×0.80 / 強 OLR(≥60%) ×0.90
//   |mom24h| ≥ 4%          → 普通 OLR ×0.60 / 強 OLR(≥60%) ×0.75
//   順勢（動量與方向一致）→ ×1.0（方向 gate 已 cover,唔重複加碼）
//
// 呢個係「分佈」層面嘅約束: OLR 條件概率係 E[win | features]，但「當下」嘅
// 價格分佈位置（24h 動量）係先驗——兩者矛盾時 Bayes 收縮向近期動量。

/** 純函數：momentum-OLR 衝突乘數。mom24h 單位 %（正 = 向上）。
 *  side: 'buy' | 'sell'。回傳 conviction multiplier ∈ (0, 1]。 */
export function momentumOlrConflictMultiplier(
  side: 'buy' | 'sell',
  mom24hPct: number | null,
  olrPWin: number | null,
): number {
  // 冇動量數據 / 冇 OLR → 唔懲罰（保守唔誤傷）
  if (mom24hPct === null || !Number.isFinite(mom24hPct)) return 1.0;
  if (olrPWin === null || !Number.isFinite(olrPWin)) return 1.0;
  // 順勢或中性 → 唔懲罰
  const bullish = mom24hPct > 0;
  if ((side === 'buy' && bullish) || (side === 'sell' && !bullish)) return 1.0;
  const mag = Math.abs(mom24hPct);
  if (mag < 1.5) return 1.0; // 噪音範圍
  // 強 OLR（≥68%——真係好強先豁免；DRAM 63% 唔算,照懲罰）→ 懲罰減輕
  const strongOlr = olrPWin >= 0.68;
  if (mag >= 4.0) return strongOlr ? 0.75 : 0.60; // 強烈衝突
  return strongOlr ? 0.90 : 0.80;                  // 中等衝突
}

// ═══════════════════════════════════════════════════════════════
// Section: src/analysis/trend-alignment-gate.ts
// ═══════════════════════════════════════════════════════════════

/**
 * v2.0.870-P35: 順逆勢 soft gate(趨勢對齊乘數)
 *
 * 背景(主神實證):近 7 筆實盤輸錢單,開倉嗰刻 trend= bearish +
 * regime=trending_bear —— 系統明知熊市照買(刀口接刀),每筆 -6~-10%。
 * 現有閘門(conviction/EV/MAE/macro)全部管信心,冇一層管「方向 vs 趨勢」。
 *
 * 設計紀律:
 * - soft 乘數,永不 hard-block(主神教條:判斷層唔准消滅信號)
 * - Buy/Sell 完全鏡像(主神明確要求)
 * - 雙重一致:trend 同 regime 必須互證先有乘數(單一訊號 = 假動作)
 * - 缺數/unknown → ×1.0(唔干擾,cold-start 安全)
 * - env:TREND_ALIGN_GATE=false → 完全回滾
 */

export interface TrendAlignmentVerdict {
  multiplier: number;
  /** 'aligned' | 'counter' | 'neutral' */
  label: 'aligned' | 'counter' | 'neutral';
  explanation: string;
}

/** 順勢 boost / 逆勢 penalty(量化定值——1.2 俾順勢少少膽)
 * v2.0.870-P71(P6): 逆勢 penalty 0.5 → 0.1——實測 trending_bear WR 11.1%
 * EV −0.647(9 筆全蝕),×0.5 攔唔住刀口接刀。逆勢接刀懲罰要重,順勢唔郁。 */
const ALIGNED_BOOST = 1.2;
const COUNTER_PENALTY = 0.1;

export function trendAlignmentMultiplier(
  action: 'buy' | 'sell' | 'hold' | string,
  trend: string | undefined | null,
  regime: string | undefined | null,
): TrendAlignmentVerdict {
  const NEUTRAL: TrendAlignmentVerdict = { multiplier: 1.0, label: 'neutral', explanation: 'no trend/regime agreement' };
  if (!trend || !regime || typeof trend !== 'string' || typeof regime !== 'string') return NEUTRAL;
  if (action !== 'buy' && action !== 'sell') return NEUTRAL;

  const isBearConf = trend === 'bearish' && regime === 'trending_bear';
  const isBullConf = trend === 'bullish' && regime === 'trending_bull';
  if (!isBearConf && !isBullConf) return NEUTRAL;

  // trend 同 regime 已經雙重一致——睇方向
  if (isBullConf) {
    if (action === 'buy') return { multiplier: ALIGNED_BOOST, label: 'aligned', explanation: 'bullish trend + trending_bull + BUY (順勢)' };
    return { multiplier: COUNTER_PENALTY, label: 'counter', explanation: 'bullish trend + trending_bull + SELL (逆勢)' };
  }
  // isBearConf
  if (action === 'sell') return { multiplier: ALIGNED_BOOST, label: 'aligned', explanation: 'bearish trend + trending_bear + SELL (順勢)' };
  return { multiplier: COUNTER_PENALTY, label: 'counter', explanation: 'bearish trend + trending_bear + BUY (逆勢接刀)' };
}

// ═══════════════════════════════════════════════════════════════
// Section: src/analysis/boundary-align.ts
// ═══════════════════════════════════════════════════════════════

// ─── 開倉時序對齊（5m candle boundary）— v2.0.873-P9-boundary-align ──────
//
// 主神指令 2026-08-31: DRAM 連蝕研究——「驗證絕對成效, 之後先 fix」
//
// 問題 (PLAN_DRAM-exhaustion.md §4 T2, scripts/27-offset-counterfactual.ts):
//   開倉執行嗰刻喺 5m candle 入面嘅位置影響成效:
//     支尾 4-5min: avg −1.10% WR 35% 中位 −1.61% (n=68)
//     支中 3-4min: avg +1.72% WR 62%
//     支頭 0-1min: avg +0.10% (n=58)
//   分方向: BUY 支尾 −0.82% / SELL 支尾 −2.20% (兩邊都成立)
//   時序兩半: 期1 −1.70% / 期2 −0.60% (兩半都負) | 剔 outlier −1.42% (更負)
//   敏感性: ≥3.5 (+48.7%) / ≥4.0 (+75.0%) / ≥4.5 (+48.8%) —— 唔係孤立 peak
//   counterfactual: 支尾 skip Δ+75.0% / size½ Δ+37.5%
//
// 解釋 (831.md §7.2 實驗 C): 支尾急落單 → 開新支反轉; 支中落單 = 等支穩定。
//   支尾 = 距離支 close ≤1min —— 已 close candle 方向判斷已經過時 (決策用嘅
//   5m direction 喺 cycle 開始計, 執行喺支尾時個市場已經行咗成支)。
//
// 修復: 支尾 (offset ≥ tailMin) → defer 至下個 5m boundary 開頭 (≤60s)。
//   「支頭落單」= 全新支開始 —— 時間上最接近「支 close 確認」後落單。
//   純時序調整——零 look-ahead (offset 喺執行嗰刻已知)、零離場干預、唔郁 SL/TP。
//
// env: ENTRY_BOUNDARY_ALIGN=false 回滾 / ENTRY_BOUNDARY_TAIL_MIN=4 可調 (clamp [1,4])

export interface BoundaryAlignResult {
  /** 係咪需要延遲 */
  defer: boolean;
  /** 延遲毫秒 —— 至下個 5m boundary (≤ intervalMs - tailMin*60s) */
  delayMs: number;
  /** 支內位置 (分鐘, 0-5) */
  offsetMin: number;
}

/**
 * 支尾偵測——純函數, 零 I/O。
 *
 * now % intervalMs = 距支開始嘅毫秒。offsetMin ≥ tailMin → 支尾 → defer。
 * delayMs = intervalMs - offset (到下一支開頭)。
 *
 * ATTACK-HARDENING (v2.0.873-P9-boundary-align-attack):
 *   - nowMs 垃圾 (NaN/Infinity/負/0/Symbol/BigInt/object)——Number(Symbol) 會 throw →
 *     先 typeof 檢查——垃圾一律唔 defer (唔可以令執行卡死)
 *   - tailMin 垃圾 → 預設 4; clamp [1, 4] (唔可以令延遲爆炸 >60s 或閾值無效)
 *   - intervalMs 垃圾 → 預設 300_000 (5min)
 */
export function shouldDeferToBoundary(
  nowMs: number,
  opts: { tailMin?: number; intervalMs?: number } = {},
): BoundaryAlignResult {
  const now = safeNum(nowMs);
  if (now === null || now <= 0) return { defer: false, delayMs: 0, offsetMin: 0 };
  const iv = safeNum(opts.intervalMs);
  const intervalMs = iv !== null && iv >= 60_000 ? iv : 300_000;
  const tm = safeNum(opts.tailMin);
  const tailMin = tm !== null ? Math.max(1, Math.min(4, tm)) : 4;
  const offset = now % intervalMs;
  const offsetMin = offset / 60_000;
  if (offsetMin >= tailMin) {
    return { defer: true, delayMs: intervalMs - offset, offsetMin };
  }
  return { defer: false, delayMs: 0, offsetMin };
}

/** safe number 解析——Symbol/BigInt/object/array/non-finite → null（Number() 對 Symbol 會 throw）。 */
function safeNum(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const s = v.trim();
    if (s === '') return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

// ═══════════════════════════════════════════════════════════════
// Section: src/analysis/sr-size-gate.ts
// ═══════════════════════════════════════════════════════════════

// ─── S/R 距離縮 size gate — v2.0.873-P9-sr-size ─────────────────────────
//
// 主神指令 2026-08-31: 「<0.3% S/R 距離 → size×0.5」——過三關驗證絕對成效先實作
//
// 背景（36-sr-truth.ts / 37-sr-final.ts 全樣本 309 單, 零 look-ahead）:
//   831 定義 srDist% = min(entry−lo, hi−entry)/entry×100——開倉前 25×15m(6.25h)
//   candle range 極值嘅「最近距離」（雙向——support+resistance 都計, 同存檔
//   distanceToSupportBps 單向 pivot 距離唔同——存檔字段名不副實唔好用）。
//   甜區真實: <0.3% avg −0.18% / 0.3-0.7% +1.80% / 1-2% −0.72%。
//
// 三關全過（37-sr-final.ts）: SELL-only × <0.35% × size×0.5
//   關1: Δ+19.6% 命中組 avg −1.31%(WR 37%)  關2: 兩半 +15.1/+4.5%, 剔 outlier 30/30, 中位 −0.59%
//   關3: 鄰近組合全正(+12.4~+29.2%), GOLD 33% 分散
//   ⚠️ BUY-only 全負（−5.9~−42.6%）——BUY 貼 S/R 係中性/正 EV, 唔可以縮（只做 SELL）。
//   ⚠️ threshold 0.40% 急轉負（−27.5%）——0.35 係峰位前, clamp 上限 0.35。
//
// 幻覺修正不變式: 純 size 層（縮風險唔改離場/SL/TP/方向）; 冷啟動（無 15m 數據）→ 唔縮;
//   垃圾值（Symbol/NaN/負/超大）→ 中性唔縮; threshold/sizeMult env clamp。

export interface SrSizeGateResult {
  shrink: boolean;
  mult: number;
  reason: string;
}

/**
 * 831 定義嘅 S/R 距離——「開倉價距離開倉前 25×15m candle range 極值嘅最近距離」（%）。
 * highs/lows: 開倉前已 close 15m candles 嘅 high/low（升序, 每支 {h, l} 或分開兩個陣列）。
 * 零 look-ahead: caller 傳入嘅必須係開倉前已 close candle（caller 剔 in-progress）。
 * 唔足 2 支 / 垃圾 → null（保守, 唔誤傷）。
 */
export function computeSrDistancePct(
  entry: number,
  candles: Array<{ h: number; l: number } | null | undefined> | null | undefined,
): number | null {
  if (typeof entry !== 'number' || !Number.isFinite(entry) || entry <= 0) return null;
  if (!Array.isArray(candles) || candles.length < 2) return null;
  let hi = -Infinity;
  let lo = Infinity;
  let valid = 0;
  for (const c of candles) {
    if (!c || typeof c !== 'object') continue;
    const h = c.h;
    const l = c.l;
    if (typeof h !== 'number' || typeof l !== 'number' || !Number.isFinite(h) || !Number.isFinite(l)) continue;
    if (!(h > 0) || !(l > 0) || h < l) continue; // Symbol/NaN/負/倒轉 → skip
    if (h > hi) hi = h;
    if (l < lo) lo = l;
    valid++;
  }
  if (valid < 2 || !(hi > lo)) return null;
  const d = Math.min(entry - lo, hi - entry) / entry * 100;
  return Number.isFinite(d) ? d : null;
}

/**
 * S/R 距離縮 size 決策——純函數。
 *
 * 語義: side='sell' + srDistancePct < thresholdPct → shrink（size × sizeMult）。
 *   SELL-only（BUY 側驗證負——唔可以縮）; threshold 0.35 係峰位（0.40 急轉負）。
 *
 * ATTACK-HARDENING:
 *   - side 垃圾 → 唔縮（唔可以當 SELL 縮）
 *   - srDistancePct null/NaN/±Infinity/負/|值|>10 → 唔縮（冷啟動/污染——唔可以改寫 gate）
 *   - thresholdPct / sizeMult 垃圾或超出 band → 落回預設（threshold∈[0.1,0.35] / mult∈[0.1,0.9]）
 */
export function shouldShrinkSrSize(input: {
  side: 'buy' | 'sell';
  srDistancePct: number | null;
  thresholdPct?: number; // 預設 0.35
  sizeMult?: number;     // 預設 0.5
}): SrSizeGateResult {
  if (input.side !== 'sell') {
    return { shrink: false, mult: 1, reason: 'BUY 唔 apply（貼 S/R BUY 係/中性正 EV——驗證負, 唔縮）' };
  }
  const d = input.srDistancePct;
  if (d === null || !Number.isFinite(d) || d < 0 || Math.abs(d) > 10) {
    return { shrink: false, mult: 1, reason: 'S/R 距離數據缺失/無效——保守放行' };
  }
  const th = validateNum(input.thresholdPct, 0.35, 0.1, 0.35);
  const mult = validateNum(input.sizeMult, 0.5, 0.1, 0.9);
  if (d < th) {
    return { shrink: true, mult, reason: `SELL S/R 距離 ${(d * 100).toFixed(2)}% < ${(th * 100).toFixed(2)}%（貼 S/R 接刀, 歷史 avg −1.31%）→ size ×${mult}` };
  }
  return { shrink: false, mult: 1, reason: `S/R 距離 ${(d * 100).toFixed(2)}% ≥ ${(th * 100).toFixed(2)}%——放行` };
}

/** band validate——垃圾/超出 band → 預設（唔可以改寫 threshold/mult） */
function validateNum(v: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return v >= min && v <= max ? v : fallback;
}

// ═══════════════════════════════════════════════════════════════
// Section: src/analysis/position-size.ts
// ═══════════════════════════════════════════════════════════════

/**
 * v2.0.875-shrink-attack（2026-09-10, 主神「不擇手段攻擊」）:
 * POSITION_SIZE_FIXED floor + sell-cold-shrink 順勢豁免 —— 純函數 + 全面 sanitize。
 * 之前 inline 版本: userFloor 直接取自 marketAgent config **冇 sanitize** —— config 被
 * 持久化污染(負數/0/NaN/1e308/'banana'/object)會令 floor 產生負注碼 / 爆炸 margin。
 * 純函數契約: 任何 garbage 輸入 → 保守 default / 唔 crash。
 */

/** POSITION_SIZE_FIXED floor —— 用戶設定 = ground truth, shrinks 唔可縮低過佢。
 *  sanitize: userFloor 必須有限數喺 (0, 1]（0.1 = 10%）; garbage → 0.10 default。
 *  @returns resultSize >= floor ? resultSize : floor; garbage resultSize → floor 兜底。 */
export function applyPositionSizeFloor(resultSize: unknown, userFloor: unknown): number {
  // userFloor sanitize: 只接受有限數 0 < x <= 1（positionSizePct 語義 0..1）
  const rawFloor =
    typeof userFloor === 'number' && Number.isFinite(userFloor) ? userFloor : 0.10;
  const floor = Math.min(Math.max(rawFloor, 0), 1); // clamp [0,1] —— 負數→0(冇兜底), >1→1
  // resultSize sanitize: 唔係有限數 → 直接用 floor(兜底安全)
  if (typeof resultSize !== 'number' || !Number.isFinite(resultSize)) return floor;
  return resultSize >= floor ? resultSize : floor;
}

/** 順勢 SELL = 4h 動量 < 0（跌勢）。-0 / NaN / Infinity / 非 number / garbage → false(保守: 唔豁免)。 */
export function isTrendFollowingSell(m4hPct: unknown): boolean {
  if (typeof m4hPct !== 'number' || !Number.isFinite(m4hPct)) return false;
  return m4hPct < 0; // -0 < 0 === false —— -0 唔豁免(保守)
}

/**
 * v2.0.875-P9-bet-double（2026-09-11, 主神「蝕錢後注碼 ×2」構想 → V3 邏輯實驗 296 筆三關全過）:
 * 同 symbol 同方向上一筆 close 蝕 → 下一筆同向倍注 ×2(cap 0.20)。
 * 實證: V3 子集 EV +1.25%/筆 vs 全樣本 +0.74%; 8/8 symbol 乾淨; holdout +25.5pp;
 * 實盤可達(含 cooldown 攔截 + watchdog 中和) +140.7pp/30日 in-sample。
 * 純函數契約: 任何 garbage 輸入 → false(保守唔倍注) / 唔 crash。
 */
export interface PrevTradeRef {
  side?: unknown;     // 'buy' | 'sell' 白名單
  pnlPct?: unknown;   // 必須 finite number
}

/** V3 倍注決策——「最近一筆同 symbol 同 side trade 蝕」先准倍注。
 *  倍率 mult clamp [1,2]（garbage → 1.0 = 唔倍注）;
 *  cap clamp (0,0.5]（garbage → 0.20）——最終 size 唔可以超過 cap（同 winner-boost cap 0.20 對稱）。
 *  連蝕（streak≥2）由 reentry-cooldown 6h block 接管——呢度唔處理（caller 已 check shouldBlockChaseCooldown）。 */
export function shouldBetDouble(
  side: unknown,
  prev: PrevTradeRef | null | undefined,
  mult: unknown = 2.0,
  cap: unknown = 0.20,
): boolean {
  try {
    // side 白名單——garbage side 唔可以觸發
    if (side !== 'buy' && side !== 'sell') return false;
    if (!prev || typeof prev !== 'object') return false;
    // own-property + try/catch——Proxy/defineProperty getter bomb 唔可以 crash
    const has = (o: unknown, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
    if (!has(prev, 'side') || !has(prev, 'pnlPct')) return false;
    const rawSide = (prev as Record<string, unknown>)['side'];
    const pSide = typeof rawSide === 'string' ? rawSide.toLowerCase() : '';
    if (pSide !== 'buy' && pSide !== 'sell') return false;
    if (pSide !== side) return false;               // 只倍注同方向（贏單後反手唔算）
    const pnl = (prev as Record<string, unknown>)['pnlPct'];
    if (typeof pnl !== 'number' || !Number.isFinite(pnl)) return false; // garbage pnl → 保守
    if (pnl >= 0) return false;                      // 必須蝕——贏/平手 → 恢復 1×
    const m = typeof mult === 'number' && Number.isFinite(mult) ? Math.min(Math.max(mult, 1.0), 2.0) : 1.0;
    const c = typeof cap === 'number' && Number.isFinite(cap) && cap > 0 && cap <= 0.5 ? cap : 0.20;
    return m > 1.0 && c > 0;
  } catch { return false; } // getter bomb / 任何 throw → 保守唔倍注
}

/** 倍注後 size: 原 size ×mult, cap; 但**唔可以縮低過原 size**（floor 高過 cap 時倍注唔生效, 唔會誤縮）。
 *  resultSize garbage/≤0 → 原樣返回（唔可以無中生有——0 負 size 唔郁）。 */
export function applyBetDoubleSize(resultSize: unknown, mult: unknown = 2.0, cap: unknown = 0.20): number {
  if (typeof resultSize !== 'number' || !Number.isFinite(resultSize) || resultSize <= 0) {
    return typeof resultSize === 'number' && Number.isFinite(resultSize) ? resultSize : 0.10;
  }
  const m = typeof mult === 'number' && Number.isFinite(mult) ? Math.min(Math.max(mult, 1.0), 2.0) : 1.0;
  const c = typeof cap === 'number' && Number.isFinite(cap) && cap > 0 && cap <= 0.5 ? cap : 0.20;
  const boosted = Math.min(resultSize * m, c);
  return Math.max(boosted, resultSize); // 只放大唔收縮
}

// ═══════════════════════════════════════════════════════════════
// Section: src/analysis/side-balance-monitor.ts
// ═══════════════════════════════════════════════════════════════

// ─── Side-Balance Monitor (v2.0.870-sell-decay-attack G2) ──────────────
//
// 主神指令 2026-08-24: 「避免再次出現單向問題」——系統性防禦。
//
// 問題: 近 90 單 100% BUY 零 SELL——單向失衡 4 日冇人察覺（除咗主神手動睇）。
//
// 設計: 純函數，監測最近 N 個 real trades 嘅 side 比例。當單側佔 ≥ threshold
// （預設 90%）且另一側喺窗口內 0 嘗試 → 判定 extreme 失衡 → caller 觸發警告
// （observability + 提示 sell 播種狀態）。唔自動強制開另一側（單邊牛市賣真係
// 難——強制 = 逆勢接刀），但係失衡要 LOUD——唔可以再靜靜地 4 日冇人知。

export interface SideBalanceSnapshot {
  /** 分析窗口 trade 數 */
  windowN: number;
  buyCount: number;
  sellCount: number;
  /** buy 佔比 (0-1) */
  buyShare: number;
  /** 'extreme_buy' | 'extreme_sell' | 'balanced' */
  state: 'extreme_buy' | 'extreme_sell' | 'balanced';
}

/** 純函數：分析最近 trades 嘅側邊平衡。trades 係最近 windowN 個已關倉 trade
 *  （任何排序，count 唔依賴順序）。threshold: 單側佔比 ≥ threshold 且另一側
 *  0 → extreme（預設 0.90）。窗口太少（<5）→ balanced（樣本不足唔報警）。 */
export function analyzeSideBalance(
  trades: Array<{ side: 'buy' | 'sell' }>,
  windowN = 20,
  threshold = 0.90,
): SideBalanceSnapshot {
  const n = trades.length;
  if (n < 5) return { windowN: n, buyCount: 0, sellCount: 0, buyShare: 0.5, state: 'balanced' };
  const buyCount = trades.filter(t => t.side === 'buy').length;
  const sellCount = n - buyCount;
  const buyShare = buyCount / n;
  const majorityShare = Math.max(buyShare, 1 - buyShare);
  const minorityCount = Math.min(buyCount, sellCount);
  if (majorityShare >= threshold && minorityCount === 0) {
    return {
      windowN: n,
      buyCount,
      sellCount,
      buyShare,
      state: buyShare > 0.5 ? 'extreme_buy' : 'extreme_sell',
    };
  }
  return { windowN: n, buyCount, sellCount, buyShare, state: 'balanced' };
}

/** v2.0.870-P3: 硬性 SELL 探索——extreme_buy 失衡時,range(均值回歸)市場
 *  近阻力位 → 強制 SELL(分布層對沖)。
 *
 *  量化金融設計(避免「強制 = 逆勢接刀」嘅 G2 原限制):
 *    - 只喺 extreme_buy(最近 20 單 ≥90% BUY 且 0 SELL)時觸發——斬斷 100% BUY 死循環
 *    - 只喺 range 市場(mean_reverting / low_volatility)——均值回歸有 edge,
 *      唔係 trending_bull(追漲市場逆勢 sell = 送死)
 *    - 只喺近阻力位(positionInRange > 0.65)——均值回歸話「阻力位回落」,
 *      唔係喺 support 位追跌
 *
 *  呢個係分布層對沖(補 sell 樣本回 OLR),唔係 signal 層強制——只適用於
 *  有均值回歸 edge 嘅 range 市場,trending_bull 照樣 BUY。垃圾輸入保守(唔觸發)。 */
export function shouldForceSellOnImbalance(
  sideBalance: SideBalanceSnapshot | null | undefined,
  regime: string | null | undefined,
  positionInRange: number,
): boolean {
  if (!sideBalance || sideBalance.state !== 'extreme_buy') return false;
  const isRange = regime === 'mean_reverting' || regime === 'low_volatility';
  if (!isRange) return false;
  if (typeof positionInRange !== 'number' || !Number.isFinite(positionInRange)) return false;
  return positionInRange > 0.65;
}

// ═══════════════════════════════════════════════════════════════
// Section: src/analysis/e3-edge-explore.ts
// ═══════════════════════════════════════════════════════════════

/**
 * v2.0.875-E3-EDGE-EXPLORE（2026-09-11, 主神「exploration trade 冇做到本分」+ 邏輯實驗驗證）:
 * E3+ Edge 定義: 近 3 日該 asset 同方向成交 ≥2 筆 且 net pnl > 0, 且 4h 動量支持
 * （跌勢 m4h<0 → buy(買dip) / 升勢 m4h>0 → sell(賣rip)）。
 * 實驗: realTrades 289 筆零 look-ahead — E3+ 命中 52 筆 avg +2.42% vs baseline +0.84%
 * （Δ+1.58pp）、兩半正（前 +4.10% / 後 +0.74%）、6/7 symbol 正。
 * 純函數: garbage 輸入 → null / false（唔 crash 唔亂開）。
 */

export interface E3TradeRef {
  closedAt?: unknown;
  side?: unknown;
  pnlPct?: unknown;
}

/** 近 3 日窗（ms） */
export const E3_WINDOW_MS = 3 * 24 * 3600 * 1000;

/** E3+ 最小 net edge(margin fraction)——denormal/噪音級微利(1e-300)唔可以當 edge(頂尖量化師: 訊號要 significant)。 */
export const E3_MIN_NET_PCT = 0.005; // ≥0.5% margin

/**
 * 對某 asset 嘅近 3 日成交, 判斷 E3+ edge 方向。
 * @param recent 該 asset 最近成交（要含 closedAt/side/pnlPct, 由 caller 過濾「開倉前已知」）
 * @param m4hPct 開倉時 4h 動量 %（fraction→ 傳 % 數值 e.g. -1.3 = 跌 1.3%）; null/垃圾 → 冇 m4 支持 → null
 * @returns 'buy' | 'sell' | null（冇 E3+ edge）
 */
export function findE3PlusSide(recent: E3TradeRef[], m4hPct: unknown): 'buy' | 'sell' | null {
  if (!Array.isArray(recent)) return null;
  let buyN = 0, buyNet = 0, sellN = 0, sellNet = 0;
  for (const t of recent) {
    if (typeof t !== 'object' || t === null) continue;
    // A2-attack(2026-09-11): 垃圾 pnl(NaN/Infinity/string/null)→ 唔可以計入樣本數(n)——否則 n≥2 錯判
    const pnl = t.pnlPct;
    if (typeof pnl !== 'number' || !Number.isFinite(pnl)) continue;
    const side = typeof t.side === 'string' ? t.side.toLowerCase() : '';
    if (side === 'buy') { buyN++; buyNet += pnl; }
    else if (side === 'sell') { sellN++; sellNet += pnl; }
  }
  // 4h 動量支持: m4h<0 → 跌勢 買dip; m4h>0 → 升勢 賣rip。garbage/null/-0 → 唔支持
  const m4 = typeof m4hPct === 'number' && Number.isFinite(m4hPct) ? m4hPct : null;
  if (m4 === null || m4 === 0) return null;
  // E3+: 同方向 ≥2 筆 且 net ≥ 0.5% margin(顯著——denormal/噪音微利唔算) + m4 支持
  if (m4 < 0 && buyN >= 2 && buyNet >= E3_MIN_NET_PCT) return 'buy';
  if (m4 > 0 && sellN >= 2 && sellNet >= E3_MIN_NET_PCT) return 'sell';
  return null;
}

/** Cooldown: 同 asset 最近 E3 開倉後 windowMs 內唔再開（防 churn）。垃圾 ts → false(唔開)。 */
export function shouldCooldown(lastOpenTs: unknown, now: number, windowMs: number = 12 * 3600 * 1000): boolean {
  // A3-attack(2026-09-11): now 異常(0/負/NaN/Infinity/未來極端 1e308)→ 保守 cooldown(唔會喺異常時亂開)
  if (typeof now !== 'number' || !Number.isFinite(now) || now <= 0) return true;
  if (now < 1e11 || now > 9e15) return true; // epoch 合理範圍(1973-2255)——注入極端 → 保守
  // windowMs 垃圾(0/負/NaN)→ 用 default 12h(唔可以令 cooldown 失效)
  const w = typeof windowMs === 'number' && Number.isFinite(windowMs) && windowMs > 0 ? windowMs : 12 * 3600 * 1000;
  // undefined/null/0 = 未開過 → 唔 cooldown(可以開); 其他 garbage(string/NaN/Infinity)→ 保守 cooldown(唔亂開)
  if (lastOpenTs === undefined || lastOpenTs === null) return false;
  if (typeof lastOpenTs !== 'number' || !Number.isFinite(lastOpenTs)) return true;
  const ts = lastOpenTs as number;
  if (ts <= 0) return false;
  return now - ts < w;
}

/** E3 開倉 thesis 生成（簡潔, 俾 exploration trade 用）。 */
export function buildE3Thesis(sym: string, side: 'buy' | 'sell', netPct: number, nTrades: number): string {
  const s = String(sym ?? '').split(':').pop() ?? String(sym ?? '');
  return `[E3-edge-explore] ${s} 近3日 ${String(side).toUpperCase()} ${nTrades} 筆 net ${netPct >= 0 ? '+' : ''}${netPct.toFixed(1)}% — exploration 試水(細倉), gates 已過`;
}

// ═══════════════════════════════════════════════════════════════
// Section: src/analysis/trade-frequency-leak.ts
// ═══════════════════════════════════════════════════════════════

/**
 * trade-frequency-leak.ts —— PLAN_trade-frequency-leak（2026-09-18, 主神批）
 *
 * 背景（數據實證, realTrades 304 單）:
 *   「同 symbol 前 60min 已開過單」= 重複追單 = 蝕錢模式:
 *     MED density（第2/3單）:  WR 38% / avg −1.68% / payoff 0.43
 *     LOW  density（第一單）:  WR 58% / avg +0.92% / payoff 1.13
 *   精修規則「density≥1 ∧ 前1h有蝕單」: 12 單 Σ −27.47%（全負）, 零誤傷
 *   （所有 >3% 大贏單都係 prev_losing=False——唔會被誤閂, bnb +5.25% 前單 +0.2% 安全）
 *
 * 設計（soft——唔 hard block）:
 *   開倉時, 同 symbol 前 windowMs 內已開倉 ≥1 單 且 嗰啲單有蝕（≤0）
 *   → confidence × DENSITY_MULT（default 0.75）——折讓後唔夠 threshold 自然唔開,
 *     大 winner 照可入（soft gate 精神, 831「soft 優先 block 最後」）。
 *
 * env（可回滾）:
 *   TRADE_FREQ_LEAK_DISABLE=true   完全關閉
 *   TRADE_FREQ_LEAK_MULT=0.75      折讓強度（clamp [0.5, 1.0]）
 *   TRADE_FREQ_LEAK_WINDOW_MS=3600000（1h）
 */
export const TRADE_FREQ_LEAK_WINDOW_DEFAULT = 3_600_000; // 1h
export const TRADE_FREQ_LEAK_MULT_DEFAULT = 0.75;

export interface LeakTrade {
  openedAt?: unknown;
  pnlPct?: unknown;
  symbol?: unknown;
}

export interface FrequencyLeakVerdict {
  multiplier: number;
  leak: boolean;
  priorLosing: boolean;
  reason: string | null;
}

function finiteNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * 純函數——判斷「同 symbol 前 windowMs 內重複開倉 且 前一單蝕」折讓。
 * 零 look-ahead（只用已 close 單）; 全部 sanitize——垃圾/缺失 → 中性（唔干擾）。
 */
export function frequencyLeakMultiplier(
  closed: readonly LeakTrade[] | LeakTrade[] | null | undefined,
  symbol: string,
  now: number,
  windowMs: number = TRADE_FREQ_LEAK_WINDOW_DEFAULT,
  mult: number = TRADE_FREQ_LEAK_MULT_DEFAULT,
): FrequencyLeakVerdict {
  const safeMult = Number.isFinite(mult) ? Math.min(1, Math.max(0.5, mult)) : TRADE_FREQ_LEAK_MULT_DEFAULT;
  const safeWindow = Number.isFinite(windowMs) && windowMs > 0 ? Math.min(windowMs, 86_400_000) : TRADE_FREQ_LEAK_WINDOW_DEFAULT; // clamp ≤24h
  if (!Array.isArray(closed)) return { multiplier: 1, leak: false, priorLosing: false, reason: null };
  if (typeof symbol !== 'string' || symbol.length === 0) return { multiplier: 1, leak: false, priorLosing: false, reason: null };
  const symNorm = symbol.toLowerCase();
  let priorLosing = false;
  let anyPrior = false;
  for (const t of closed) {
    if (!t || typeof t !== 'object') continue
    // v2.0.906-P9-attack7(A1): closed 元素可係 Proxy getter-bomb（持久化/API 污染）→
    // 讀 field 時 throw 會 kill 成個 gate——逐元素 try/catch, 毒元素 skip（唔 crash, 唔影響其餘）。
    let tSym: unknown, tOpened: unknown, tPnl: unknown
    try {
      tSym = (t as any).symbol
      tOpened = (t as any).openedAt
      tPnl = (t as any).pnlPct
    } catch { continue } // getter-trap → skip 該元素
    if (typeof tSym !== 'string') continue
    if (tSym.toLowerCase() !== symNorm) continue
    const opened = finiteNum(tOpened)
    if (opened === null) continue
    const ago = now - opened
    if (ago > 0 && ago <= safeWindow) {
      anyPrior = true
      const p = finiteNum(tPnl)
      if (p !== null && p <= 0) { priorLosing = true; break }
    }
  }
  if (anyPrior && priorLosing) {
    return { multiplier: safeMult, leak: true, priorLosing: true, reason: 'repeat-open within window & prior losing' };
  }
  return { multiplier: 1, leak: anyPrior, priorLosing, reason: null };
}
