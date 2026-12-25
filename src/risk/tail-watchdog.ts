// risk/tail-watchdog.ts — per-symbol tail-event watchdog (production).
//
// 初衷 (audit C production 版, 2026-09-08): 系統無全局 mean 漂移(328 筆 0 警報),
// 但 4 筆大蝕(SNDK/SKHX/SILVER)係「單 symbol 尾部事件」——「知道何時不可信」
// 必須喺 symbol 層。觸發 = 統計尾部事件(唔係連輸反應),遲滯狀態機(升級快回復慢)。
//
// 時間窗設計(量化): tail 事件帶時間戳——低頻 symbol(SNDK 幾日一單)唔可以用
// 純筆數窗(幾日冇交易 tail 會滑出窗 → 過早回復)。用「最近 T 小時內尾部數」+
// 「回復需最少觀察時長」——高低頻 symbol 一致。
//
// 輸出動作(production 接入, env 可控):
//   normal        → 照常(sizeMultiplier 1)
//   caution       → 新倉 size × 0.5(降注,唔 block)
//   observe-only  → 唔開新倉(僅觀察)
//   recovery-check→ 唔開新倉(等回復證明)
//
// 數據: 只用 REAL resolved pnl(shadow 有固定 SL/TP 分佈,會誤導尾部判斷)。

function parseBoolEnv(v: string | undefined, def: boolean): boolean {
  if (v === undefined || v.trim() === '') return def;
  return v.trim().toLowerCase() === 'true';
}

export type TailState = 'normal' | 'caution' | 'observe-only' | 'recovery-check';

export const tailWatchdogConfig = {
  enabled: parseBoolEnv(process.env['TAIL_WATCHDOG_ENABLED'], true),
  /** 評估窗(recent N resolved trades per symbol) */
  window: Math.max(5, Math.min(100, Number(process.env['TAIL_WATCHDOG_WINDOW']) || 20)),
  /** 尾部事件閾值: margin pnlPct < 此值 計一單尾部(10x 下 -8% margin = 0.8% price 逆向) */
  tailThreshold: Number(process.env['TAIL_WATCHDOG_TAIL_PCT']) >= 0 ? (Number(process.env['TAIL_WATCHDOG_TAIL_PCT']) / 100) : -0.08,
  /** 窗內 ≥ N 個尾部事件 → caution */
  tailEventsToCaution: Math.max(1, Math.min(10, Number(process.env['TAIL_WATCHDOG_TAIL_N']) || 2)),
  /** 單筆嚴重尾部(超正常 SL 範圍, 11% margin)→ 直接 caution(唔使等兩次) */
  severeTailPct: Number(process.env['TAIL_WATCHDOG_SEVERE_PCT']) >= 0 ? (Number(process.env['TAIL_WATCHDOG_SEVERE_PCT']) / 100) : -0.11,
  /** observe-only 後連續 ≥ N 筆「無尾部」→ recovery-check */
  recoveryClean: Math.max(5, Math.min(100, Number(process.env['TAIL_WATCHDOG_RECOVERY_CLEAN']) || 15)),
  /** recovery-check 持續 ≥ N 筆乾淨 → normal */
  recoveryConfirm: Math.max(1, Math.min(50, Number(process.env['TAIL_WATCHDOG_RECOVERY_CONFIRM']) || 3)),
  /** 低頻 symbol 防護: 回復最低觀察時長(ms)——唔單靠筆數(幾日冇交易會過早回復) */
  recoveryMinMs: Math.max(1, Number(process.env['TAIL_WATCHDOG_RECOVERY_MIN_HOURS']) || 48) * 3_600_000,
  /** v2.0.888-timeout-adjust（主神「48h/96h 太保守,6h/24h就差唔多」）:
   *  時間退化死鎖解除——observe-only → recovery-check 6h;
   *  recovery-check → normal 24h。獨立參數,唔郁 recoveryMinMs(48h,caution 有 trading 回復時間窗用) */
  observeRecoveryMs: Math.max(1, Number(process.env['TAIL_WATCHDOG_OBSERVE_RECOVERY_HOURS']) || 6) * 3_600_000,
  recoveryToNormalMs: Math.max(1, Number(process.env['TAIL_WATCHDOG_NORMAL_RECOVERY_HOURS']) || 24) * 3_600_000,
  /** 時間窗: 最近 T ms 內尾部數(補低頻 symbol 嘅筆數窗失效) */
  tailTimeWindowMs: Math.max(1, Number(process.env['TAIL_WATCHDOG_TAIL_TIME_WINDOW_HOURS']) || 72) * 3_600_000,
} as const;

