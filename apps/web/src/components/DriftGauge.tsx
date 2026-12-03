import type { StripRow } from '@between-bells/shared';
import { getIssuerMeta } from '@between-bells/shared';

interface DriftGaugeProps {
  row: StripRow;
  scaleBps: number;
  theme: 'light' | 'dark';
}

/**
 * Horizontal SVG Drift Gauge centered at 0.00% (prior official close S_c):
 * - Shaded ±1σ expected closure variance band
 * - Distinct issuer markers: Vermilion circle (xStocks), Cobalt diamond (Backpack)
 * - Highlighted tension bar whenever cross-issuer dispersion >= 35 bps
 * - Hollow official NYSE Open tick on settled sessions so snap-back is legible at a glance
 */
export function DriftGauge({ row, scaleBps, theme }: DriftGaugeProps) {
  const W = 280;
  const H = 36;
  const padX = 14;
  const midX = W / 2;
  const halfSpan = (W - padX * 2) / 2;

  const clampBps = (v: number) => Math.max(-scaleBps, Math.min(scaleBps, v));
  const toX = (bps: number) => midX + (clampBps(bps) / scaleBps) * halfSpan;

  const bandHalfPx = Math.min(halfSpan, (row.expectedBandBps / scaleBps) * halfSpan);

  const issuerDots = row.issuers
    .filter((i) => i.latestDriftBps !== null)
    .map((i) => {
      const meta = getIssuerMeta(i.issuer);
      const color = theme === 'dark' ? meta.colorInk : meta.colorPaper;
      const bps = i.latestDriftBps!;
      const overflow: -1 | 0 | 1 = bps < -scaleBps ? -1 : bps > scaleBps ? 1 : 0;
      return {
        issuer: i.issuer,
        symbol: i.tokenSymbol,
        bps,
        x: toX(bps),
        color,
        shape: meta.markerShape,
        overflow,
      };
    });

  const showTension =
    issuerDots.length >= 2 && (row.liveDispersionBps ?? 0) >= 35;
  const tensionMinX = showTension ? Math.min(...issuerDots.map((d) => d.x)) : 0;
  const tensionMaxX = showTension ? Math.max(...issuerDots.map((d) => d.x)) : 0;

  const openX = row.officialGapBps !== null ? toX(row.officialGapBps) : null;
  const openOverflow: -1 | 0 | 1 =
    row.officialGapBps !== null
      ? row.officialGapBps < -scaleBps
        ? -1
        : row.officialGapBps > scaleBps
          ? 1
          : 0
      : 0;

  return (
    <div className="mx-auto flex w-full max-w-[290px] flex-col items-stretch">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-9 w-full overflow-visible"
        role="img"
        aria-label={`${row.ticker} drift gauge vs prior close`}
      >
        {/* Subtle ±1σ expected variance corridor */}
        <rect
          x={midX - bandHalfPx}
          y={7}
          width={bandHalfPx * 2}
          height={22}
          fill="var(--amber)"
          fillOpacity={0.11}
          stroke="var(--amber)"
          strokeOpacity={0.32}
          strokeDasharray="2 2"
          strokeWidth={0.75}
        />

        {/* Horizontal track rail */}
        <line
          x1={padX}
          y1={18}
          x2={W - padX}
          y2={18}
          stroke="var(--rule)"
          strokeWidth={1}
        />

        {/* End tick caps */}
        <line x1={padX} y1={14} x2={padX} y2={22} stroke="var(--rule)" strokeWidth={1} />
        <line x1={W - padX} y1={14} x2={W - padX} y2={22} stroke="var(--rule)" strokeWidth={1} />

        {/* Center 0.00% prior official close hairline */}
        <line
          x1={midX}
          y1={4}
          x2={midX}
          y2={32}
          stroke="var(--rule-strong)"
          strokeWidth={1.1}
        />

        {/* Cross-issuer tension bar when split > 35 bps */}
        {showTension && (
          <line
            x1={tensionMinX}
            y1={18}
            x2={tensionMaxX}
            y2={18}
            stroke="var(--amber)"
            strokeWidth={3.5}
            strokeLinecap="round"
            opacity={0.75}
          />
        )}

        {/* Official NYSE/Nasdaq Open marker on settled sessions */}
        {openX !== null && (
          <g>
            <line
              x1={openX}
              y1={6}
              x2={openX}
              y2={30}
              stroke="var(--ink)"
              strokeWidth={1.5}
              strokeDasharray="2 1.5"
            />
            {openOverflow !== 0 ? (
              <polygon
                points={
                  openOverflow < 0
                    ? `${padX - 6},18 ${padX + 2},13 ${padX + 2},23`
                    : `${W - padX + 6},18 ${W - padX - 2},13 ${W - padX - 2},23`
                }
                fill="var(--surface)"
                stroke="var(--ink)"
                strokeWidth={1.5}
              />
            ) : (
              <circle
                cx={openX}
                cy={18}
                r={4.2}
                fill="var(--surface)"
                stroke="var(--ink)"
                strokeWidth={1.6}
              />
            )}
          </g>
        )}

        {/* Issuer dots (xStocks circle, Backpack diamond; overflow chevron when clipped past ±scaleBps) */}
        {issuerDots.map((d, idx) => {
          if (d.overflow !== 0) {
            const dy = idx === 0 ? 0 : idx % 2 === 1 ? -4 : 4;
            const cy = 18 + dy;
            return (
              <polygon
                key={d.issuer}
                points={
                  d.overflow < 0
                    ? `${padX - 7},${cy} ${padX + 2},${cy - 5.2} ${padX + 2},${cy + 5.2}`
                    : `${W - padX + 7},${cy} ${W - padX - 2},${cy - 5.2} ${W - padX - 2},${cy + 5.2}`
                }
                fill={d.color}
                stroke="var(--surface)"
                strokeWidth={1.1}
              />
            );
          }
          return d.shape === 'diamond' ? (
            <polygon
              key={d.issuer}
              points={`${d.x},12.2 ${d.x + 5.8},18 ${d.x},23.8 ${d.x - 5.8},18`}
              fill={d.color}
              stroke="var(--surface)"
              strokeWidth={1.2}
            />
          ) : (
            <circle
              key={d.issuer}
              cx={d.x}
              cy={18}
              r={5.2}
              fill={d.color}
              stroke="var(--surface)"
              strokeWidth={1.2}
            />
          );
        })}
      </svg>

      {/* Compact issuer price readout line under gauge */}
      <div className="flex items-center justify-between gap-2 font-mono-tabular text-[10px]" style={{ color: 'var(--ink-muted)' }}>
        <span>-{Math.round(scaleBps)}</span>
        <span className="truncate">
          {issuerDots.map((d, idx) => (
            <span key={d.issuer}>
              {idx > 0 && ' · '}
              {d.overflow < 0 && <span style={{ color: d.color }}>◀ </span>}
              <span style={{ color: d.color, fontWeight: 600 }}>{d.symbol}</span>{' '}
              {d.bps > 0 ? `+${Math.round(d.bps)}` : Math.round(d.bps)}
              {d.overflow > 0 && <span style={{ color: d.color }}> ▶</span>}
            </span>
          ))}
        </span>
        <span>+{Math.round(scaleBps)}</span>
      </div>
    </div>
  );
}
