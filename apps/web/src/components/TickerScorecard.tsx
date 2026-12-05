import type { TickerHistoryResponse } from '@between-bells/shared';
import { getIssuerMeta } from '@between-bells/shared';
import { formatBps, formatUsd, verdictMeta } from '../lib/format';

interface TickerScorecardProps {
  history: TickerHistoryResponse;
  activeSessionId: string;
  theme: 'light' | 'dark';
  onSelectSession: (sessionId: string) => void;
}

export function TickerScorecard({
  history,
  activeSessionId,
  theme,
  onSelectSession,
}: TickerScorecardProps) {
  return (
    <section
      aria-labelledby="scorecard-heading"
      className="mt-6 border p-5"
      style={{
        backgroundColor: 'var(--surface)',
        borderColor: 'var(--rule)',
        borderRadius: '2px',
      }}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <span className="micro-label">
            Cross-Session Track Record · Issuer Accuracy Scorecard
          </span>
          <h3 id="scorecard-heading" className="font-serif-editorial mt-1 text-xl font-semibold">
            {history.ticker} Multi-Session Profile ({history.settledSessions} settled)
          </h3>
        </div>
        <span className="font-mono-tabular text-[11px]" style={{ color: 'var(--ink-muted)' }}>
          Excludes single-issuer depegs from median TLP
        </span>
      </div>

      {/* Trailing Cross-Session KPI Strip */}
      <div
        className="mt-4 grid grid-cols-2 gap-3 border-y py-3.5 sm:grid-cols-5 font-mono-tabular"
        style={{ borderColor: 'var(--rule)' }}
      >
        <div>
          <div className="text-[10px] uppercase" style={{ color: 'var(--ink-muted)' }}>
            Discovery Rate
          </div>
          <div className="mt-0.5 text-base font-semibold" style={{ color: 'var(--positive)' }}>
            {history.priceDiscoveryRatePct !== null
              ? `${history.priceDiscoveryRatePct.toFixed(0)}%`
              : '—'}
          </div>
        </div>
        <div>
          <div className="text-[10px] uppercase" style={{ color: 'var(--ink-muted)' }}>
            Overshoot / Mirage
          </div>
          <div className="mt-0.5 text-base font-semibold" style={{ color: 'var(--negative)' }}>
            {history.mirageRatePct !== null ? `${history.mirageRatePct.toFixed(0)}%` : '—'}
          </div>
        </div>
        <div>
          <div className="text-[10px] uppercase" style={{ color: 'var(--ink-muted)' }}>
            Median TLP
          </div>
          <div className="mt-0.5 text-base font-semibold">
            {formatBps(history.medianRealizedTlpBps, false)}
          </div>
        </div>
        <div>
          <div className="text-[10px] uppercase" style={{ color: 'var(--ink-muted)' }}>
            Median Split
          </div>
          <div className="mt-0.5 text-base font-semibold" style={{ color: 'var(--amber)' }}>
            {formatBps(history.medianPeakDispersionBps, false)}
          </div>
        </div>
        <div>
          <div className="text-[10px] uppercase" style={{ color: 'var(--ink-muted)' }}>
            Med. Convergence
          </div>
          <div className="mt-0.5 text-base font-semibold">
            {history.medianConvergenceMinutes !== null
              ? `${history.medianConvergenceMinutes} min`
              : '—'}
          </div>
        </div>
      </div>

      {/* Head-to-Head Issuer Scorecard */}
      {history.issuerScorecard.length > 0 && (
        <div className="mt-4">
          <div className="micro-label mb-2">
            Issuer Tracking Scorecard vs. Official NYSE/Nasdaq Open
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {history.issuerScorecard.map((sc) => {
              const meta = getIssuerMeta(sc.issuer);
              const color = theme === 'dark' ? meta.colorInk : meta.colorPaper;
              return (
                <div
                  key={sc.issuer}
                  className="border p-3 font-mono-tabular text-xs"
                  style={{ borderColor: 'var(--rule)', backgroundColor: 'var(--bg)' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <span style={{ color, fontWeight: 700 }}>{sc.tokenSymbol}</span>{' '}
                      <span style={{ color: 'var(--ink-muted)' }}>({meta.shortLabel})</span>
                    </div>
                    <span className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                      n={sc.sessionsCount} settled
                    </span>
                  </div>
                  <div className="mt-2 grid grid-cols-3 gap-2 text-[11px]">
                    <div>
                      <div className="text-[9.5px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                        Med |Err| Open
                      </div>
                      <strong>{formatBps(sc.medianAbsOpenErrorBps, false)}</strong>
                    </div>
                    <div>
                      <div className="text-[9.5px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                        Depegs
                      </div>
                      <strong
                        style={{ color: sc.depegCount > 0 ? 'var(--negative)' : 'var(--positive)' }}
                      >
                        {sc.depegCount}
                      </strong>
                    </div>
                    <div>
                      <div className="text-[9.5px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                        {sc.medianRoundTrip10kBps !== null ? 'Med $10K RT' : 'Med Pool TVL'}
                      </div>
                      <strong>
                        {sc.medianRoundTrip10kBps !== null
                          ? `${sc.medianRoundTrip10kBps.toFixed(1)} bps`
                          : formatUsd(sc.medianReserveUsd, true)}
                      </strong>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Trailing Session History Table */}
      {history.sessions.length > 0 && (
        <section
          tabIndex={0}
          aria-labelledby="scorecard-heading"
          className="mt-4 overflow-x-auto border"
          style={{ borderColor: 'var(--rule)' }}
        >
          <table className="w-full border-collapse font-mono-tabular text-xs">
            <thead>
              <tr
                className="border-b text-left"
                style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--rule-strong)' }}
              >
                <th scope="col" className="micro-label px-3 py-2">
                  Session
                </th>
                <th scope="col" className="micro-label px-3 py-2 text-right">
                  Wall St Gap
                </th>
                <th scope="col" className="micro-label px-3 py-2 text-right">
                  Realized TLP
                </th>
                <th scope="col" className="micro-label px-3 py-2 text-right">
                  Peak Split
                </th>
                <th scope="col" className="micro-label px-3 py-2 text-right">
                  Volume
                </th>
                <th scope="col" className="micro-label px-3 py-2 text-right">
                  Verdict
                </th>
              </tr>
            </thead>
            <tbody>
              {history.sessions.map((pt) => {
                const active = pt.sessionId === activeSessionId;
                const vm = verdictMeta(pt.verdict);
                return (
                  <tr
                    key={pt.sessionId}
                    className="border-b last:border-b-0"
                    style={{
                      borderColor: 'var(--rule)',
                      backgroundColor: active ? 'var(--surface-subtle)' : undefined,
                    }}
                  >
                    <td className="px-3 py-2 whitespace-nowrap">
                      <a
                        href={`/session/${encodeURIComponent(pt.sessionId)}/${encodeURIComponent(history.ticker)}`}
                        onClick={(e) => {
                          if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
                            e.preventDefault();
                            onSelectSession(pt.sessionId);
                          }
                        }}
                        className="underline font-semibold"
                        style={{ color: 'var(--ink)' }}
                      >
                        {pt.sessionId}
                      </a>{' '}
                      <span className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                        ({pt.durationHours}h)
                      </span>
                      {pt.isIssuerDepeg && (
                        <span
                          className="ml-1.5 border px-1 text-[9px] uppercase"
                          style={{ borderColor: 'var(--negative)', color: 'var(--negative)' }}
                        >
                          DEPEG
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      {formatBps(pt.officialGapBps)}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap font-semibold">
                      {pt.verdict === 'LIVE' ? 'Live' : formatBps(pt.realizedTlpBps, false)}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      {formatBps(pt.peakDispersionBps, false)}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      {formatUsd(pt.totalVolumeUsd, true)}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap text-[10px] uppercase font-semibold">
                      {vm.shortLabel}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}
    </section>
  );
}