export interface SymbolWatch {
  history: Array<[number, number]>; // [margin pnlPct, epoch ms](最多 window×2)
  state: TailState;
  tailEventsSinceState: number;
  cleanSinceCaution: number;        // caution/observe 期內連續乾淨筆數
  cleanSinceEpoch: number;          // 最後一個尾部事件嘅 epoch(回復計時基準)
  lastStateEpoch: number;           // 進入現狀態嘅 epoch
}

export interface TailWatchStatus {
  symbol: string;
  state: TailState;
  windowAvgPct: number;
  tailCount: number;
  historyN: number;
  sizeMultiplier: number; // normal=1, caution=0.5, else=0
  tradeable: boolean;     // normal/caution 可開倉(caution 降注); observe/recovery 唔開
}

/** 純函數: 由一筆 pnl + epoch 更新 watch 狀態(單一 source of truth,可測) */
export function advanceWatch(w: SymbolWatch, pnlPct: number, ts: number): SymbolWatch {
  const next: SymbolWatch = {
    history: [...w.history, [pnlPct, ts] as [number, number]].slice(-tailWatchdogConfig.window * 2),
    state: w.state,
    tailEventsSinceState: w.tailEventsSinceState,
    cleanSinceCaution: w.cleanSinceCaution,
    cleanSinceEpoch: w.cleanSinceEpoch,
    lastStateEpoch: w.lastStateEpoch,
  };
  if (next.state !== w.state) next.lastStateEpoch = ts;

  const H = next.history;
  const window = tailWatchdogConfig.window;
  const recent = H.slice(-window);
  const tailCount = recent.filter(([p]) => p < tailWatchdogConfig.tailThreshold).length;
  // 時間窗尾部數(補低頻): 最近 tailTimeWindowMs 內嘅尾部
  const timeTailCount = H.filter(([p, t]) => p < tailWatchdogConfig.tailThreshold && ts - t <= tailWatchdogConfig.tailTimeWindowMs).length;

  const isTail = pnlPct < tailWatchdogConfig.tailThreshold;
  if (isTail) {
    next.tailEventsSinceState += 1;
    next.cleanSinceCaution = 0; // 尾部中斷回復證明
    next.cleanSinceEpoch = ts;
  } else {
    next.cleanSinceCaution += 1;
  }

  switch (w.state) {
    case 'normal':
      // tail 就係信號: 筆數窗 ≥2 / 時間窗 ≥2(低頻) / 單筆嚴重尾部
      if (tailCount >= tailWatchdogConfig.tailEventsToCaution || timeTailCount >= tailWatchdogConfig.tailEventsToCaution || pnlPct < tailWatchdogConfig.severeTailPct) {
        next.state = 'caution';
        next.tailEventsSinceState = tailCount;
      }
      break;
    case 'caution':
      if (isTail) {
        next.state = 'observe-only'; // 持續 → 升級
      } else if (next.cleanSinceCaution >= window && ts - next.cleanSinceEpoch >= tailWatchdogConfig.recoveryMinMs) {
        next.state = 'normal';
        next.tailEventsSinceState = 0;
      }
      break;
    case 'observe-only':
      // v2.0.888-timeout-adjust: 6h 時間退化(有 close 路徑同 advanceByTime 一致)
      if (next.cleanSinceCaution >= tailWatchdogConfig.recoveryClean && ts - next.cleanSinceEpoch >= tailWatchdogConfig.observeRecoveryMs) {
        next.state = 'recovery-check';
      }
      break;
    case 'recovery-check':
      if (isTail) {
        next.state = 'observe-only'; // 回復失敗 → 跌返
      } else if (next.cleanSinceCaution >= tailWatchdogConfig.recoveryClean + tailWatchdogConfig.recoveryConfirm && ts - next.cleanSinceEpoch >= tailWatchdogConfig.recoveryToNormalMs) {
        next.state = 'normal';
        next.tailEventsSinceState = 0;
        next.cleanSinceCaution = 0;
      }
      break;
  }
  return next;
}

/**
 * v2.0.888-tail-watchdog-fix（主神「超過一整日冇 trade——檢查三次揾唔到」）:
 * observe-only / recovery-check 死鎖——兩個狀態唔開倉 → 冇新 close → cleanSinceCaution 永唔升
 * → recovery(要 clean≥15)永不觸發 → 永久卡死（BTC 08-21 尾事件卡到 09-14 = 24 日!）。
 * 時間退化（純時間,唔依賴新 close）: 距最後尾事件 ≥ observeRecoveryMs(6h) → recovery-check;
 * ≥ recoveryToNormalMs(24h) → normal。同 shadow read-time decay 先例一致（唔 mutate 都 OK,statusOf 讀時退化）。
 * v2.0.888-timeout-adjust: 48h/96h → 6h/24h（主神裁決,太保守唔啱死鎖解除）
 */
