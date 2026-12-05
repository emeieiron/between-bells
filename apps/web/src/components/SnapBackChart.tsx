import type { DossierResponse } from '@between-bells/shared';
import { getGlobalSessionWindows, getIssuerMeta } from '@between-bells/shared';
import { useCallback, useMemo, useState } from 'react';
import { formatBps, formatEtTime, formatUsd, formatUtcClock, regimeLabel } from '../lib/format';

const W = 980;
const H = 376;
const RAIL_H = 52;
const padL = 68;
const padR = 24;
const padT = 26;
const padB = 26;
const plotW = W - padL - padR;
const plotH = H - padT - padB;

interface SnapBackChartProps {
  dossier: DossierResponse;
  theme: 'light' | 'dark';
  showBand: boolean;
  onToggleBand: () => void;
}

export function SnapBackChart({ dossier, theme, showBand, onToggleBand }: SnapBackChartProps) {
  const [yMode, setYMode] = useState<'bps' | 'usd'>('bps');
  const [showBenchmarks, setShowBenchmarks] = useState(true);
  const [showFriction, setShowFriction] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const { session, stripRow, series, benchmarks = [], noArbFrictionBps = null } = dossier;
  const hasBenchmarks = benchmarks.some((b) => b.points.length >= 2);
  const halfFrictionBps =
    noArbFrictionBps !== null && noArbFrictionBps > 0 ? noArbFrictionBps / 2 : null;

  const bounds = useMemo(() => {
    if (series.length === 0) {
      return { minTs: session.closeTs, maxTs: session.openTs, minY: -50, maxY: 50, maxVol: 1 };
    }
    const minTs = Math.min(series[0].ts, session.closeTs);
    const maxTs = Math.max(
      series[series.length - 1].ts,
      session.status === 'settled' ? session.openTs + 1800 : series[series.length - 1].ts
    );

    const refClose = stripRow.refCloseUsd;
    let minY = yMode === 'bps' ? -35 : refClose * 0.996;
    let maxY = yMode === 'bps' ? 35 : refClose * 1.004;
    let maxVol = 1;

    for (const pt of series) {
      let barVol = 0;
      for (const val of Object.values(pt.issuers)) {
        const y = yMode === 'bps' ? val.driftBps : val.priceUsd;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        barVol += val.volumeUsd;
      }
      if (barVol > maxVol) maxVol = barVol;
      if (showBand) {
        const hi = yMode === 'bps' ? pt.bandBps : refClose * (1 + pt.bandBps / 10_000);
        const lo = yMode === 'bps' ? -pt.bandBps : refClose * (1 - pt.bandBps / 10_000);
        if (hi > maxY) maxY = hi;
        if (lo < minY) minY = lo;
      }
    }

    if (showBenchmarks && yMode === 'bps') {
      for (const b of benchmarks) {
        for (const pt of b.points) {
          if (pt.ts < minTs || pt.ts > maxTs) continue;
          if (pt.driftBps < minY) minY = pt.driftBps;
          if (pt.driftBps > maxY) maxY = pt.driftBps;
        }
      }
    }

    if (stripRow.officialOpenUsd !== null && stripRow.officialGapBps !== null) {
      const oy = yMode === 'bps' ? stripRow.officialGapBps : stripRow.officialOpenUsd;
      if (oy < minY) minY = oy;
      if (oy > maxY) maxY = oy;
    }

    const span = Math.max(yMode === 'bps' ? 30 : refClose * 0.005, maxY - minY);
    return {
      minTs,
      maxTs: Math.max(minTs + 60, maxTs),
      minY: minY - span * 0.14,
      maxY: maxY + span * 0.13,
      maxVol,
    };
  }, [series, session, stripRow, yMode, showBand, showBenchmarks, benchmarks]);

  const toX = useCallback(
    (ts: number) => padL + ((ts - bounds.minTs) / Math.max(1, bounds.maxTs - bounds.minTs)) * plotW,
    [bounds.minTs, bounds.maxTs]
  );
  const toY = useCallback(
    (val: number) =>
      padT + plotH - ((val - bounds.minY) / Math.max(1e-6, bounds.maxY - bounds.minY)) * plotH,
    [bounds.minY, bounds.maxY]
  );

  const refZeroVal = yMode === 'bps' ? 0 : stripRow.refCloseUsd;
  const zeroY = toY(refZeroVal);

  // Separate solid traded segments vs. dashed forward-filled segments per issuer
  const issuerPaths = useMemo(() => {
    return stripRow.issuers.map((iss) => {
      const meta = getIssuerMeta(iss.issuer);
      const color = theme === 'dark' ? meta.colorInk : meta.colorPaper;
      const tradedSegs: string[] = [];
      const ffillSegs: string[] = [];
      let prevPt: { x: string; y: string } | null = null;

      for (const pt of series) {
        const q = pt.issuers[iss.issuer];
        if (!q) {
          prevPt = null;
          continue;
        }
        const x = toX(pt.ts).toFixed(1);
        const y = toY(yMode === 'bps' ? q.driftBps : q.priceUsd).toFixed(1);
        if (prevPt) {
          const cmd = `M${prevPt.x},${prevPt.y} L${x},${y}`;
          if (q.isForwardFilled) ffillSegs.push(cmd);
          else tradedSegs.push(cmd);
        }
        prevPt = { x, y };
      }

      return {
        issuer: iss.issuer,
        label: `${meta.shortLabel} (${iss.tokenSymbol})`,
        color,
        tradedD: tradedSegs.join(' '),
        ffillD: ffillSegs.join(' '),
      };
    });
  }, [stripRow.issuers, series, theme, yMode, toX, toY]);

  // Benchmark overlay paths (BTC Spot, CME ES/NQ/GC, Wall St Ext-Hours)
  const benchmarkPaths = useMemo(() => {
    if (!showBenchmarks) return [];
    return benchmarks
      .map((b) => {
        if (yMode === 'usd' && b.kind !== 'extended_hours') return null;
        const pts = b.points.filter((p) => p.ts >= bounds.minTs && p.ts <= bounds.maxTs);
        if (pts.length < 2) return null;
        const segs: string[] = [];
        let prevTs: number | null = null;
        for (const p of pts) {
          const x = toX(p.ts).toFixed(1);
          const y = toY(yMode === 'bps' ? p.driftBps : p.priceUsd).toFixed(1);
          const breakGap = prevTs !== null && p.ts - prevTs > 3600;
          segs.push(`${prevTs === null || breakGap ? 'M' : 'L'}${x},${y}`);
          prevTs = p.ts;
        }
        return {
          symbol: b.symbol,
          label: b.label,
          kind: b.kind,
          color: b.kind === 'extended_hours' ? 'var(--positive)' : 'var(--ondo)',
          d: segs.join(' '),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [showBenchmarks, benchmarks, yMode, bounds.minTs, bounds.maxTs, toX, toY]);

  const spreadAreaPath = useMemo(() => {
    if (stripRow.issuers.length < 2) return '';
    const i0 = stripRow.issuers[0].issuer;
    const i1 = stripRow.issuers[1].issuer;
    const pairs = series.filter((pt) => pt.issuers[i0] && pt.issuers[i1]);
    if (pairs.length < 2) return '';
    const topPts = pairs.map((pt) => {
      const v0 = yMode === 'bps' ? pt.issuers[i0].driftBps : pt.issuers[i0].priceUsd;
      return `${toX(pt.ts).toFixed(1)},${toY(v0).toFixed(1)}`;
    });
    const botPts = [...pairs].reverse().map((pt) => {
      const v1 = yMode === 'bps' ? pt.issuers[i1].driftBps : pt.issuers[i1].priceUsd;
      return `${toX(pt.ts).toFixed(1)},${toY(v1).toFixed(1)}`;
    });
    return `M${topPts.join(' L')} L${botPts.join(' L')} Z`;
  }, [stripRow.issuers, series, yMode, toX, toY]);

  const bandGeometry = useMemo(() => {
    const pts = series.filter((pt) => pt.ts >= session.closeTs && pt.ts <= session.openTs);
    if (pts.length < 2) return null;
    const refClose = stripRow.refCloseUsd;
    const upper = pts.map((pt) => {
      const yVal = yMode === 'bps' ? pt.bandBps : refClose * (1 + pt.bandBps / 10_000);
      return [toX(pt.ts), toY(yVal)] as const;
    });
    const lower = pts.map((pt) => {
      const yVal = yMode === 'bps' ? -pt.bandBps : refClose * (1 - pt.bandBps / 10_000);
      return [toX(pt.ts), toY(yVal)] as const;
    });
    const upperD = upper
      .map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`)
      .join(' ');
    const lowerD = lower
      .map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`)
      .join(' ');
    const fillD =
      upperD +
      ' ' +
      [...lower]
        .reverse()
        .map(([x, y]) => `L${x.toFixed(1)},${y.toFixed(1)}`)
        .join(' ') +
      ' Z';
    return { upperD, lowerD, fillD };
  }, [series, session.closeTs, session.openTs, stripRow.refCloseUsd, yMode, toX, toY]);

  // Continuous UTC-time Global Session Rails (never vanish or falsely bridge across sparse weekend candles!)
  const sessionRails = useMemo(() => {
    const stepSec = 900; // 15-minute continuous grid
    const buildContinuous = (
      pick: (win: ReturnType<typeof getGlobalSessionWindows>) => boolean
    ) => {
      const segs: Array<{ x1: number; x2: number }> = [];
      let startX: number | null = null;
      let lastX = padL;
      for (let ts = bounds.minTs; ts <= bounds.maxTs; ts += stepSec) {
        const x = toX(ts);
        if (pick(getGlobalSessionWindows(ts))) {
          if (startX === null) startX = x;
          lastX = Math.min(padL + plotW, toX(Math.min(bounds.maxTs, ts + stepSec)));
        } else if (startX !== null) {
          segs.push({ x1: startX, x2: Math.max(startX + 1.5, lastX) });
          startX = null;
        }
      }
      if (startX !== null) {
        segs.push({ x1: startX, x2: Math.max(startX + 1.5, lastX) });
      }
      return segs;
    };

    return [
      { id: 'US', label: 'US (NY)', segs: buildContinuous((w) => w.usOpen) },
      { id: 'EU', label: 'EUR (LDN)', segs: buildContinuous((w) => w.europeOpen) },
      { id: 'AS', label: 'ASIA (TYO)', segs: buildContinuous((w) => w.asiaOpen) },
    ];
  }, [bounds.minTs, bounds.maxTs, toX]);

  const yTicks = Array.from({ length: 5 }, (_, i) => {
    const v = bounds.minY + ((bounds.maxY - bounds.minY) * i) / 4;
    return { v, y: toY(v) };
  });

  const xTicks = Array.from({ length: 5 }, (_, i) => {
    const ts = Math.round(bounds.minTs + ((bounds.maxTs - bounds.minTs) * i) / 4);
    return { ts, x: toX(ts) };
  });

  const hoveredPoint = hoverIdx !== null ? (series[hoverIdx] ?? null) : null;

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (series.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    const targetTs = bounds.minTs + ((relX - padL) / plotW) * (bounds.maxTs - bounds.minTs);
    let lo = 0;
    let hi = series.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (series[mid].ts < targetTs) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && Math.abs(series[lo - 1].ts - targetTs) < Math.abs(series[lo].ts - targetTs)) {
      lo -= 1;
    }
    setHoverIdx(lo);
  };

  const handleKeyDown = (e: React.KeyboardEvent<SVGSVGElement>) => {
    if (series.length === 0) return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      setHoverIdx((prev) => (prev === null ? 0 : Math.min(series.length - 1, prev + 1)));
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setHoverIdx((prev) => (prev === null ? series.length - 1 : Math.max(0, prev - 1)));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setHoverIdx(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setHoverIdx(series.length - 1);
    } else if (e.key === 'Escape') {
      setHoverIdx(null);
    }
  };

  const hasTrueDark = session.darkEndTs > session.darkStartTs;
  const darkX1 = hasTrueDark ? Math.max(padL, toX(session.darkStartTs)) : 0;
  const darkX2 = hasTrueDark ? Math.min(padL + plotW, toX(session.darkEndTs)) : 0;
  const darkWidth = darkX2 - darkX1;
  const closeX = toX(session.closeTs);
  const openX = toX(session.openTs);
  const showOpenRule = session.openTs >= bounds.minTs && session.openTs <= bounds.maxTs;

  const officialOpenY =
    stripRow.officialOpenUsd !== null && stripRow.officialGapBps !== null
      ? toY(yMode === 'bps' ? stripRow.officialGapBps : stripRow.officialOpenUsd)
      : null;

  const primaryPreOpenY =
    stripRow.issuers[0]?.preOpenPriceUsd !== null && stripRow.issuers[0]?.preOpenDriftBps !== null
      ? toY(
          yMode === 'bps'
            ? stripRow.issuers[0].preOpenDriftBps!
            : stripRow.issuers[0].preOpenPriceUsd!
        )
      : null;

  const priorCloseLabelY = Math.max(padT + 4, Math.min(padT + plotH - 18, zeroY - 17));
  const tlpBadgeX = Math.max(padL + 6, Math.min(padL + plotW - 86, openX - 92));

  const frictionTopY =
    showFriction && halfFrictionBps !== null
      ? toY(
          yMode === 'bps' ? halfFrictionBps : stripRow.refCloseUsd * (1 + halfFrictionBps / 10_000)
        )
      : null;
  const frictionBotY =
    showFriction && halfFrictionBps !== null
      ? toY(
          yMode === 'bps' ? -halfFrictionBps : stripRow.refCloseUsd * (1 - halfFrictionBps / 10_000)
        )
      : null;

  return (
    <div
      className="border p-4 sm:p-5"
      style={{
        backgroundColor: 'var(--surface)',
        borderColor: 'var(--rule)',
        borderRadius: '2px',
      }}
    >
      {/* Chart Header & Controls */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <span className="micro-label">
            Snap-Back Trajectory · 5m Solana OHLCV (dashed = forward-fill)
          </span>
          <div className="mt-1 flex flex-wrap items-center gap-4 text-xs font-mono-tabular">
            {issuerPaths.map((p) => (
              <span key={p.issuer} className="inline-flex items-center gap-1.5">
                <span className="inline-block h-0.5 w-4" style={{ backgroundColor: p.color }} />
                <strong>{p.label}</strong>
              </span>
            ))}
            {benchmarkPaths.map((b) => (
              <span
                key={b.symbol}
                className="inline-flex items-center gap-1.5"
                style={{ color: b.color }}
              >
                <span
                  className="inline-block h-0.5 w-4 border-t border-dotted"
                  style={{ borderColor: b.color }}
                />
                {b.label}
              </span>
            ))}
            {showBand && (
              <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--amber)' }}>
                <span
                  className="inline-block h-0.5 w-4 border-t border-dashed"
                  style={{ borderColor: 'var(--amber)' }}
                />
                ±1σ Corridor
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex border"
            style={{ borderColor: 'var(--rule)', borderRadius: '2px' }}
          >
            <button
              type="button"
              onClick={() => setYMode('bps')}
              aria-pressed={yMode === 'bps'}
              className="font-mono-tabular cursor-pointer px-2.5 py-1 text-[11px] font-medium border-0"
              style={{
                backgroundColor: yMode === 'bps' ? 'var(--ink)' : 'transparent',
                color: yMode === 'bps' ? 'var(--bg)' : 'var(--ink-muted)',
              }}
            >
              Drift (bps)
            </button>
            <button
              type="button"
              onClick={() => setYMode('usd')}
              aria-pressed={yMode === 'usd'}
              className="font-mono-tabular cursor-pointer px-2.5 py-1 text-[11px] font-medium border-0"
              style={{
                backgroundColor: yMode === 'usd' ? 'var(--ink)' : 'transparent',
                color: yMode === 'usd' ? 'var(--bg)' : 'var(--ink-muted)',
              }}
            >
              USD ($)
            </button>
          </div>

          <button
            type="button"
            onClick={onToggleBand}
            aria-pressed={showBand}
            className="font-mono-tabular cursor-pointer border px-2.5 py-1 text-[11px] font-medium"
            style={{
              borderRadius: '2px',
              borderColor: showBand ? 'var(--amber)' : 'var(--rule)',
              backgroundColor: showBand ? 'rgba(183, 121, 31, 0.12)' : 'transparent',
              color: showBand ? 'var(--amber)' : 'var(--ink-muted)',
            }}
          >
            ±1σ Band
          </button>

          {hasBenchmarks && (
            <button
              type="button"
              onClick={() => setShowBenchmarks((v) => !v)}
              aria-pressed={showBenchmarks}
              className="font-mono-tabular cursor-pointer border px-2.5 py-1 text-[11px] font-medium"
              style={{
                borderRadius: '2px',
                borderColor: showBenchmarks ? 'var(--ondo)' : 'var(--rule)',
                backgroundColor: showBenchmarks ? 'rgba(15, 118, 110, 0.12)' : 'transparent',
                color: showBenchmarks ? 'var(--ondo)' : 'var(--ink-muted)',
              }}
            >
              Macro / Ext-Hrs
            </button>
          )}

          {halfFrictionBps !== null && (
            <button
              type="button"
              onClick={() => setShowFriction((v) => !v)}
              aria-pressed={showFriction}
              className="font-mono-tabular cursor-pointer border px-2.5 py-1 text-[11px] font-medium"
              style={{
                borderRadius: '2px',
                borderColor: showFriction ? 'var(--ink)' : 'var(--rule)',
                backgroundColor: showFriction ? 'var(--surface-subtle)' : 'transparent',
                color: showFriction ? 'var(--ink)' : 'var(--ink-muted)',
              }}
              title={`Executable No-Arb Friction Band (±${halfFrictionBps.toFixed(0)} bps half-RT)`}
            >
              Arb Friction (±{Math.round(halfFrictionBps)})
            </button>
          )}
        </div>
      </div>

      {/* Interactive Crosshair Readout Ribbon */}
      <div
        className="mb-2 flex flex-wrap items-center justify-between gap-2 border px-3 py-1.5 font-mono-tabular text-[11px] min-h-[34px]"
        style={{
          borderColor: 'var(--rule)',
          backgroundColor: 'var(--bg)',
          borderRadius: '2px',
        }}
      >
        {hoveredPoint ? (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <strong>{formatEtTime(hoveredPoint.ts)}</strong>
              <span style={{ color: 'var(--ink-muted)' }}>{formatUtcClock(hoveredPoint.ts)}</span>
              <span
                className="border px-1.5 py-0.2 text-[10px]"
                style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}
              >
                {regimeLabel(hoveredPoint.phase)}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-4">
              {stripRow.issuers.map((iss) => {
                const q = hoveredPoint.issuers[iss.issuer];
                if (!q) return null;
                const meta = getIssuerMeta(iss.issuer);
                const color = theme === 'dark' ? meta.colorInk : meta.colorPaper;
                return (
                  <span key={iss.issuer}>
                    <span style={{ color, fontWeight: 600 }}>{iss.tokenSymbol}</span>{' '}
                    {formatUsd(q.priceUsd)} ({formatBps(q.driftBps)})
                    {q.isForwardFilled ? (
                      <span style={{ color: 'var(--ink-faint)' }}> ffill</span>
                    ) : (
                      <span style={{ color: 'var(--ink-faint)' }}>
                        {' '}
                        {formatUsd(q.volumeUsd, true)}
                      </span>
                    )}
                  </span>
                );
              })}
              {hoveredPoint.dispersionBps !== null && (
                <span style={{ color: 'var(--amber)' }}>
                  Split {Math.round(hoveredPoint.dispersionBps)} bps
                </span>
              )}
            </div>
          </>
        ) : (
          <div
            className="flex w-full flex-wrap items-center justify-between gap-2"
            style={{ color: 'var(--ink-muted)' }}
          >
            <span>
              <span className="hidden sm:inline">
                Move pointer or focus chart + use ←/→ arrow keys to inspect 5m intervals, volume,
                and global sessions.
              </span>
              <span className="sm:hidden">
                Swipe chart horizontally or tap any interval to inspect marks &amp; volume.
              </span>
            </span>
            <span className="shrink-0">
              {series.length} bars{hasTrueDark ? ' · True Dark shaded' : ' · CME futures open'}
            </span>
          </div>
        )}
      </div>

      {/* Main SVG Plot + Aligned Global Session Rail (horizontally scrollable on narrow phones so labels remain legible) */}
      {series.length < 2 ? (
        <div
          className="flex h-[240px] sm:h-[280px] items-center justify-center font-mono-tabular text-xs"
          style={{ color: 'var(--ink-muted)' }}
        >
          Awaiting 5-minute candle history for this session...
        </div>
      ) : (
        <section
          tabIndex={0}
          aria-label={`Scrollable Snap-Back chart area for ${stripRow.ticker}`}
          className="overflow-x-auto -mx-1 px-1"
        >
          <svg
            viewBox={`0 0 ${W} ${H + RAIL_H}`}
            className="w-full min-w-[620px] sm:min-w-0 h-auto select-none touch-pan-y"
            tabIndex={0}
            onPointerDown={handlePointerMove}
            onPointerMove={handlePointerMove}
            onPointerLeave={() => setHoverIdx(null)}
            onKeyDown={handleKeyDown}
            role="application"
            aria-label={`Interactive Snap-Back chart for ${stripRow.ticker} during ${session.label}. Use Left and Right arrow keys to scrub intervals.`}
          >
            <defs>
              <pattern
                id="dark-window-hatch"
                width="8"
                height="8"
                patternTransform="rotate(45 0 0)"
                patternUnits="userSpaceOnUse"
              >
                <line
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="8"
                  stroke="var(--ink)"
                  strokeOpacity="0.08"
                  strokeWidth="1.5"
                />
              </pattern>
            </defs>

            {/* True Dark Window Hatch Shading (ONLY when CME futures + Wall St are genuinely closed) */}
            {darkWidth > 2 && (
              <g>
                <rect
                  x={darkX1}
                  y={padT}
                  width={darkWidth}
                  height={plotH}
                  fill="url(#dark-window-hatch)"
                />
                {darkWidth >= 70 && (
                  <text
                    x={(darkX1 + darkX2) / 2}
                    y={padT + 13}
                    textAnchor="middle"
                    fontSize="9.5"
                    fontFamily="var(--font-mono)"
                    fill="var(--ink-faint)"
                  >
                    {darkWidth >= 230 ? 'TRUE DARK WINDOW (WALL ST & FUTURES CLOSED)' : 'TRUE DARK'}
                  </text>
                )}
              </g>
            )}

            {/* Subtle 5m Volume Histogram Bars along bottom 18% of plot */}
            {series.map((pt) => {
              const barVol = Object.values(pt.issuers).reduce((acc, q) => acc + q.volumeUsd, 0);
              if (barVol <= 0) return null;
              const h = Math.max(1.5, (barVol / bounds.maxVol) * (plotH * 0.18));
              const x = toX(pt.ts);
              return (
                <rect
                  key={`v-${pt.ts}`}
                  x={x - 1.5}
                  y={padT + plotH - h}
                  width={3}
                  height={h}
                  fill="var(--ink)"
                  fillOpacity={0.12}
                />
              );
            })}

            {/* Horizontal Gridlines & Y-Axis Labels */}
            {yTicks.map((t) => (
              <g key={`yt-${t.v.toFixed(4)}`}>
                <line
                  x1={padL}
                  y1={t.y}
                  x2={padL + plotW}
                  y2={t.y}
                  stroke="var(--rule)"
                  strokeWidth={0.75}
                />
                <text
                  x={padL - 8}
                  y={t.y + 3.5}
                  textAnchor="end"
                  fontSize="10"
                  fontFamily="var(--font-mono)"
                  fill="var(--ink-muted)"
                >
                  {yMode === 'bps'
                    ? `${t.v > 0 ? '+' : ''}${Math.round(t.v)}`
                    : `$${t.v.toFixed(t.v >= 100 ? 1 : 2)}`}
                </text>
              </g>
            ))}

            {/* Optional No-Arbitrage Friction Band (±half round-trip cost) */}
            {frictionTopY !== null && frictionBotY !== null && (
              <rect
                x={padL}
                y={Math.max(padT, frictionTopY)}
                width={plotW}
                height={Math.max(
                  2,
                  Math.min(padT + plotH, frictionBotY) - Math.max(padT, frictionTopY)
                )}
                fill="var(--ink)"
                fillOpacity={0.07}
              />
            )}

            {/* Prior Close Reference Anchor Line */}
            <line
              x1={padL}
              y1={zeroY}
              x2={padL + plotW}
              y2={zeroY}
              stroke="var(--rule-strong)"
              strokeDasharray="4 4"
              strokeWidth={1}
            />
            <rect
              x={padL + 6}
              y={priorCloseLabelY}
              width={166}
              height={14}
              rx={1}
              fill="var(--surface)"
              fillOpacity={0.9}
            />
            <text
              x={padL + 10}
              y={priorCloseLabelY + 10.5}
              fontSize="9"
              fontFamily="var(--font-mono)"
              fill="var(--ink-muted)"
            >
              PRIOR CLOSE {formatUsd(stripRow.refCloseUsd)} (0)
            </text>

            {/* Prior Close Vertical Rule */}
            {closeX >= padL && closeX <= padL + plotW && (
              <line
                x1={closeX}
                y1={padT}
                x2={closeX}
                y2={padT + plotH}
                stroke="var(--rule)"
                strokeDasharray="2 3"
                strokeWidth={1}
              />
            )}

            {/* Optional ±1σ Expanding Volatility Corridor */}
            {showBand && bandGeometry && (
              <g>
                <path d={bandGeometry.fillD} fill="var(--amber)" fillOpacity={0.09} />
                <path
                  d={bandGeometry.upperD}
                  fill="none"
                  stroke="var(--amber)"
                  strokeDasharray="3 3"
                  strokeWidth={1}
                  opacity={0.75}
                />
                <path
                  d={bandGeometry.lowerD}
                  fill="none"
                  stroke="var(--amber)"
                  strokeDasharray="3 3"
                  strokeWidth={1}
                  opacity={0.75}
                />
              </g>
            )}

            {/* Cross-Issuer Spread Fill */}
            {spreadAreaPath && <path d={spreadAreaPath} fill="var(--amber)" fillOpacity={0.1} />}

            {/* Macro & Extended-Hours Benchmark Overlay Curves */}
            {benchmarkPaths.map((b) => (
              <path
                key={b.symbol}
                d={b.d}
                fill="none"
                stroke={b.color}
                strokeWidth={1.5}
                strokeDasharray={b.kind === 'extended_hours' ? '4 2' : '2 3'}
                opacity={0.82}
              />
            ))}

            {/* Issuer Polylines: solid traded segments + dashed muted forward-filled segments */}
            {issuerPaths.map((p) => (
              <g key={p.issuer}>
                {p.ffillD && (
                  <path
                    d={p.ffillD}
                    fill="none"
                    stroke={p.color}
                    strokeWidth={1.5}
                    strokeDasharray="3 3"
                    opacity={0.48}
                  />
                )}
                {p.tradedD && (
                  <path
                    d={p.tradedD}
                    fill="none"
                    stroke={p.color}
                    strokeWidth={2}
                    strokeLinejoin="round"
                  />
                )}
              </g>
            ))}

            {/* Official NYSE/Nasdaq Opening Rule, Marker & Snap-Back Bracket */}
            {showOpenRule && (
              <g>
                <line
                  x1={openX}
                  y1={padT}
                  x2={openX}
                  y2={padT + plotH}
                  stroke="var(--rule-strong)"
                  strokeWidth={1.5}
                />
                <text
                  x={Math.min(openX + 6, padL + plotW - 92)}
                  y={padT + 13}
                  fontSize="9.5"
                  fontWeight="600"
                  fontFamily="var(--font-mono)"
                  fill="var(--ink)"
                >
                  NYSE OPEN 09:30
                </text>

                {officialOpenY !== null &&
                  primaryPreOpenY !== null &&
                  Math.abs(officialOpenY - primaryPreOpenY) > 6 && (
                    <g>
                      <line
                        x1={openX - 5}
                        y1={primaryPreOpenY}
                        x2={openX - 5}
                        y2={officialOpenY}
                        stroke="var(--negative)"
                        strokeWidth={2.5}
                      />
                      {stripRow.realizedTlpBps !== null && stripRow.realizedTlpBps > 0 && (
                        <g>
                          <rect
                            x={tlpBadgeX}
                            y={Math.max(
                              padT + 2,
                              Math.min(padT + plotH - 18, (primaryPreOpenY + officialOpenY) / 2 - 9)
                            )}
                            width={80}
                            height={16}
                            rx={2}
                            fill="var(--surface)"
                            stroke="var(--negative)"
                            strokeWidth={0.9}
                          />
                          <text
                            x={tlpBadgeX + 40}
                            y={Math.max(
                              padT + 13.5,
                              Math.min(
                                padT + plotH - 6.5,
                                (primaryPreOpenY + officialOpenY) / 2 + 2.5
                              )
                            )}
                            textAnchor="middle"
                            fontSize="9.5"
                            fontWeight="600"
                            fontFamily="var(--font-mono)"
                            fill="var(--negative)"
                          >
                            TLP {Math.round(stripRow.realizedTlpBps)} bps
                          </text>
                        </g>
                      )}
                    </g>
                  )}

                {officialOpenY !== null && (
                  <g>
                    <circle cx={openX} cy={officialOpenY} r={5.5} fill="var(--ink)" />
                    <circle cx={openX} cy={officialOpenY} r={2.2} fill="var(--surface)" />
                  </g>
                )}
              </g>
            )}

            {/* Crosshair Hover Line & Dots */}
            {hoveredPoint && (
              <g>
                <line
                  x1={toX(hoveredPoint.ts)}
                  y1={padT}
                  x2={toX(hoveredPoint.ts)}
                  y2={padT + plotH + RAIL_H - 8}
                  stroke="var(--ink-muted)"
                  strokeDasharray="2 2"
                  strokeWidth={1}
                />
                {stripRow.issuers.map((iss) => {
                  const q = hoveredPoint.issuers[iss.issuer];
                  if (!q) return null;
                  const meta = getIssuerMeta(iss.issuer);
                  const color = theme === 'dark' ? meta.colorInk : meta.colorPaper;
                  return (
                    <circle
                      key={iss.issuer}
                      cx={toX(hoveredPoint.ts)}
                      cy={toY(yMode === 'bps' ? q.driftBps : q.priceUsd)}
                      r={4.2}
                      fill={color}
                      stroke="var(--surface)"
                      strokeWidth={1.5}
                    />
                  );
                })}
              </g>
            )}

            {/* X-Axis Timestamps */}
            {xTicks.map((t, i) => (
              <text
                key={`xt-${t.ts}`}
                x={t.x}
                y={H - 8}
                textAnchor={i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'}
                fontSize="9.5"
                fontFamily="var(--font-mono)"
                fill="var(--ink-muted)"
              >
                {formatEtTime(t.ts)}
              </text>
            ))}

            {/* Continuous Global Circadian Session Rail (Borjigin & He Fig. 1) */}
            <g transform={`translate(0, ${H + 4})`}>
              <line
                x1={padL}
                y1={0}
                x2={padL + plotW}
                y2={0}
                stroke="var(--rule)"
                strokeWidth={1}
              />
              {sessionRails.map((rail, idx) => {
                const ry = 8 + idx * 13;
                return (
                  <g key={rail.id}>
                    <text
                      x={padL - 8}
                      y={ry + 6.5}
                      textAnchor="end"
                      fontSize="8.5"
                      fontFamily="var(--font-mono)"
                      fill="var(--ink-faint)"
                    >
                      {rail.label}
                    </text>
                    <rect x={padL} y={ry} width={plotW} height={7} fill="var(--surface-subtle)" />
                    {rail.segs.map((s) => (
                      <rect
                        key={`${rail.id}-${s.x1.toFixed(1)}-${s.x2.toFixed(1)}`}
                        x={s.x1}
                        y={ry}
                        width={s.x2 - s.x1}
                        height={7}
                        fill="var(--ink)"
                        fillOpacity={idx === 0 ? 0.42 : idx === 1 ? 0.28 : 0.18}
                      />
                    ))}
                  </g>
                );
              })}
            </g>
          </svg>
        </section>
      )}
    </div>
  );
}
