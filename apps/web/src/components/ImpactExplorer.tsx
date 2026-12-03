import { useState } from 'react';
import type { StripRow } from '@between-bells/shared';
import { getIssuerMeta } from '@between-bells/shared';
import { formatUsd } from '../lib/format';

interface ImpactExplorerProps {
  row: StripRow;
  theme: 'light' | 'dark';
}

function estimateSlippageBps(tradeSizeUsd: number, reserveUsd: number, feeBps = 25): number {
  if (!reserveUsd || reserveUsd <= 0) return 10_000;
  const halfReserve = 0.5 * reserveUsd;
  return (tradeSizeUsd / (halfReserve + tradeSizeUsd)) * 10_000 + feeBps;
}

export function ImpactExplorer({ row, theme }: ImpactExplorerProps) {
  const [tradeSize, setTradeSize] = useState(25_000);

  return (
    <div
      className="border p-5"
      style={{
        backgroundColor: 'var(--surface)',
        borderColor: 'var(--rule)',
        borderRadius: '2px',
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <span className="micro-label">Microstructural TLP · Depth &amp; Impact</span>
          <h3 className="font-serif-editorial mt-1 text-lg font-semibold">
            Liquidity Fragility &amp; Impact Simulator
          </h3>
        </div>
        {row.fragilityRatio !== null && (
          <span
            className="font-mono-tabular border px-2 py-0.5 text-[11px] font-semibold"
            style={{
              borderColor: row.fragilityRatio >= 1.5 ? 'var(--amber)' : 'var(--rule)',
              color: row.fragilityRatio >= 1.5 ? 'var(--amber)' : 'var(--ink)',
              borderRadius: '2px',
            }}
          >
            {row.fragilityRatio.toFixed(2)}× vs weekday
          </span>
        )}
      </div>

      {/* Interactive Swap Size Slider */}
      <div className="mt-4">
        <div className="flex items-baseline justify-between">
          <label htmlFor="impact-size-slider" className="micro-label">
            Simulated Order Size (USD)
          </label>
          <span className="font-mono-tabular text-base font-bold">
            {formatUsd(tradeSize, false)}
          </span>
        </div>
        <input
          id="impact-size-slider"
          type="range"
          min={1000}
          max={250000}
          step={1000}
          value={tradeSize}
          onChange={(e) => setTradeSize(Number(e.target.value))}
          className="mt-2 w-full cursor-pointer accent-[var(--ink)]"
        />
        <div className="mt-1 flex justify-between font-mono-tabular text-[10px]" style={{ color: 'var(--ink-faint)' }}>
          <span>$1K</span>
          <span>$25K</span>
          <span>$100K</span>
          <span>$250K</span>
        </div>
      </div>

      {/* Per-Issuer Side-by-Side Impact & Depth Cards */}
      <div className="mt-4 space-y-3">
        {row.issuers.map((iss) => {
          const meta = getIssuerMeta(iss.issuer);
          const color = theme === 'dark' ? meta.colorInk : meta.colorPaper;
          const offRes = iss.offHoursMedianReserveUsd ?? iss.reserveUsd ?? 0;
          const wkRes = iss.weekdayMedianReserveUsd;
          const offSlip = estimateSlippageBps(tradeSize, offRes);
          const wkSlip = wkRes ? estimateSlippageBps(tradeSize, wkRes) : null;

          return (
            <div
              key={iss.poolAddress}
              className="border p-3"
              style={{
                borderColor: 'var(--rule)',
                backgroundColor: 'var(--bg)',
                borderRadius: '2px',
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className="inline-block h-2.5 w-2.5 shrink-0"
                    style={{
                      backgroundColor: color,
                      borderRadius: meta.markerShape === 'circle' ? '9999px' : '0px',
                      transform: meta.markerShape === 'diamond' ? 'rotate(45deg)' : undefined,
                    }}
                  />
                  <span className="text-xs font-semibold">{meta.shortLabel}</span>
                  <span className="font-mono-tabular text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {iss.tokenSymbol} · {iss.dexId}
                  </span>
                </div>
                <span className="font-mono-tabular text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  Pool TVL {formatUsd(iss.reserveUsd, true)}
                </span>
              </div>

              <div className="mt-2.5 grid grid-cols-3 gap-2 font-mono-tabular text-xs">
                <div>
                  <div className="text-[9.5px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                    Est. Off-Hours Slip
                  </div>
                  <strong
                    style={{
                      color: offSlip >= 150 ? 'var(--negative)' : offSlip >= 75 ? 'var(--amber)' : 'var(--ink)',
                    }}
                  >
                    {offSlip < 9999 ? `${offSlip.toFixed(0)} bps` : '—'}
                  </strong>
                  {wkSlip !== null && (
                    <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                      vs {wkSlip.toFixed(0)} bps wkday
                    </div>
                  )}
                </div>

                <div>
                  <div className="text-[9.5px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                    1% Impact Floor
                  </div>
                  <strong>{formatUsd(iss.costToMove1PctUsd, true)}</strong>
                  <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                    50/50 AMM floor
                  </div>
                </div>

                <div>
                  <div className="text-[9.5px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                    Observed Impact
                  </div>
                  <strong>
                    {iss.empiricalImpactBpsPer10k !== null
                      ? `${iss.empiricalImpactBpsPer10k.toFixed(1)} bps`
                      : 'Calibrating'}
                  </strong>
                  <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                    per $10k swap
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <p className="mt-3 text-[11px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
        <strong>Method note:</strong> Observed impact is measured directly from consecutive live Solana swap prints (Kyle&apos;s λ proxy). The simulator shows the transparent 50/50 constant-product depth floor + pool fee; active CLMM ticks can tighten near-spot execution while thinning rapidly outside active range.
      </p>
    </div>
  );
}
