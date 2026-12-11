import type { SessionSummary, TermStructureBucket } from '@between-bells/shared';
import { formatBps, formatUsd } from '../lib/format';
import { DataCredit } from './DataCredit';

interface DispatchesSectionProps {
  sessions: SessionSummary[];
  termStructure: TermStructureBucket[];
  selectedSessionId: string | null;
  onSelectSession: (sessionId: string) => void;
  /** True while the archive is still loading, so the empty columns show a placeholder. */
  loading?: boolean;
}

export function DispatchesSection({
  sessions,
  termStructure,
  selectedSessionId,
  onSelectSession,
  loading = false,
}: DispatchesSectionProps) {
  const settled = sessions.filter((s) => s.status === 'settled');
  // Highlight flagship weekend/holiday editions + most recent settled overnight
  const featured = [
    ...settled.filter((s) => s.sessionType !== 'overnight'),
    ...settled.filter((s) => s.sessionType === 'overnight').slice(0, 2),
  ].slice(0, 3);

  return (
    <section aria-labelledby="dispatches-heading" className="mt-12">
      <div className="border-t-2 pt-5" style={{ borderColor: 'var(--rule-strong)' }}>
        <div className="mb-6 flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <span className="micro-label">Empirical Archive & Term Structure</span>
            <h2
              id="dispatches-heading"
              className="font-serif-editorial mt-1 text-2xl font-semibold tracking-tight"
            >
              Settled Editions & Closure Term Structure
            </h2>
          </div>
          <p className="text-xs max-w-md" style={{ color: 'var(--ink-muted)' }}>
            Every NYSE/Nasdaq closure is archived from CoinGecko 5-minute OHLCV and live DEX prints,
            then settled against official opening auctions.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Settled Editorial Dispatches */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:col-span-8">
            {featured.length === 0 && (
              <div
                className="border p-6 text-center font-mono-tabular text-xs md:col-span-2"
                style={{
                  borderColor: 'var(--rule)',
                  backgroundColor: 'var(--surface)',
                  color: 'var(--ink-muted)',
                  borderRadius: '2px',
                }}
              >
                {loading ? 'Loading settled editions...' : 'No settled editions archived yet.'}
              </div>
            )}
            {featured.map((s, idx) => {
              const isSelected = s.sessionId === selectedSessionId;
              const disc = s.verdictBreakdown.PRICE_DISCOVERY ?? 0;
              const ovs =
                (s.verdictBreakdown.PARTIAL_OVERSHOOT ?? 0) +
                (s.verdictBreakdown.MIRAGE_REVERSAL ?? 0);
              const stale =
                (s.verdictBreakdown.STALE_TAPE ?? 0) + (s.verdictBreakdown.QUIET_TAPE ?? 0);
              const total = Math.max(1, s.tickerCount);

              return (
                <article
                  key={s.sessionId}
                  className="flex flex-col justify-between border p-5 transition-colors"
                  style={{
                    backgroundColor: 'var(--surface)',
                    borderColor: isSelected ? 'var(--rule-strong)' : 'var(--rule)',
                    borderRadius: '2px',
                  }}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="micro-label">
                        EDITION 0{idx + 1} · {s.durationHours}H {s.sessionType.replace('_', ' ')}
                      </span>
                      <span
                        className="font-mono-tabular text-[11px]"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {s.closeDate} → {s.openDate}
                      </span>
                    </div>

                    <h3 className="font-serif-editorial mt-2 text-lg font-semibold leading-snug">
                      {s.editorialHeadline ?? s.label}
                    </h3>

                    {s.editorialSummary && (
                      <p
                        className="mt-2 text-xs leading-relaxed"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {s.editorialSummary}
                      </p>
                    )}

                    {/* Mini Verdict Distribution Bar */}
                    <div className="mt-4">
                      <div
                        className="flex h-2 w-full overflow-hidden"
                        style={{ backgroundColor: 'var(--surface-subtle)' }}
                      >
                        <div
                          style={{
                            width: `${(disc / total) * 100}%`,
                            backgroundColor: 'var(--positive)',
                          }}
                          title={`Price Discovery: ${disc}`}
                        />
                        <div
                          style={{
                            width: `${(ovs / total) * 100}%`,
                            backgroundColor: 'var(--negative)',
                          }}
                          title={`Overshoot / Mirage: ${ovs}`}
                        />
                        <div
                          style={{
                            width: `${(stale / total) * 100}%`,
                            backgroundColor: 'var(--ink-faint)',
                          }}
                          title={`Stale / Quiet: ${stale}`}
                        />
                      </div>
                      <div
                        className="mt-1.5 flex justify-between font-mono-tabular text-[10px]"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        <span>{disc} Discovery</span>
                        <span>{ovs} Overshoot</span>
                        <span>{stale} Stale/Quiet</span>
                      </div>
                    </div>
                  </div>

                  <div
                    className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t pt-3"
                    style={{ borderColor: 'var(--rule)' }}
                  >
                    <div className="flex gap-4 font-mono-tabular text-[11px]">
                      <span>
                        <span style={{ color: 'var(--ink-muted)' }}>Med TLP </span>
                        <strong>
                          {formatBps(s.medianRealizedTlpBps ?? s.meanRealizedTlpBps, false)}
                        </strong>
                      </span>
                      <span>
                        <span style={{ color: 'var(--ink-muted)' }}>Peak Split </span>
                        <strong>{formatBps(s.peakDispersionBps, false)}</strong>
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => onSelectSession(s.sessionId)}
                      className="font-mono-tabular cursor-pointer border px-2.5 py-1 text-[10.5px] font-semibold uppercase"
                      style={{
                        borderRadius: '2px',
                        borderColor: 'var(--rule-strong)',
                        backgroundColor: isSelected ? 'var(--ink)' : 'transparent',
                        color: isSelected ? 'var(--bg)' : 'var(--ink)',
                      }}
                    >
                      {isSelected ? 'Viewing' : 'Inspect Tape →'}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>

          {/* Empirical Term Structure Panel */}
          <aside
            className="flex flex-col justify-between border p-5 lg:col-span-4"
            style={{
              backgroundColor: 'var(--surface)',
              borderColor: 'var(--rule)',
              borderRadius: '2px',
            }}
          >
            <div>
              <span className="micro-label">Borjigin & He (2025) Empirical Test</span>
              <h3 className="font-serif-editorial mt-1.5 text-lg font-semibold leading-snug">
                TLP Term Structure by Closure Length
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                Theory predicts off-hours dislocation scales with closure horizon (√τ). Empirical
                medians across settled Solana sessions (early archive; converges as more closures
                settle):
              </p>

              <div className="mt-4 space-y-3">
                {termStructure.length === 0 && (
                  <div
                    className="border p-3 font-mono-tabular text-[11px]"
                    style={{
                      borderColor: 'var(--rule)',
                      backgroundColor: 'var(--bg)',
                      color: 'var(--ink-muted)',
                    }}
                  >
                    {loading ? 'Loading closure buckets...' : 'No settled closures yet.'}
                  </div>
                )}
                {termStructure.map((b) => {
                  const primaryTlp = b.medianRealizedTlpBps ?? b.meanRealizedTlpBps;
                  const maxTlp = Math.max(
                    25,
                    ...termStructure.map((x) => x.medianRealizedTlpBps ?? x.meanRealizedTlpBps ?? 0)
                  );
                  const barPct =
                    primaryTlp !== null ? Math.min(100, (primaryTlp / maxTlp) * 100) : 0;
                  return (
                    <div
                      key={b.sessionType}
                      className="border p-3"
                      style={{ borderColor: 'var(--rule)', backgroundColor: 'var(--bg)' }}
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-xs font-semibold">{b.label}</span>
                        <span
                          className="font-mono-tabular text-[10px]"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          n={b.sessionCount} · avg {b.avgDurationHours}h
                        </span>
                      </div>
                      <div className="mt-2 h-1.5 w-full" style={{ backgroundColor: 'var(--rule)' }}>
                        <div
                          className="h-full"
                          style={{ width: `${barPct}%`, backgroundColor: 'var(--xstocks)' }}
                        />
                      </div>
                      <div className="mt-2 grid grid-cols-3 gap-2 font-mono-tabular text-[11px]">
                        <div>
                          <div
                            className="text-[9.5px] uppercase"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            Median TLP
                          </div>
                          <strong>{formatBps(primaryTlp, false)}</strong>
                          {b.meanRealizedTlpBps !== null && (
                            <div className="text-[9.5px]" style={{ color: 'var(--ink-faint)' }}>
                              mean {b.meanRealizedTlpBps.toFixed(0)}
                            </div>
                          )}
                        </div>
                        <div>
                          <div
                            className="text-[9.5px] uppercase"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            Avg Peak Split
                          </div>
                          <strong
                            title={
                              b.sessionCount === 1
                                ? 'Peak Split of the one settled session in this bucket'
                                : `Average of the Peak Split of each of the ${b.sessionCount} settled sessions`
                            }
                          >
                            {formatBps(b.meanPeakDispersionBps, false)}
                          </strong>
                        </div>
                        <div>
                          <div
                            className="text-[9.5px] uppercase"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            Volume
                          </div>
                          <strong>{formatUsd(b.totalVolumeUsd, true)}</strong>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <p
              className="mt-4 border-t pt-3 text-[11px] italic font-serif-editorial"
              style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}
            >
              Adapted from Borjigin & He (2025) for two-sided spot tokenized equities; updates
              automatically after every Wall Street opening auction.
            </p>
          </aside>
        </div>
        <DataCredit others="Official opening auctions: Yahoo Finance" />
      </div>
    </section>
  );
}
