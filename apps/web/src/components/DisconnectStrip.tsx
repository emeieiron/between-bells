import type { InstrumentCategory, SessionSummary, StripRow } from '@between-bells/shared';
import { useEffect, useMemo, useState } from 'react';
import { formatBps, formatPctFromBps, formatUsd, verdictMeta } from '../lib/format';
import { DataCredit } from './DataCredit';
import { DriftGauge } from './DriftGauge';

interface DisconnectStripProps {
  session: SessionSummary;
  rows: StripRow[];
  theme: 'light' | 'dark';
  onSelectTicker: (ticker: string) => void;
}

type FilterMode = 'ALL' | InstrumentCategory | 'DUAL';
type SortMode = 'absDrift' | 'dispersion' | 'realizedTlp' | 'volume' | 'fragility';

export function DisconnectStrip({ session, rows, theme, onSelectTicker }: DisconnectStripProps) {
  const [filter, setFilter] = useState<FilterMode>('ALL');
  const [sortBy, setSortBy] = useState<SortMode>(
    session.status === 'settled' ? 'realizedTlp' : 'absDrift'
  );

  // Reset stale sort mode when switching between settled and live sessions
  useEffect(() => {
    setSortBy((prev) => {
      if (session.status !== 'settled' && prev === 'realizedTlp') return 'absDrift';
      if (session.status === 'settled' && prev === 'absDrift') return 'realizedTlp';
      return prev;
    });
  }, [session.status]);

  const filteredRows = useMemo(() => {
    const sub = rows.filter((r) => {
      if (filter === 'ALL') return true;
      if (filter === 'DUAL') return r.isDualIssuer;
      return r.category === filter;
    });

    return [...sub].sort((a, b) => {
      switch (sortBy) {
        case 'absDrift':
          return Math.abs(b.primaryDriftBps ?? 0) - Math.abs(a.primaryDriftBps ?? 0);
        case 'dispersion':
          return (b.peakDispersionBps ?? -1) - (a.peakDispersionBps ?? -1);
        case 'realizedTlp':
          return (b.realizedTlpBps ?? -1) - (a.realizedTlpBps ?? -1);
        case 'volume':
          return b.totalVolumeUsd - a.totalVolumeUsd;
        case 'fragility':
          return (a.costToMove1PctUsd ?? Infinity) - (b.costToMove1PctUsd ?? Infinity);
        default:
          return 0;
      }
    });
  }, [rows, filter, sortBy]);

  // Robust percentile gauge scale so extreme crypto-proxy moves (-17%) don't squash normal equities
  // into the center rail; outliers past ±scaleBps render explicit overflow chevrons (◀/▶).
  // When filtered to <= 4 rows (e.g. Crypto-Proxy tab), expands to full max for direct comparison.
  const scaleBps = useMemo(() => {
    const rowPeaks: number[] = [];
    for (const r of filteredRows) {
      let peak = 0;
      for (const iss of r.issuers) {
        if (iss.latestDriftBps !== null) {
          peak = Math.max(peak, Math.abs(iss.latestDriftBps));
        }
      }
      if (r.officialGapBps !== null) {
        peak = Math.max(peak, Math.abs(r.officialGapBps));
      }
      if (peak > 0) rowPeaks.push(peak);
    }
    if (rowPeaks.length === 0) return 200;
    rowPeaks.sort((a, b) => a - b);

    const target =
      rowPeaks.length <= 4
        ? rowPeaks[rowPeaks.length - 1]
        : rowPeaks[Math.floor((rowPeaks.length - 1) * 0.72)] * 1.2;

    const clamped = Math.max(150, target);
    if (clamped <= 200) return 200;
    if (clamped <= 300) return 300;
    if (clamped <= 400) return 400;
    if (clamped <= 500) return 500;
    if (clamped <= 750) return 750;
    if (clamped <= 1000) return 1000;
    return Math.ceil(clamped / 250) * 250;
  }, [filteredRows]);

  const filterPills: Array<{ id: FilterMode; label: string }> = [
    { id: 'ALL', label: `All (${rows.length})` },
    { id: 'DUAL', label: `Dual-Issuer (${rows.filter((r) => r.isDualIssuer).length})` },
    { id: 'Tech', label: 'Tech' },
    { id: 'Crypto-Proxy', label: 'Crypto-Proxy' },
    { id: 'ETF', label: 'ETFs' },
    { id: 'Commodity', label: 'Gold' },
  ];

  return (
    <section aria-labelledby="strip-heading" className="mt-8">
      {/* Toolbar: Filters, Legend & Sort */}
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2
            id="strip-heading"
            className="font-serif-editorial text-2xl font-semibold tracking-tight"
          >
            The Disconnect Strip
          </h2>
          <p className="mt-0.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
            Solana DEX execution prices vs. official {session.closeDate} close (
            {session.durationHours}h window). Click any row to inspect the full Snap-Back Dossier.
          </p>
        </div>

        {/* Issuer Legend */}
        <div
          className="flex flex-wrap items-center gap-4 text-[11px] font-mono-tabular"
          style={{ color: 'var(--ink-muted)' }}
        >
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-block h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: 'var(--xstocks)' }}
            />
            xStocks (*x)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-block h-2.5 w-2.5 rotate-45"
              style={{ backgroundColor: 'var(--backpack)' }}
            />
            Backpack Sec.
          </span>
          {session.status === 'settled' && (
            <span className="inline-flex items-center gap-1.5">
              <span
                className="inline-block h-2.5 w-2.5 rounded-full border-2"
                style={{ borderColor: 'var(--ink)', backgroundColor: 'var(--surface)' }}
              />
              NYSE Open
            </span>
          )}
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-block h-2.5 w-4 border border-dashed"
              style={{ borderColor: 'var(--amber)', backgroundColor: 'rgba(183,121,31,0.14)' }}
            />
            ±1σ Band
          </span>
        </div>
      </div>

      {/* Filter & Sort Controls */}
      <div
        className="mb-3 flex flex-wrap items-center justify-between gap-3 border-y py-2.5"
        style={{ borderColor: 'var(--rule)' }}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          {filterPills.map((p) => {
            const active = filter === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => setFilter(p.id)}
                aria-pressed={active}
                className="cursor-pointer border px-2.5 py-1 text-[11px] font-medium transition-colors"
                style={{
                  borderRadius: '2px',
                  borderColor: active ? 'var(--rule-strong)' : 'var(--rule)',
                  backgroundColor: active ? 'var(--ink)' : 'var(--surface)',
                  color: active ? 'var(--bg)' : 'var(--ink-muted)',
                }}
              >
                {p.label}
              </button>
            );
          })}
        </div>

        <label className="flex w-full sm:w-auto items-center justify-between sm:justify-start gap-2 text-[11px]">
          <span className="micro-label shrink-0">Sort by</span>
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortMode)}
            className="font-mono-tabular flex-1 sm:flex-none cursor-pointer border px-2 py-1 text-[11px]"
            style={{
              borderRadius: '2px',
              borderColor: 'var(--rule)',
              backgroundColor: 'var(--surface)',
              color: 'var(--ink)',
            }}
          >
            <option value="absDrift">Absolute Drift</option>
            <option value="dispersion">Cross-Issuer Split</option>
            {session.status === 'settled' && (
              <option value="realizedTlp">Realized TLP (Overshoot)</option>
            )}
            <option value="volume">Off-Hours Volume</option>
            <option value="fragility">Most Fragile (1% Depth)</option>
          </select>
        </label>
      </div>

      {/* Semantic Accessible Responsive Table */}
      <section
        tabIndex={0}
        aria-labelledby="strip-heading"
        className="strip-table-region border"
        style={{
          borderColor: 'var(--rule)',
          backgroundColor: 'var(--surface)',
          borderRadius: '2px',
        }}
      >
        <table className="strip-table">
          <caption className="sr-only">
            Solana tokenized equities drift, cross-issuer dispersion, and Liquidity-of-Time Premium
            metrics for {session.label}
          </caption>
          <thead>
            <tr>
              <th scope="col" className="micro-label text-left">
                Ticker
              </th>
              <th scope="col" className="micro-label text-right">
                Close → {session.status === 'settled' ? 'Open' : 'Live'}
              </th>
              <th scope="col" className="micro-label text-center">
                Drift Gauge vs. Close (bps)
              </th>
              <th scope="col" className="micro-label text-right">
                {session.status === 'settled' ? 'Realized TLP' : 'Primary Drift'}
              </th>
              <th scope="col" className="micro-label text-right">
                Issuer Split
              </th>
              <th scope="col" className="micro-label text-right">
                1% Depth / RT
              </th>
              <th scope="col" className="micro-label text-right">
                Off-Hours Vol
              </th>
              <th scope="col" className="micro-label text-right">
                Verdict
              </th>
            </tr>
          </thead>
          <tbody>
            {filteredRows.length === 0 ? (
              <tr>
                <td
                  colSpan={8}
                  className="py-10 text-center font-mono-tabular text-xs"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  No tickers match this category filter.
                </td>
              </tr>
            ) : (
              filteredRows.map((row) => {
                const vm = verdictMeta(row.verdict);
                const badgeColor =
                  vm.tone === 'positive'
                    ? 'var(--positive)'
                    : vm.tone === 'negative'
                      ? 'var(--negative)'
                      : vm.tone === 'amber'
                        ? 'var(--amber)'
                        : vm.tone === 'live'
                          ? 'var(--xstocks)'
                          : 'var(--ink-muted)';

                const primaryDrift = row.primaryDriftBps ?? 0;
                const driftColor =
                  Math.abs(primaryDrift) < 15
                    ? 'var(--ink-muted)'
                    : primaryDrift > 0
                      ? 'var(--positive)'
                      : 'var(--negative)';
                const dossierHref = `/session/${encodeURIComponent(session.sessionId)}/${encodeURIComponent(row.ticker)}`;
                const primaryJup = row.issuers[0]?.jupiterDepth;

                return (
                  <tr
                    key={row.ticker}
                    onClick={(e) => {
                      if ((e.target as HTMLElement).closest('a')) return;
                      onSelectTicker(row.ticker);
                    }}
                  >
                    <th scope="row" className="text-left font-normal">
                      <a
                        href={dossierHref}
                        onClick={(e) => {
                          if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
                            e.preventDefault();
                            onSelectTicker(row.ticker);
                          }
                        }}
                        className="block no-underline"
                      >
                        <div className="flex items-baseline gap-2">
                          <span
                            className="font-mono-tabular text-sm font-bold tracking-tight"
                            style={{ color: 'var(--ink)' }}
                          >
                            {row.ticker}
                          </span>
                          <span
                            className="text-[10px] uppercase tracking-wider"
                            style={{ color: 'var(--ink-faint)' }}
                          >
                            {row.category}
                          </span>
                          {row.isIssuerDepeg && (
                            <span
                              className="border px-1 text-[9px] font-mono-tabular uppercase"
                              style={{ borderColor: 'var(--negative)', color: 'var(--negative)' }}
                            >
                              DEPEG
                            </span>
                          )}
                        </div>
                        <div
                          className="text-[11px] truncate max-w-[260px] md:max-w-[165px]"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {row.name}
                        </div>
                      </a>
                    </th>

                    <td
                      data-label={session.status === 'settled' ? 'Close → Open' : 'Close → Live'}
                      className="font-mono-tabular text-right text-xs whitespace-nowrap"
                    >
                      <div style={{ color: 'var(--ink-muted)' }}>{formatUsd(row.refCloseUsd)}</div>
                      <div className="font-semibold" style={{ color: 'var(--ink)' }}>
                        {session.status === 'settled' && row.officialOpenUsd !== null
                          ? `${formatUsd(row.officialOpenUsd)}`
                          : formatUsd(row.issuers[0]?.latestPriceUsd)}
                      </div>
                    </td>

                    <td data-label="Drift Gauge" className="gauge-cell min-w-[235px]">
                      <DriftGauge row={row} scaleBps={scaleBps} theme={theme} />
                    </td>

                    <td
                      data-label={session.status === 'settled' ? 'Realized TLP' : 'Primary Drift'}
                      className="font-mono-tabular text-right whitespace-nowrap"
                    >
                      {session.status === 'settled' ? (
                        <div>
                          <div
                            className="text-xs font-semibold"
                            style={{
                              color:
                                (row.realizedTlpBps ?? 0) >= 40
                                  ? 'var(--negative)'
                                  : (row.realizedTlpBps ?? 0) > 0
                                    ? 'var(--amber)'
                                    : 'var(--positive)',
                            }}
                          >
                            {formatBps(row.realizedTlpBps, false)}
                          </div>
                          <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                            {row.discoverySharePct !== null
                              ? `${row.discoverySharePct.toFixed(0)}% disc.`
                              : `Gap ${formatPctFromBps(row.officialGapBps)}`}
                          </div>
                        </div>
                      ) : (
                        <div>
                          <div className="text-xs font-semibold" style={{ color: driftColor }}>
                            {formatBps(row.primaryDriftBps)}
                          </div>
                          <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                            {formatPctFromBps(row.primaryDriftBps)}
                          </div>
                        </div>
                      )}
                    </td>

                    <td
                      data-label="Issuer Split"
                      className="font-mono-tabular text-right whitespace-nowrap"
                    >
                      {row.isDualIssuer ? (
                        <div>
                          <div
                            className="text-xs font-semibold"
                            style={{
                              color:
                                (row.peakDispersionBps ?? 0) >= 80 ? 'var(--amber)' : 'var(--ink)',
                            }}
                          >
                            {formatBps(
                              session.status === 'live'
                                ? row.liveDispersionBps
                                : row.peakDispersionBps,
                              false
                            )}
                          </div>
                          <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                            {session.status === 'live' && row.peakDispersionBps !== null
                              ? `pk ${Math.round(row.peakDispersionBps)}`
                              : 'peak split'}
                          </div>
                        </div>
                      ) : (
                        <span className="text-[11px]" style={{ color: 'var(--ink-faint)' }}>
                          Single
                        </span>
                      )}
                    </td>

                    <td
                      data-label="1% Depth Floor"
                      className="font-mono-tabular text-right whitespace-nowrap"
                    >
                      <div className="text-xs font-medium" style={{ color: 'var(--ink)' }}>
                        {primaryJup
                          ? `${primaryJup.roundTrip10kBps.toFixed(0)} bps RT`
                          : formatUsd(row.costToMove1PctUsd, true)}
                      </div>
                      <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                        {primaryJup
                          ? `Jup $10K · Flr ${formatUsd(row.costToMove1PctUsd, true)}`
                          : row.fragilityRatio !== null
                            ? `${row.fragilityRatio.toFixed(1)}× vs wkday`
                            : row.empiricalImpactBpsPer10k !== null
                              ? `${row.empiricalImpactBpsPer10k.toFixed(1)} bps/$10k`
                              : `Res ${formatUsd(row.issuers[0]?.reserveUsd, true)}`}
                      </div>
                    </td>

                    <td
                      data-label="Off-Hours Vol"
                      className="font-mono-tabular text-right text-xs whitespace-nowrap"
                    >
                      {formatUsd(row.totalVolumeUsd, true)}
                    </td>

                    <td data-label="Verdict" className="text-right whitespace-nowrap">
                      <span
                        className="font-mono-tabular inline-block border px-2 py-0.5 text-[10px] font-semibold tracking-wider uppercase"
                        style={{
                          borderRadius: '2px',
                          borderColor: badgeColor,
                          color: badgeColor,
                        }}
                      >
                        {vm.shortLabel}
                      </span>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </section>
      <DataCredit others="Official closes: Yahoo Finance · Round trips: Jupiter quotes" />
    </section>
  );
}
