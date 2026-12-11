import type {
  DossierResponse,
  SwapPrint,
  TickerHistoryResponse,
  TickerIntelligenceResponse,
} from '@between-bells/shared';
import { getIssuerMeta } from '@between-bells/shared';
import { useEffect, useMemo, useState } from 'react';
import type { OhlcvTickEvent, PoolStatsEvent, PriceTickEvent } from '../App';
import { DataCredit } from '../components/DataCredit';
import { EditorialCardDialog } from '../components/EditorialCardDialog';
import { ImpactExplorer } from '../components/ImpactExplorer';
import { PrintTape } from '../components/PrintTape';
import { SnapBackChart } from '../components/SnapBackChart';
import { TickerIntelModules } from '../components/TickerIntelModules';
import { TickerScorecard } from '../components/TickerScorecard';
import { api } from '../lib/api';
import { formatBps, formatPctFromBps, formatUsd, verdictMeta } from '../lib/format';

interface TickerDossierPageProps {
  sessionId: string;
  ticker: string;
  theme: 'light' | 'dark';
  livePrints: SwapPrint[];
  freshTxHashes: Set<string>;
  latestPriceTick: PriceTickEvent | null;
  livePoolStats: PoolStatsEvent | null;
  latestOhlcvTick: OhlcvTickEvent | null;
  onSelectSession: (sessionId: string) => void;
  onBack: () => void;
}