export function advanceByTime(w: SymbolWatch, ts: number): SymbolWatch {
  if (!Number.isFinite(ts)) return w;
  const e = w.cleanSinceEpoch;
  if (!Number.isFinite(e)) return w;
  const dt = ts - e;
  let state: SymbolWatch['state'] = w.state;
  let lastStateEpoch = w.lastStateEpoch;
  // chain 退化(唔可以一次只退一級就 return): observe-only → recovery-check → normal
  if (state === 'observe-only' && dt >= tailWatchdogConfig.observeRecoveryMs) {
    state = 'recovery-check';
    lastStateEpoch = ts;
  }
  if (state === 'recovery-check' && dt >= tailWatchdogConfig.recoveryToNormalMs) {
    state = 'normal';
    lastStateEpoch = ts;
  }
  if (state === w.state) return w;
  return { ...w, state, lastStateEpoch, cleanSinceCaution: state === 'normal' ? 0 : w.cleanSinceCaution };
}

export function statusOf(symbol: string, w: SymbolWatch, ts = Date.now()): TailWatchStatus {
  const eff = advanceByTime(w, ts); // 讀時退化——observe-only 卡死嘅 symbol 自動按時間回復(唔 mutate)
  const recent = eff.history.slice(-tailWatchdogConfig.window);
  const avgWin = recent.length > 0 ? recent.reduce((s, [p]) => s + p, 0) / recent.length : 0;
  const tailCount = recent.filter(([p]) => p < tailWatchdogConfig.tailThreshold).length;
  const sizeMultiplier = eff.state === 'normal' ? 1 : eff.state === 'caution' ? 0.5 : 0;
  return {
    symbol,
    state: eff.state,
    windowAvgPct: avgWin * 100,
    tailCount,
    historyN: w.history.length,
    sizeMultiplier,
    // v2.0.888-tail-watchdog-fix: tradeable 必須用退化後 eff.state(唔係原 w.state)——
    // 否則 state 退到 normal 但 executeTrade 仍睇 w.state=observe-only → 死鎖冇解
    tradeable: eff.state === 'normal' || eff.state === 'caution',
  };
}

export class TailWatchdog {
  private watches = new Map<string, SymbolWatch>();
  /** P3(2026-09-08): 歷史回填 checkpoint——已 seed 嘅最後 closedAt(ms),重啟唔重複 replay */
  private seededUntil = 0;

  createOrGet(symbol: string): SymbolWatch {
    let w = this.watches.get(symbol);
    if (!w) { w = { history: [], state: 'normal', tailEventsSinceState: 0, cleanSinceCaution: 0, cleanSinceEpoch: 0, lastStateEpoch: 0 }; this.watches.set(symbol, w); }
    return w;
  }

  /** 每筆 REAL resolved pnl 餵入(production: real close 處 call) */
  consumePnl(symbol: string, pnlPct: number, ts = Date.now()): TailWatchStatus {
    // ATTACK-round: NaN/Infinity/string pnl 唔可以入 history(污染 windowAvg/tailCount)
    if (!Number.isFinite(pnlPct)) return statusOf(symbol, this.createOrGet(symbol)); // skip 污染
    const w = this.createOrGet(symbol);
    // ATTACK-round(時鐘跳變 DoS): ts 向前大跳(時鐘異常/注入)→ 之後正常 ts − cleanSinceEpoch
    // 變負 → 回復判斷(ts − epoch >= recoveryMinMs)永遠唔達標 → symbol 永久觀察。monotonic clamp:
    // ts 唔可以倒退(取 max(lastStateEpoch+1, ts)),防「後續正常時間被誤判為過去」。
    const safeTs = Number.isFinite(ts) ? Math.max(ts, w.lastStateEpoch + 1, 1) : Math.max(w.lastStateEpoch + 1, Date.now());
    if (!tailWatchdogConfig.enabled) return statusOf(symbol, w);
    // v2.0.888-tail-watchdog-fix: 寫時退化——observe-only/recovery-check 卡死解除(先時間退化再 advance)
    const timeAdvanced = advanceByTime(w, safeTs);
    const next = advanceWatch(timeAdvanced, pnlPct, safeTs);
    this.watches.set(symbol, next);
    // It is in the closed trades as well: without this the next start counted it a second time, and one loss
    // became two, which locks the market.
    this.seededUntil = Math.max(this.seededUntil, safeTs);
    return statusOf(symbol, next, safeTs);
  }

