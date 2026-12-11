import type {
  IntradayBasisResponse,
  RwaEcosystemResponse,
  SessionSummary,
  StatusResponse,
  StripRow,
  TermStructureBucket,
} from '@between-bells/shared';
import { useState } from 'react';
import { COINGECKO_API_URL } from '../components/DataCredit';
import { DisconnectStrip } from '../components/DisconnectStrip';
import { DispatchesSection } from '../components/DispatchesSection';
import { IntradayBasisStrip } from '../components/IntradayBasisStrip';
import { RwaEcosystemBar } from '../components/RwaEcosystemBar';
import { useIsSampleData } from '../lib/data-mode';
import { formatBps, formatUsd } from '../lib/format';

interface HomePageProps {
  status: StatusResponse | null;
  sessions: SessionSummary[];
  activeSession: SessionSummary | null;
  rows: StripRow[];
  termStructure: TermStructureBucket[];
  intraday: IntradayBasisResponse | null;
  rwaEcosystem: RwaEcosystemResponse | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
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
  intraday,
  rwaEcosystem,
  loading,
  error,
  onRetry,
  theme,
  onSelectSession,
  onSelectTicker,
}: HomePageProps) {
  const isRegularHours = status?.clock.regime === 'REGULAR_HOURS';
  const sample = useIsSampleData();
  const [viewMode, setViewMode] = useState<'auto' | 'closure' | 'intraday'>('auto');
  const showIntraday =
    intraday !== null &&
    intraday.rows.length > 0 &&
    (viewMode === 'intraday' || (viewMode === 'auto' && isRegularHours));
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
            {sample && <span style={{ color: 'var(--amber)' }}>SAMPLE DATA · </span>}
            {activeSession
              ? `${activeSession.label.toUpperCase()} (${activeSession.closeDate} → ${activeSession.openDate})`
              : 'LOADING SESSION'}
          </span>
        </div>

        <h1
          className="font-serif-editorial mt-3 font-bold tracking-tight"
          style={{ fontSize: 'clamp(2rem, 1.4rem + 2.5vw, 3.1rem)', lineHeight: 1.08 }}
        >
          Between Bells
        </h1>

        <p
          className="font-serif-editorial mt-2 max-w-3xl text-base sm:text-lg italic leading-relaxed"
          style={{ color: 'var(--ink-muted)' }}
        >
          Measuring the Liquidity-of-Time Premium on Solana tokenized U.S. equities when NYSE and
          Nasdaq are closed — separating genuine 24/7 price discovery from thin-liquidity overshoots
          that snap back at the opening bell.
        </p>

        {/* 4-Cell Architectural KPI Ribbon */}
        {activeSession && (
          <div
            className="mt-5 sm:mt-6 grid grid-cols-2 border lg:grid-cols-4"
            style={{
              borderColor: 'var(--rule)',
              backgroundColor: 'var(--surface)',
              borderRadius: '2px',
            }}
          >
            <div
              className="border-b border-r p-3 sm:p-4 lg:border-b-0 min-w-0"
              style={{ borderColor: 'var(--rule)' }}
            >
              <div className="micro-label">Off-Hours Volume</div>
              <div className="font-mono-tabular mt-1 sm:mt-1.5 text-lg sm:text-2xl font-semibold">
                {formatUsd(activeSession.aggregateVolumeUsd, true)}
              </div>
              <div
                className="mt-0.5 text-[10.5px] sm:text-[11px]"
                style={{ color: 'var(--ink-muted)' }}
              >
                {activeSession.tickerCount} tickers · {activeSession.dualIssuerCount} dual-issuer
              </div>
            </div>

            <div
              className="border-b p-3 sm:p-4 lg:border-b-0 lg:border-r min-w-0"
              style={{ borderColor: 'var(--rule)' }}
            >
              <div className="micro-label">
                {activeSession.status === 'settled'
                  ? 'Median Realized TLP'
                  : 'Median Abs. Live Drift'}
              </div>
              <div className="font-mono-tabular mt-1 sm:mt-1.5 text-lg sm:text-2xl font-semibold">
                {activeSession.status === 'settled'
                  ? formatBps(
                      activeSession.medianRealizedTlpBps ?? activeSession.meanRealizedTlpBps,
                      false
                    )
                  : formatBps(medianAbsLiveDrift, false)}
              </div>
              <div
                className="mt-0.5 text-[10.5px] sm:text-[11px]"
                style={{ color: 'var(--ink-muted)' }}
              >
                {activeSession.status === 'settled'
                  ? `Mean ${formatBps(activeSession.meanRealizedTlpBps, false)} (${activeSession.tickerCount} tickers)`
                  : `Live median vs. ${activeSession.closeDate} close`}
              </div>
            </div>

            <div className="border-r p-3 sm:p-4 min-w-0" style={{ borderColor: 'var(--rule)' }}>
              <div className="micro-label">Peak Cross-Issuer Split</div>
              <div
                className="font-mono-tabular mt-1 sm:mt-1.5 text-lg sm:text-2xl font-semibold"
                style={{ color: 'var(--amber)' }}
              >
                {formatBps(activeSession.peakDispersionBps, false)}
              </div>
              <div
                className="mt-0.5 text-[10.5px] sm:text-[11px]"
                style={{ color: 'var(--ink-muted)' }}
              >
                Widest xStocks vs. Backpack split
              </div>
            </div>

            <div className="p-3 sm:p-4 min-w-0">
              <div className="micro-label">
                {activeSession.medianFragilityRatio !== null
                  ? 'Median Liquidity Fragility'
                  : 'Median Active Pool Depth'}
              </div>
              <div className="font-mono-tabular mt-1 sm:mt-1.5 text-lg sm:text-2xl font-semibold">
                {activeSession.medianFragilityRatio !== null
                  ? `${activeSession.medianFragilityRatio.toFixed(2)}×`
                  : formatUsd(medianPoolReserve, true)}
              </div>
              <div
                className="mt-0.5 text-[10.5px] sm:text-[11px]"
                style={{ color: 'var(--ink-muted)' }}
              >
                {activeSession.medianFragilityRatio !== null
                  ? 'Off-hours vs. weekday baseline'
                  : `${status?.trackedPools ?? 23} verified Solana pools`}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Live Intraday RWA Basis / Off-Hours Closure Mode Switcher */}
      {intraday && intraday.rows.length > 0 && (
        <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
          <div
            className="grid w-full grid-cols-2 sm:inline-flex sm:w-auto border"
            style={{ borderColor: 'var(--rule)', borderRadius: '2px' }}
          >
            <button
              type="button"
              onClick={() => setViewMode('closure')}
              aria-pressed={!showIntraday}
              className="font-mono-tabular cursor-pointer px-3 py-2 sm:py-1.5 text-[11px] font-medium border-0 text-center"
              style={{
                backgroundColor: !showIntraday ? 'var(--ink)' : 'transparent',
                color: !showIntraday ? 'var(--bg)' : 'var(--ink-muted)',
              }}
            >
              Off-Hours TLP Strip
            </button>
            <button
              type="button"
              onClick={() => setViewMode('intraday')}
              aria-pressed={showIntraday}
              className="font-mono-tabular cursor-pointer px-3 py-2 sm:py-1.5 text-[11px] font-medium border-0 text-center"
              style={{
                backgroundColor: showIntraday ? 'var(--ink)' : 'transparent',
                color: showIntraday ? 'var(--bg)' : 'var(--ink-muted)',
              }}
            >
              {isRegularHours ? '● Live Intraday Basis' : 'Intraday RWA Basis'}
            </button>
          </div>
          {isRegularHours && !showIntraday && (
            <span className="font-mono-tabular text-[11px]" style={{ color: 'var(--positive)' }}>
              NYSE is open — switch to Live Intraday RWA Basis for real-time spot parity
            </span>
          )}
        </div>
      )}

      {/* Hero: Live Intraday Basis OR The Disconnect Strip */}
      {error ? (
        <div
          className="mt-8 border p-8 text-center font-mono-tabular text-xs"
          style={{
            borderColor: 'var(--negative)',
            backgroundColor: 'var(--surface)',
            color: 'var(--negative)',
          }}
        >
          <div>Unable to load tape: {error}</div>
          <button
            type="button"
            onClick={onRetry}
            className="mt-3 cursor-pointer border px-3 py-1 text-[11px] font-semibold uppercase"
            style={{
              borderColor: 'var(--rule-strong)',
              backgroundColor: 'transparent',
              color: 'var(--ink)',
            }}
          >
            Retry
          </button>
        </div>
      ) : showIntraday && intraday ? (
        <IntradayBasisStrip data={intraday} theme={theme} onSelectTicker={onSelectTicker} />
      ) : loading && rows.length === 0 ? (
        <div
          className="mt-8 border p-12 text-center font-mono-tabular text-xs"
          style={{
            borderColor: 'var(--rule)',
            backgroundColor: 'var(--surface)',
            color: 'var(--ink-muted)',
          }}
        >
          Loading verified Solana tokenized equity tape...
        </div>
      ) : activeSession && rows.length > 0 ? (
        <DisconnectStrip
          session={activeSession}
          rows={rows}
          theme={theme}
          onSelectTicker={onSelectTicker}
        />
      ) : (
        <div
          className="mt-8 border p-12 text-center font-mono-tabular text-xs"
          style={{
            borderColor: 'var(--rule)',
            backgroundColor: 'var(--surface)',
            color: 'var(--ink-muted)',
          }}
        >
          No ticker metrics archived yet for this session.
        </div>
      )}

      {/* Empirical Dispatches & Closure Term Structure */}
      <DispatchesSection
        sessions={sessions}
        termStructure={termStructure}
        selectedSessionId={activeSession?.sessionId ?? null}
        onSelectSession={onSelectSession}
        loading={loading}
      />

      {/* Global CoinGecko RWA & 24/7 Perpetuals Ecosystem Context */}
      {rwaEcosystem && <RwaEcosystemBar data={rwaEcosystem} onSelectTicker={onSelectTicker} />}

      {/* Editorial Footer */}
      <footer
        className="mt-14 border-t pt-5 flex flex-wrap items-center justify-between gap-4 text-[11px]"
        style={{
          borderColor: 'var(--rule)',
          color: 'var(--ink-muted)',
          paddingBottom: 'max(2.5rem, env(safe-area-inset-bottom, 0px))',
        }}
      >
        <div className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
          <img
            src="/favicon.svg"
            alt=""
            width={16}
            height={16}
            className="h-4 w-4 rounded-[3px] shrink-0"
          />
          <strong style={{ color: 'var(--ink)' }}>Between Bells</strong>
          {sample ? (
            <span className="font-mono-tabular">
              · Sample data, generated locally in the shape of CoinGecko API data
            </span>
          ) : (
            <span className="font-mono-tabular">
              · Market data powered by{' '}
              <a
                href={COINGECKO_API_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
                style={{ color: 'var(--ink)' }}
              >
                CoinGecko API
              </a>
            </span>
          )}
        </div>
        <div className="font-mono-tabular flex flex-wrap items-center gap-4">
          <a
            href="https://t.me/betweenbells"
            target="_blank"
            rel="noreferrer"
            className="underline"
            style={{ color: 'var(--ink)' }}
          >
            Telegram
          </a>
          <a
            href="/rss.xml"
            target="_blank"
            rel="noreferrer"
            className="underline"
            style={{ color: 'var(--ink)' }}
          >
            RSS Feed
          </a>
        </div>
      </footer>
    </main>
  );
}