export function TickerDossierPage({
  sessionId,
  ticker,
  theme,
  livePrints,
  freshTxHashes,
  latestPriceTick,
  livePoolStats,
  latestOhlcvTick,
  onSelectSession,
  onBack,
}: TickerDossierPageProps) {
  const [dossier, setDossier] = useState<DossierResponse | null>(null);
  const [history, setHistory] = useState<TickerHistoryResponse | null>(null);
  const [intel, setIntel] = useState<TickerIntelligenceResponse | null>(null);
  const [intelLoading, setIntelLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showBand, setShowBand] = useState(true);
  const [cardModalOpen, setCardModalOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setDossier(null);
    setError(null);
    api
      .getTickerDossier(sessionId, ticker)
      .then((res) => {
        if (!cancelled) setDossier(res);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, ticker]);

  useEffect(() => {
    let cancelled = false;
    setHistory(null);
    setIntel(null);
    setIntelLoading(true);
    api
      .getTickerHistory(ticker)
      .then((res) => {
        if (!cancelled) setHistory(res);
      })
      .catch(() => {});
    api
      .getTickerIntelligence(ticker)
      .then((res) => {
        if (!cancelled) setIntel(res);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setIntelLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ticker]);

  // Propagate real-time CoinGecko G3 (OnchainOHLCV) 5m candle ticks onto live SnapBackChart
  useEffect(() => {
    if (!latestOhlcvTick) return;
    setDossier((prev) => {
      if (prev?.session.status !== 'live' || prev.stripRow.ticker !== latestOhlcvTick.ticker) {
        return prev;
      }
      const bucketTs = Math.floor(latestOhlcvTick.ts / 300) * 300;
      const driftBps =
        Math.round(
          ((latestOhlcvTick.close - prev.stripRow.refCloseUsd) / prev.stripRow.refCloseUsd) *
            10_000 *
            100
        ) / 100;
      const series = [...prev.series];
      const last = series[series.length - 1];
      if (last && Math.abs(last.ts - bucketTs) < 300) {
        series[series.length - 1] = {
          ...last,
          issuers: {
            ...last.issuers,
            [latestOhlcvTick.issuer]: {
              priceUsd: Math.round(latestOhlcvTick.close * 10000) / 10000,
              driftBps,
              volumeUsd: Math.round(latestOhlcvTick.volumeUsd),
            },
          },
        };
      } else if (last && bucketTs > last.ts) {
        series.push({
          ...last,
          ts: bucketTs,
          issuers: {
            ...last.issuers,
            [latestOhlcvTick.issuer]: {
              priceUsd: Math.round(latestOhlcvTick.close * 10000) / 10000,
              driftBps,
              volumeUsd: Math.round(latestOhlcvTick.volumeUsd),
            },
          },
        });
      } else {
        return prev;
      }
      return { ...prev, series };
    });
  }, [latestOhlcvTick]);

  const topTraderAddresses = useMemo(
    () => new Set((intel?.topTraders ?? []).map((t) => t.address)),
    [intel?.topTraders]
  );

  // Propagate real-time SSE price_tick updates into live dossiers so header marks never freeze
  useEffect(() => {
    if (!latestPriceTick) return;
    setDossier((prev) => {
      if (prev?.session.status !== 'live' || prev.stripRow.ticker !== latestPriceTick.ticker) {
        return prev;
      }
      let changed = false;
      const issuers = prev.stripRow.issuers.map((iss) => {
        if (iss.poolAddress !== latestPriceTick.poolAddress) return iss;
        changed = true;
        const driftBps =
          Math.round(
            ((latestPriceTick.priceUsd - prev.stripRow.refCloseUsd) / prev.stripRow.refCloseUsd) *
              10_000 *
              100
          ) / 100;
        return {
          ...iss,
          latestPriceUsd: Math.round(latestPriceTick.priceUsd * 10000) / 10000,
          latestDriftBps: driftBps,
        };
      });
      if (!changed) return prev;
      const px = issuers
        .map((i) => i.latestPriceUsd)
        .filter((p): p is number => p !== null && p > 0);
      const liveDisp =
        px.length >= 2
          ? Math.round(
              ((Math.max(...px) - Math.min(...px)) / prev.stripRow.refCloseUsd) * 10_000 * 100
            ) / 100
          : null;
      return {
        ...prev,
        stripRow: {
          ...prev.stripRow,
          issuers,
          primaryDriftBps: issuers[0]?.latestDriftBps ?? prev.stripRow.primaryDriftBps,
          liveDispersionBps: liveDisp,
        },
      };
    });
  }, [latestPriceTick]);

  if (error) {
    return (
      <main className="mx-auto max-w-[1320px] px-4 py-10 sm:px-6">
        <button
          type="button"
          onClick={onBack}
          className="font-mono-tabular cursor-pointer border px-3 py-1 text-xs mb-4"
          style={{
            borderColor: 'var(--rule-strong)',
            backgroundColor: 'transparent',
            color: 'var(--ink)',
          }}
        >
          ← Back to The Tape
        </button>
        <div
          className="border p-6 font-mono-tabular text-xs"
          style={{ borderColor: 'var(--negative)', color: 'var(--negative)' }}
        >
          Failed to load dossier: {error}
        </div>
      </main>
    );
  }

  if (!dossier) {
    return (
      <main className="mx-auto max-w-[1320px] px-4 py-10 sm:px-6">
        <div
          className="border p-10 text-center font-mono-tabular text-xs"
          style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}
        >
          Loading {ticker} dossier for {sessionId}...
        </div>
      </main>
    );
  }

  const { session, stripRow } = dossier;
  const vm = verdictMeta(stripRow.verdict);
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

  // Merge live SSE swap prints for this ticker when viewing a live session
  // Deduplicate by (txHash, poolAddress, ts) so atomic dual-pool arb swaps keep BOTH legs!
  const mergedPrints: SwapPrint[] = (() => {
    if (session.status !== 'live') return dossier.recentPrints;
    const tickerLive = livePrints.filter((p) => p.ticker === stripRow.ticker);
    const seen = new Set<string>();
    const out: SwapPrint[] = [];
    for (const p of [...tickerLive, ...dossier.recentPrints]) {
      const k = `${p.txHash}-${p.poolAddress}-${p.ts}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(p);
    }
    return out.sort((a, b) => b.ts - a.ts);
  })();

  const discoveryPct = stripRow.discoverySharePct ?? 0;
  const overshootPct =
    stripRow.discoverySharePct !== null ? Math.max(0, 100 - stripRow.discoverySharePct) : 0;
  // Complement integer rounding guarantees displayed percentages always sum to exactly 100%
  const discoveryInt = stripRow.discoverySharePct !== null ? Math.round(discoveryPct) : 0;
  const overshootInt = stripRow.discoverySharePct !== null ? Math.max(0, 100 - discoveryInt) : 0;

  return (
    <main className="mx-auto max-w-[1320px] px-4 py-6 sm:px-6">
      {/* Top Breadcrumb & Media Action Bar */}
      <div className="mb-5 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <button
          type="button"
          onClick={onBack}
          className="font-mono-tabular self-start cursor-pointer border px-3 py-1.5 text-xs font-medium"
          style={{
            borderRadius: '2px',
            borderColor: 'var(--rule)',
            backgroundColor: 'var(--surface)',
            color: 'var(--ink)',
          }}
        >
          ← Back to The Tape
        </button>

        <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-center">
          <button
            type="button"
            onClick={() => setCardModalOpen(true)}
            className="font-mono-tabular cursor-pointer border px-3.5 py-2 sm:py-1.5 text-xs font-semibold uppercase tracking-wider text-center"
            style={{
              borderRadius: '2px',
              borderColor: 'var(--rule-strong)',
              backgroundColor: 'var(--ink)',
              color: 'var(--bg)',
            }}
          >
            Export Editorial Card (.png)
          </button>

          <a
            href={api.getNotebookUrl(session.sessionId, stripRow.ticker)}
            download={`between-bells-${stripRow.ticker}-${session.sessionId}.ipynb`}
            className="font-mono-tabular inline-flex items-center justify-center border px-3.5 py-2 sm:py-1.5 text-xs font-semibold uppercase tracking-wider no-underline text-center"
            style={{
              borderRadius: '2px',
              borderColor: 'var(--rule-strong)',
              backgroundColor: 'var(--surface)',
              color: 'var(--ink)',
            }}
          >
            Verify Math (.ipynb)
          </a>
        </div>
      </div>

      {/* Dossier Masthead Header */}
      <header
        className="mb-6 border-y-2 py-4 sm:py-5 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between"
        style={{ borderColor: 'var(--rule-strong)' }}
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="micro-label">
              {stripRow.exchange} · {stripRow.category} · {session.label} ({session.durationHours}H)
            </span>
            <span
              className="font-mono-tabular border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider"
              style={{ borderColor: badgeColor, color: badgeColor, borderRadius: '2px' }}
            >
              {vm.label}
            </span>
          </div>

          <h1
            className="font-serif-editorial mt-2 font-bold tracking-tight"
            style={{ fontSize: 'clamp(1.75rem, 1.25rem + 2vw, 2.35rem)', lineHeight: 1.15 }}
          >
            {stripRow.ticker}{' '}
            <span className="font-normal" style={{ color: 'var(--ink-muted)' }}>
              — {stripRow.name}
            </span>
          </h1>
        </div>

        {/* Official Reference Anchors */}
        <div className="grid grid-cols-3 gap-3 sm:flex sm:flex-wrap sm:gap-6 font-mono-tabular">
          <div className="min-w-0">
            <div className="micro-label">Prior Close</div>
            <div className="mt-0.5 text-base sm:text-xl font-semibold">
              {formatUsd(stripRow.refCloseUsd)}
            </div>
            <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
              {session.closeDate}
            </div>
          </div>

          <div className="min-w-0">
            <div className="micro-label">
              {stripRow.officialOpenUsd !== null ? 'Official Open' : 'Live Mark'}
            </div>
            <div className="mt-0.5 text-base sm:text-xl font-semibold">
              {stripRow.officialOpenUsd !== null
                ? formatUsd(stripRow.officialOpenUsd)
                : formatUsd(stripRow.issuers[0]?.latestPriceUsd)}
            </div>
            <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
              {stripRow.officialGapBps !== null
                ? `Gap ${formatPctFromBps(stripRow.officialGapBps)}`
                : `Drift ${formatBps(stripRow.primaryDriftBps)}`}
            </div>
          </div>

          <div className="min-w-0">
            <div className="micro-label">
              30d <span className="normal-case">σ</span>
            </div>
            <div className="mt-0.5 text-base sm:text-xl font-semibold">
              {(stripRow.volatility30dAnn * 100).toFixed(1)}%
            </div>
            <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
              Band ±{Math.round(stripRow.expectedBandBps)} bps
            </div>
          </div>
        </div>
      </header>

      {/* Hero Module: Snap-Back Chart + Global Session Rail */}
      <SnapBackChart
        dossier={dossier}
        theme={theme}
        showBand={showBand}
        onToggleBand={() => setShowBand((b) => !b)}
      />
      <DataCredit others="Official close and open: Yahoo Finance" />

      {/* Two-Column Microstructure Breakdown */}
      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Left: Empirical Verdict, TLP Decomposition & Venue Anatomy */}
        <div
          className="border p-5 flex flex-col justify-between"
          style={{
            backgroundColor: 'var(--surface)',
            borderColor: 'var(--rule)',
            borderRadius: '2px',
          }}
        >
          <div>
            <span className="micro-label">Empirical Verdict &amp; TLP Decomposition</span>
            <h3 className="font-serif-editorial mt-1 text-lg font-semibold">{vm.label}</h3>
            <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
              {vm.description}
            </p>

            {/* Stacked Discovery vs Realized TLP Bar */}
            {session.status === 'settled' && stripRow.discoverySharePct !== null && (
              <div className="mt-4">
                <div className="flex justify-between font-mono-tabular text-[11px] mb-1.5">
                  <span style={{ color: 'var(--positive)' }}>
                    Confirmed Discovery: <strong>{discoveryInt}%</strong>
                  </span>
                  <span style={{ color: 'var(--negative)' }}>
                    Realized TLP Overshoot: <strong>{overshootInt}%</strong>
                  </span>
                </div>
                <div
                  className="flex h-3 w-full overflow-hidden"
                  style={{ backgroundColor: 'var(--surface-subtle)' }}
                >
                  <div style={{ width: `${discoveryPct}%`, backgroundColor: 'var(--positive)' }} />
                  <div style={{ width: `${overshootPct}%`, backgroundColor: 'var(--negative)' }} />
                </div>
              </div>
            )}

            {/* 4 Key Quantitative Readouts */}
            <div
              className="mt-4 grid grid-cols-2 gap-3 border-y py-3.5 font-mono-tabular"
              style={{ borderColor: 'var(--rule)' }}
            >
              <div>
                <div className="text-[10px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                  Realized TLP (Overshoot)
                </div>
                <div className="mt-0.5 text-base font-semibold">
                  {session.status === 'settled'
                    ? formatBps(stripRow.realizedTlpBps, false)
                    : 'Pending Open'}
                </div>
              </div>

              <div>
                <div className="text-[10px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                  Dark-Window Peak Drift
                </div>
                <div className="mt-0.5 text-base font-semibold">
                  {formatBps(stripRow.darkPeakDriftBps)}
                </div>
              </div>

              <div>
                <div className="text-[10px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                  Post-Open Convergence
                </div>
                <div className="mt-0.5 text-base font-semibold">
                  {stripRow.convergenceMinutes !== null
                    ? `${stripRow.convergenceMinutes} min`
                    : session.status === 'settled'
                      ? '> 240 min'
                      : 'Pending'}
                </div>
              </div>

              <div>
                <div className="text-[10px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                  ±1σ Corridor Breach
                </div>
                <div className="mt-0.5 text-base font-semibold">
                  {stripRow.modelBandBreachPct !== null
                    ? `${stripRow.modelBandBreachPct}% of bars`
                    : '—'}
                </div>
              </div>
            </div>

            {/* Venue & Holder Concentration Anatomy */}
            <div className="mt-4">
              <div className="micro-label mb-2">
                Solana Issuer Venues &amp; Holder Concentration
              </div>
              <div className="space-y-2">
                {stripRow.issuers.map((iss) => {
                  const meta = getIssuerMeta(iss.issuer);
                  const color = theme === 'dark' ? meta.colorInk : meta.colorPaper;
                  return (
                    <div
                      key={iss.poolAddress}
                      className="flex flex-wrap items-center justify-between gap-2 border px-3 py-2 font-mono-tabular text-[11px]"
                      style={{ borderColor: 'var(--rule)', backgroundColor: 'var(--bg)' }}
                    >
                      <div>
                        <span style={{ color, fontWeight: 700 }}>{iss.tokenSymbol}</span>{' '}
                        <span style={{ color: 'var(--ink-muted)' }}>
                          ({meta.shortLabel} · {iss.dexId}/{iss.quoteSymbol})
                        </span>
                      </div>
                      <div
                        className="flex items-center gap-3"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {iss.top10HolderPct !== null && (
                          <span>
                            Top-10:{' '}
                            <strong style={{ color: 'var(--ink)' }}>
                              {iss.top10HolderPct.toFixed(1)}%
                            </strong>
                          </span>
                        )}
                        {iss.holderCount !== null && (
                          <span>{iss.holderCount.toLocaleString()} holders</span>
                        )}
                        <a
                          href={`https://solscan.io/account/${iss.poolAddress}`}
                          target="_blank"
                          rel="noreferrer"
                          className="underline"
                          style={{ color: 'var(--ink)' }}
                        >
                          Pool ↗
                        </a>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          <p
            className="mt-4 text-[11px] leading-relaxed italic font-serif-editorial"
            style={{ color: 'var(--ink-muted)' }}
          >
            {dossier.methodologyNote}
          </p>
        </div>

        {/* Right: Liquidity Fragility & Impact Explorer */}
        <ImpactExplorer row={stripRow} isSettled={session.status === 'settled'} theme={theme} />
      </div>

      {/* Cross-Session Ticker Track Record & Issuer Accuracy Scorecard */}
      {history && history.sessions.length > 0 && (
        <TickerScorecard
          history={history}
          activeSessionId={session.sessionId}
          theme={theme}
          onSelectSession={onSelectSession}
        />
      )}

      {/* CoinGecko Pro Multi-Venue CEX/DEX, Perps, Top Traders, 30d Holders & All Solana Pools */}
      <TickerIntelModules
        intel={intel}
        loading={intelLoading}
        ticker={stripRow.ticker}
        category={stripRow.category}
        livePoolStats={livePoolStats}
        theme={theme}
      />

      {/* Live / Archived Print Tape */}
      <PrintTape
        prints={mergedPrints}
        issuers={stripRow.issuers.map((i) => i.issuer)}
        isLive={session.status === 'live'}
        freshTxHashes={freshTxHashes}
        topTraderAddresses={topTraderAddresses}
        theme={theme}
      />

      {/* Native <dialog> Editorial Card PNG Exporter */}
      <EditorialCardDialog
        open={cardModalOpen}
        onClose={() => setCardModalOpen(false)}
        dossier={dossier}
        defaultTheme={theme}
        defaultShowBand={showBand}
      />
    </main>
  );
}
