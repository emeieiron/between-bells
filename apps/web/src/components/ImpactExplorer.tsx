import type { StripRow } from '@between-bells/shared';
import { getIssuerMeta } from '@between-bells/shared';
import { useState } from 'react';
import { formatUsd } from '../lib/format';

interface ImpactExplorerProps {
  row: StripRow;
  isSettled: boolean;
  theme: 'light' | 'dark';
}

function estimateConstantProductBoundBps(
  tradeSizeUsd: number,
  reserveUsd: number,
  feeBps = 25
): number {
  if (!reserveUsd || reserveUsd <= 0) return 10_000;
  const halfReserve = 0.5 * reserveUsd;
  return (tradeSizeUsd / halfReserve) * 10_000 + feeBps;
}

export function ImpactExplorer({ row, isSettled, theme }: ImpactExplorerProps) {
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
        <div
          className="mt-1 flex justify-between font-mono-tabular text-[10px]"
          style={{ color: 'var(--ink-faint)' }}
        >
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
          const offBound = estimateConstantProductBoundBps(tradeSize, offRes);
          const wkBound = wkRes ? estimateConstantProductBoundBps(tradeSize, wkRes) : null;
          const obsEstBps =
            iss.empiricalImpactBpsPer10k !== null
              ? iss.empiricalImpactBpsPer10k * (tradeSize / 10_000)
              : null;
          const isPreArchive = isSettled && iss.tradeCount === 0;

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
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                  <span
                    className="inline-block h-2.5 w-2.5 shrink-0"
                    style={{
                      backgroundColor: color,
                      borderRadius: meta.markerShape === 'circle' ? '9999px' : '0px',
                      transform: meta.markerShape === 'diamond' ? 'rotate(45deg)' : undefined,
                    }}
                  />
                  <span className="text-xs font-semibold">{meta.shortLabel}</span>
                  <span
                    className="font-mono-tabular text-[11px]"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    {iss.tokenSymbol} · {iss.dexId}
                  </span>
                </div>
                <span
                  className="font-mono-tabular text-[11px] shrink-0"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  Pool TVL {formatUsd(iss.reserveUsd, true)}
                </span>
              </div>

              <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-3 sm:gap-2 font-mono-tabular text-xs">
                <div>
                  <div className="text-[9.5px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                    AMM Stress Bound
                  </div>
                  <strong
                    style={{
                      color: offBound >= 150 ? 'var(--amber)' : 'var(--ink)',
                    }}
                  >
                    {offBound < 9999 ? `≤ ${offBound.toFixed(0)} bps` : '—'}
                  </strong>
                  <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                    {wkBound !== null ? `vs ≤${wkBound.toFixed(0)} wkday` : '50/50 upper bound'}
                  </div>
                </div>

                <div>
                  <div className="text-[9.5px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                    {iss.jupiterDepth ? 'Jupiter Exec. Depth' : '1% Depth Floor'}
                  </div>
                  <strong>
                    {iss.jupiterDepth
                      ? `${iss.jupiterDepth.roundTrip10kBps.toFixed(1)} bps RT`
                      : formatUsd(iss.costToMove1PctUsd, true)}
                  </strong>
                  <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                    {iss.jupiterDepth
                      ? `$1K ${iss.jupiterDepth.roundTrip1kBps.toFixed(0)} · Flr ${formatUsd(iss.costToMove1PctUsd, true)}`
                      : '50/50 TVL floor'}
                  </div>
                </div>

                <div>
                  <div className="text-[9.5px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                    Observed Est.
                  </div>
                  <strong>
                    {obsEstBps !== null
                      ? `${obsEstBps.toFixed(1)} bps`
                      : isPreArchive
                        ? 'No swap tape'
                        : 'Calibrating'}
                  </strong>
                  <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                    {iss.empiricalImpactBpsPer10k !== null
                      ? `λ ${iss.empiricalImpactBpsPer10k.toFixed(1)}/$10k`
                      : isPreArchive
                        ? 'pre-archive session'
                        : 'needs ≥6 × $1K swaps'}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <p className="mt-3 text-[11px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
        <strong>Method note:</strong> AMM Stress Bound models total pool TVL as full-range 50/50
        constant-product depth + 25 bps fee — a conservative worst-case ceiling if active CLMM ticks
        exhaust. Observed Est. scales signed Kyle&apos;s λ from live ≥$1K swaps to reflect actual
        near-spot CLMM execution.
      </p>
    </div>
  );
}
