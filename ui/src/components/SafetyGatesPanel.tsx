import { useMemo, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import type { ArchitectureResponse } from '../types';

interface SafetyGatesPanelProps {
  architecture: ArchitectureResponse | null;
}

const BPS = 10_000;
const HL_STOP_LOSS_BPS = 200;
const HL_TAKE_PROFIT_BPS = 500;
const PROTECTION_MAX_STOP_BPS = 1_000;
const HL_LIQUIDATION_BUFFER_BPS = 1_000;

function computePreview(atrBps: number, leverage: number, maxLeverage: number, takerFeeBps: number) {
  const stopLossBps = Math.min(PROTECTION_MAX_STOP_BPS, Math.max(HL_STOP_LOSS_BPS, Math.round(4 * atrBps)));
  const takeProfitBps = Math.round((stopLossBps * HL_TAKE_PROFIT_BPS) / HL_STOP_LOSS_BPS);
  const sizeBps = Math.min(10_000, Math.floor((10_000 * HL_STOP_LOSS_BPS) / stopLossBps));
  const mmrBps = Math.ceil(BPS / (2 * Math.max(1, maxLeverage)));
  const mmr = mmrBps / BPS;
  const fee = takerFeeBps / BPS;
  const longLiq = (1 - 1 / leverage + fee) / (1 - mmr);
  const shortLiq = (1 + 1 / leverage - fee) / (1 + mmr);
  const bufferedStop = (stopLossBps / BPS) * (1 + HL_LIQUIDATION_BUFFER_BPS / BPS);
  const clearsStop = longLiq < 1 - bufferedStop && shortLiq > 1 + bufferedStop;
  return { stopLossBps, takeProfitBps, sizeBps, mmrBps, longLiq, shortLiq, clearsStop };
}

export function SafetyGatesPanel({ architecture }: SafetyGatesPanelProps) {
  const [atrBps, setAtrBps] = useState(80);
  const [leverage, setLeverage] = useState(5);
  const [maxLeverage, setMaxLeverage] = useState(20);

  const takerFeeBps = architecture?.execution.costModel.takerFeeBps ?? 4.5;
  const calc = useMemo(
    () => computePreview(atrBps, leverage, maxLeverage, Math.ceil(takerFeeBps)),
    [atrBps, leverage, maxLeverage, takerFeeBps],
  );

  const exec = architecture?.execution;
  const quant = architecture?.quant;

  return (
    <div className="panel-body">
      <div className="card-grid">
        <section className="card">
          <div className="section-header">
            <h2>Hyperliquid Execution Rails</h2>
            <span className="badge ok">
              <ShieldCheck size={13} aria-hidden="true" />
              Hardened
            </span>
          </div>
          <dl className="kv-list">
            <div className="kv-item">
              <dt>Margin Mode</dt>
              <dd>{exec?.marginMode ?? 'isolated'}</dd>
            </div>
            <div className="kv-item">
              <dt>Nonce Store</dt>
              <dd>{exec?.hlNonceStore ?? 'monotonic-atomic'}</dd>
            </div>
            <div className="kv-item">
              <dt>MATS cloid Prefix</dt>
              <dd>{exec?.cloidPrefix ?? '0x6d617473'}</dd>
            </div>
            <div className="kv-item">
              <dt>Open Orders Endpoint</dt>
              <dd>{exec?.frontendOpenOrders === false ? 'openOrders' : 'frontendOpenOrders'}</dd>
            </div>
            <div className="kv-item">
              <dt>Taker Fee</dt>
              <dd>{takerFeeBps} bps</dd>
            </div>
            <div className="kv-item">
              <dt>HL Funding Interval</dt>
              <dd>{exec?.costModel.fundingSettlementHours ?? 1}h</dd>
            </div>
          </dl>
        </section>

        <section className="card">
          <h2>Falsified Exit Governance</h2>
          <dl className="kv-list">
            <div className="kv-item">
              <dt>giveback-cut</dt>
              <dd className={quant?.givebackCutEnabled ? 'warn' : 'pos'}>
                {quant?.givebackCutEnabled ? 'ENABLED (opt-in)' : 'DISABLED (default)'}
              </dd>
            </div>
            <div className="kv-item">
              <dt>breakeven-protection</dt>
              <dd className={quant?.breakevenProtectionEnabled ? 'warn' : 'pos'}>
                {quant?.breakevenProtectionEnabled ? 'ENABLED (opt-in)' : 'DISABLED (default)'}
              </dd>
            </div>
          </dl>
          <p className="kpi-sub" style={{ margin: 0 }}>
            Strict O[i+1] 15m backtests across 74 + 40 brand-new coins falsified premature giveback/profit capping (−18.47 to −34.82 bps vs Exit-NoCap). Both remain opt-in only.
          </p>
        </section>
      </div>

      <section className="card">
        <h2>Isolated Leverage &amp; Volatility Protection Calculator</h2>
        <div className="kpi-grid">
          <div className="field" style={{ marginBlockEnd: 0 }}>
            <label htmlFor="calc-atr">Hourly ATR (bps)</label>
            <input
              id="calc-atr"
              type="range"
              min={20}
              max={400}
              step={5}
              value={atrBps}
              onChange={(e) => setAtrBps(Number(e.target.value))}
            />
            <span className="kpi-sub mono">{atrBps} bps</span>
          </div>

          <div className="field" style={{ marginBlockEnd: 0 }}>
            <label htmlFor="calc-lev">Leverage</label>
            <input
              id="calc-lev"
              type="range"
              min={1}
              max={10}
              step={1}
              value={leverage}
              onChange={(e) => setLeverage(Number(e.target.value))}
            />
            <span className="kpi-sub mono">{leverage}× isolated</span>
          </div>

          <div className="field" style={{ marginBlockEnd: 0 }}>
            <label htmlFor="calc-max-lev">Market Max Leverage</label>
            <input
              id="calc-max-lev"
              type="range"
              min={3}
              max={40}
              step={1}
              value={maxLeverage}
              onChange={(e) => setMaxLeverage(Number(e.target.value))}
            />
            <span className="kpi-sub mono">{maxLeverage}× (MMR {calc.mmrBps} bps)</span>
          </div>
        </div>

        <div className={`banner ${calc.clearsStop ? 'ok' : 'error'}`}>
          <strong>{calc.clearsStop ? 'PASS — Liquidation clears stop + 10% buffer' : 'BLOCK — Liquidation sits inside stop buffer (lower leverage)'}</strong>
        </div>

        <dl className="kv-list">
          <div className="kv-item">
            <dt>4× ATR Stop-Loss</dt>
            <dd>{(calc.stopLossBps / 100).toFixed(2)}%</dd>
          </div>
          <div className="kv-item">
            <dt>2.5:1 Take-Profit</dt>
            <dd>{(calc.takeProfitBps / 100).toFixed(2)}%</dd>
          </div>
          <div className="kv-item">
            <dt>Risk-Budget Size Scale</dt>
            <dd>{(calc.sizeBps / 100).toFixed(2)}%</dd>
          </div>
          <div className="kv-item">
            <dt>Long / Short Liq (unit 1.0)</dt>
            <dd>{calc.longLiq.toFixed(4)} / {calc.shortLiq.toFixed(4)}</dd>
          </div>
        </dl>
      </section>

      <section className="card">
        <h2>Statistical Research &amp; Half-Year Proof Gates</h2>
        <dl className="kv-list">
          <div className="kv-item">
            <dt>Min Out-of-Sample Trades</dt>
            <dd>{quant?.researchGates.minTrades ?? 30}</dd>
          </div>
          <div className="kv-item">
            <dt>BH False Discovery Rate</dt>
            <dd>{((quant?.researchGates.falseDiscoveryRate ?? 0.05) * 100).toFixed(1)}%</dd>
          </div>
          <div className="kv-item">
            <dt>Min Deflated Sharpe</dt>
            <dd>{quant?.researchGates.deflatedSharpeMin ?? 0.95}</dd>
          </div>
          <div className="kv-item">
            <dt>Cost Stress Multiple</dt>
            <dd>{quant?.researchGates.costMultiple ?? 2}×</dd>
          </div>
          <div className="kv-item">
            <dt>Block Permutations</dt>
            <dd>{quant?.researchGates.permutations ?? 2000} ({quant?.researchGates.blockHours ?? 24}h blocks)</dd>
          </div>
          <div className="kv-item">
            <dt>Half-Year Proof</dt>
            <dd>≥ {quant?.halfYearProof.minWeeks ?? 20} wks, t ≥ {quant?.halfYearProof.minWeeklyT ?? 3}</dd>
          </div>
        </dl>
      </section>
    </div>
  );
}