  /**
   * P3(2026-09-08, 主神「修正完仲係咁」揭穿): 冷啟動歷史回填——用 realTrades 歷史 replay,
   * 令「大蝕史」(SNDK −18.2% 等修復前 close)入監控 → 該 symbol 自動 caution/observe →
   * 追高/反手倉唔會再無鎖開。(09-08 BUY SNDK −4.4% 正正因為 SNDK 歷史未入 watchdog)。
   * IDEMPOTENT: 只 replay closedAt > seededUntil;seededUntil 持久化(save/load),重啟唔重複。
   * @returns 實際 seed 咗幾多筆
   */
  seedFromTrades(trades: Array<{ closedAt?: number; pnlPct?: number; symbol?: string }>): number {
    if (!Array.isArray(trades)) return 0;
    const now = Date.now();
    const pending = trades
      .filter((t) => t && t.closedAt != null && Number.isFinite(t.closedAt) && t.closedAt > this.seededUntil && t.closedAt <= now + 5_000
        && Number.isFinite(t.pnlPct) && typeof t.symbol === 'string')
      .sort((a, b) => (a.closedAt as number) - (b.closedAt as number));
    for (const t of pending) this.consumePnl(t.symbol as string, t.pnlPct as number, t.closedAt as number);
    if (pending.length > 0) { const last = pending[pending.length - 1]; const c = last && last.closedAt; if (c !== undefined && c !== null) this.seededUntil = Math.max(this.seededUntil, c); }
    return pending.length;
  }

  /** P3: 已 seed 嘅 checkpoint(診斷用) */
  seededCheckpoint(): number { return this.seededUntil; }

  getStatus(symbol: string): TailWatchStatus {
    return statusOf(symbol, this.createOrGet(symbol));
  }

  getAll(): Array<{ symbol: string } & Omit<TailWatchStatus, 'symbol'>> {
    const out: Array<{ symbol: string } & Omit<TailWatchStatus, 'symbol'>> = [];
    for (const [sym, w] of this.watches) {
      const s = statusOf(sym, w);
      out.push({ symbol: sym, state: s.state, windowAvgPct: s.windowAvgPct, tailCount: s.tailCount, historyN: s.historyN, sizeMultiplier: s.sizeMultiplier, tradeable: s.tradeable });
    }
    return out;
  }

  sizeMultiplier(symbol: string): number {
    return this.getStatus(symbol).sizeMultiplier;
  }

  tradeable(symbol: string): boolean {
    return this.getStatus(symbol).tradeable;
  }

  /** 持久化(狀態 + 最近歷史,重啟唔 reset) */
  save(): string {
    const obj: Record<string, { history: Array<[number, number]>; state: TailState; t: number; c: number; e: number; s: number }> = {};
    for (const [sym, w] of this.watches) {
      obj[sym] = { history: w.history.slice(-tailWatchdogConfig.window), state: w.state, t: w.tailEventsSinceState, c: w.cleanSinceCaution, e: w.cleanSinceEpoch, s: w.lastStateEpoch };
    }
    return JSON.stringify({ seededUntil: this.seededUntil, watches: obj });
  }

  load(json: string): void {
    try {
      const data = JSON.parse(json);
      if (Number.isFinite(data?.seededUntil)) this.seededUntil = data.seededUntil;
      const src = (data && data.watches && typeof data.watches === 'object') ? data.watches : data;
      for (const [sym, v] of Object.entries(src as Record<string, any>)) {
        if (typeof sym !== 'string' || !v || typeof v !== 'object') continue;
        const state: TailState = ['normal', 'caution', 'observe-only', 'recovery-check'].includes(v.state) ? v.state : 'normal';
        const history = Array.isArray(v.history)
          ? (v.history.filter((x: any) => Array.isArray(x) && Number.isFinite(x[0]) && Number.isFinite(x[1])).slice(-tailWatchdogConfig.window) as Array<[number, number]>)
          : [];
        this.watches.set(sym, {
          history, state,
          tailEventsSinceState: Number.isFinite(v.t) ? v.t : 0,
          cleanSinceCaution: Number.isFinite(v.c) ? v.c : 0,
          cleanSinceEpoch: Number.isFinite(v.e) ? v.e : 0,
          lastStateEpoch: Number.isFinite(v.s) ? v.s : 0,
        });
      }
    } catch { /* corrupt → start empty(安全) */ }
  }
}
