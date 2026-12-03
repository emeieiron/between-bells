import type {
  SessionSummary,
  StatusResponse,
  StripRow,
  TermStructureBucket,
} from '@between-bells/shared';
import { formatBps, formatUsd } from '../lib/format';
import { DisconnectStrip } from '../components/DisconnectStrip';
import { DispatchesSection } from '../components/DispatchesSection';

interface HomePageProps {
  status: StatusResponse | null;
  sessions: SessionSummary[];
  activeSession: SessionSummary | null;
  rows: StripRow[];
  termStructure: TermStructureBucket[];
  theme: 'light' | 'dark';
  onSelectSession: (sessionId: string) => void;
  onSelectTicker: (ticker: string) => void;
}

export function HomePage({
  status,
  sessions,
  activeSession,
  rows,
  termStructure,
  theme,
  onSelectSession,
  onSelectTicker,
}: HomePageProps) {
  const medianAbsLiveDrift = (() => {
    const vals = rows
      .map((r) => (r.primaryDriftBps !== null ? Math.abs(r.primaryDriftBps) : null))
      .filter((v): v is number => v !== null)
      .sort((a, b) => a - b);
    if (vals.length === 0) return null;
    const mid = Math.floor(vals.length / 2);
    return vals.length % 2 === 1 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2;
  })();

  const medianPoolReserve = (() => {
    const vals = rows
      .map((r) => r.issuers[0]?.reserveUsd)
      .filter((v): v is number => v !== null && v !== undefined && v > 0)
      .sort((a, b) => a - b);
    if (vals.length === 0) return null;
    return vals[Math.floor(vals.length / 2)];
  })();

  return (
    <main className="mx-auto max-w-[1320px] px-4 py-7 sm:px-6">
      {/* Editorial Masthead */}
      <section className="border-b-2 pb-6" style={{ borderColor: 'var(--rule-strong)' }}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="micro-label">
            SOLANA TOKENIZED EQUITIES · EMPIRICAL MARKET-MICROSTRUCTURE PUBLICATION
          </span>
          <span className="font-mono-tabular text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {activeSession
              ? `${activeSession.label.toUpperCase()} (${activeSession.closeDate} → ${activeSession.openDate})`
              : 'LOADING SESSION'}
          </span>
        </div>

        <h1 className="font-serif-editorial mt-3 text-4xl font-bold tracking-tight sm:text-5xl">
          Between Bells
        </h1>

        <p className="font-serif-editorial mt-2 max-w-3xl text-lg italic leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
          Measuring the Liquidity-of-Time Premium on Solana tokenized U.S. equities when NYSE and Nasdaq are closed — separating genuine 24/7 price discovery from thin-liquidity overshoots that snap back at the opening bell.
        </p>

        {/* 4-Cell Architectural KPI Ribbon */}
        {activeSession && (
          <div
            className="mt-6 grid grid-cols-2 border lg:grid-cols-4"
            style={{
              borderColor: 'var(--rule)',
              backgroundColor: 'var(--surface)',
              borderRadius: '2px',
            }}
          >
            <div className="border-b border-r p-4 lg:border-b-0" style={{ borderColor: 'var(--rule)' }}>
              <div className="micro-label">Off-Hours Volume</div>
              <div className="font-mono-tabular mt-1.5 text-2xl font-semibold">
                {formatUsd(activeSession.aggregateVolumeUsd, true)}
              </div>
              <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {activeSession.tickerCount} tickers · {activeSession.dualIssuerCount} dual-issuer pairs
              </div>
            </div>

            <div className="border-b p-4 lg:border-b-0 lg:border-r" style={{ borderColor: 'var(--rule)' }}>
              <div className="micro-label">
                {activeSession.status === 'settled' ? 'Median Realized TLP' : 'Median Abs. Live Drift'}
              </div>
              <div className="font-mono-tabular mt-1.5 text-2xl font-semibold">
                {activeSession.status === 'settled'
                  ? formatBps(activeSession.medianRealizedTlpBps ?? activeSession.meanRealizedTlpBps, false)
                  : formatBps(medianAbsLiveDrift, false)}
              </div>
              <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {activeSession.status === 'settled'
                  ? `Mean ${formatBps(activeSession.meanRealizedTlpBps, false)} across ${activeSession.tickerCount} tickers`
                  : `Live median vs. ${activeSession.closeDate} close`}
              </div>
            </div>

            <div className="border-r p-4" style={{ borderColor: 'var(--rule)' }}>
              <div className="micro-label">Peak Cross-Issuer Split</div>
              <div className="font-mono-tabular mt-1.5 text-2xl font-semibold" style={{ color: 'var(--amber)' }}>
                {formatBps(activeSession.peakDispersionBps, false)}
              </div>
              <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                Widest xStocks vs. Backpack divergence
              </div>
            </div>

            <div className="p-4">
              <div className="micro-label">Median Active Pool Depth</div>
              <div className="font-mono-tabular mt-1.5 text-2xl font-semibold">
                {activeSession.medianFragilityRatio !== null
                  ? `${activeSession.medianFragilityRatio.toFixed(2)}×`
                  : formatUsd(medianPoolReserve, true)}
              </div>
              <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {activeSession.medianFragilityRatio !== null
                  ? 'Median off-hours fragility vs. weekday'
                  : `${status?.trackedPools ?? 23} verified Solana USDC pools`}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Hero: The Disconnect Strip */}
      {activeSession && rows.length > 0 ? (
        <DisconnectStrip
          session={activeSession}
          rows={rows}
          theme={theme}
          onSelectTicker={onSelectTicker}
        />
      ) : (
        <div
          className="mt-8 border p-12 text-center font-mono-tabular text-xs"
          style={{ borderColor: 'var(--rule)', backgroundColor: 'var(--surface)', color: 'var(--ink-muted)' }}
        >
          Loading verified Solana tokenized equity tape...
        </div>
      )}

      {/* Empirical Dispatches & Closure Term Structure */}
      <DispatchesSection
        sessions={sessions}
        termStructure={termStructure}
        selectedSessionId={activeSession?.sessionId ?? null}
        onSelectSession={onSelectSession}
      />

      {/* Editorial Colophon / Attribution */}
      <footer
        className="mt-14 border-t pt-5 pb-10 flex flex-wrap items-center justify-between gap-4 text-[11px]"
        style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}
      >
        <div>
          <strong style={{ color: 'var(--ink)' }}>Between Bells</strong> · Read-only empirical market-microstructure monitor. No wallet connect, no swaps, no synthetic data.
        </div>
        <div className="font-mono-tabular">
          On-chain data: CoinGecko Analyst API · Official prints: NYSE/Nasdaq via Yahoo Finance · Framework: TLP (Borjigin &amp; He, 2025)
        </div>
      </footer>
    </main>
  );
}
