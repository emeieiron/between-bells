import type { PoolWindowStats, TickerIntelligenceResponse } from '@between-bells/shared';
import { getIssuerMeta } from '@between-bells/shared';
import { useState } from 'react';
import { formatBps, formatUsd } from '../lib/format';
import { COINGECKO_API_URL, DataCredit } from './DataCredit';

export interface LivePoolStatsSnap {
  poolAddress: string;
  ticker: string;
  issuer: string;
  ts: number;
  m5: PoolWindowStats;
  h1: PoolWindowStats;
}

interface TickerIntelModulesProps {
  intel: TickerIntelligenceResponse | null;
  loading: boolean;
  ticker: string;
  category: string;
  livePoolStats: LivePoolStatsSnap | null;
  theme: 'light' | 'dark';
}

function shortAddr(addr: string): string {
  if (addr.length <= 10) return addr;
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

function HolderSparkline({
  points,
  color,
}: {
  points: Array<{ date: string; holders: number }>;
  color: string;
}) {
  if (points.length < 2) return null;
  const W = 220;
  const H = 44;
  const pad = 4;
  const vals = points.map((p) => p.holders);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = Math.max(1, max - min);
  const d = points
    .map((p, idx) => {
      const x = pad + (idx / (points.length - 1)) * (W - pad * 2);
      const y = pad + (1 - (p.holders - min) / span) * (H - pad * 2);
      return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const area = `${d} L${(W - pad).toFixed(1)},${H - pad} L${pad},${H - pad} Z`;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-11 w-full max-w-[220px]" aria-hidden="true">
      <path d={area} fill={color} fillOpacity={0.12} />
      <path d={d} fill="none" stroke={color} strokeWidth={1.75} strokeLinejoin="round" />
    </svg>
  );
}

export function TickerIntelModules({
  intel,
  loading,
  ticker,
  category,
  livePoolStats,
  theme,
}: TickerIntelModulesProps) {
  const [liquidityTab, setLiquidityTab] = useState<'holders' | 'pools'>('holders');

  if (loading && !intel) {
    return (
      <section
        aria-label="CoinGecko Pro Market Intelligence"
        className="mt-6 border p-5 font-mono-tabular text-xs"
        style={{
          backgroundColor: 'var(--surface)',
          borderColor: 'var(--rule)',
          borderRadius: '2px',
          color: 'var(--ink-muted)',
        }}
      >
        Loading CoinGecko Pro venue depth, top traders, 30d holders, and RWA perpetuals for {ticker}
        ...
      </section>
    );
  }

  if (!intel) return null;

  const { cexVsDex, solanaPools, topTraders, holderAnalytics, derivatives } = intel;
  const depthRatio =
    cexVsDex.totalDexDepth2PctUsd > 0 && cexVsDex.totalCexDepth2PctUsd > 0
      ? cexVsDex.totalCexDepth2PctUsd / cexVsDex.totalDexDepth2PctUsd
      : null;

  return (
    <section aria-labelledby="cg-intel-heading" className="mt-6 space-y-6">
      <div
        className="flex flex-wrap items-baseline justify-between gap-2 border-t-2 pt-4"
        style={{ borderColor: 'var(--rule-strong)' }}
      >
        <div>
          <span className="micro-label">CoinGecko Pro Onchain &amp; Venue Intelligence</span>
          <h2
            id="cg-intel-heading"
            className="font-serif-editorial mt-0.5 text-xl sm:text-2xl font-semibold"
          >
            {ticker} Multi-Venue Depth, Traders &amp; 24/7 Perpetuals
          </h2>
        </div>
        <span className="font-mono-tabular text-[11px]" style={{ color: 'var(--ink-muted)' }}>
          {cexVsDex.cexCount} CEX · {solanaPools.poolCount} Solana pools · live CoinGecko Pro cache
        </span>
      </div>

      {/* Row 1: Three-Way CEX vs. DEX Venue Matrix + 24/7 Perps & Live WS Orderflow */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Feature 1: Three-Way Price Discovery Matrix (Wall St <-> CEX <-> Solana DEX) */}
        <div
          className="border p-4 sm:p-5 lg:col-span-7 flex flex-col justify-between"
          style={{
            backgroundColor: 'var(--surface)',
            borderColor: 'var(--rule)',
            borderRadius: '2px',
          }}
        >
          <div>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <span className="micro-label">Multi-Venue Fragmentation · CEX vs. DEX</span>
                <h3 className="font-serif-editorial mt-1 text-lg font-semibold">
                  24/7 CEX Orderbooks vs. Solana DEX Pools
                </h3>
              </div>
              {depthRatio !== null && depthRatio >= 1.5 && (
                <span
                  className="font-mono-tabular border px-2 py-0.5 text-[10.5px] font-semibold"
                  style={{
                    borderColor: 'var(--amber)',
                    color: 'var(--amber)',
                    borderRadius: '2px',
                  }}
                >
                  CEX {depthRatio.toFixed(1)}× deeper (±2%)
                </span>
              )}
            </div>

            {/* CEX vs DEX KPI Ribbon */}
            <div
              className="mt-3 grid grid-cols-2 gap-3 border-y py-3 sm:grid-cols-4 font-mono-tabular"
              style={{ borderColor: 'var(--rule)' }}
            >
              <div className="min-w-0">
                <div className="text-[9.5px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                  Best CEX Mark
                </div>
                <div className="mt-0.5 text-sm font-semibold">
                  {formatUsd(cexVsDex.bestCexPriceUsd)}
                </div>
                <div className="text-[10px] truncate" style={{ color: 'var(--ink-muted)' }}>
                  {cexVsDex.bestCexMarket ?? 'No CEX pair'}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[9.5px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                  CEX vs DEX Basis
                </div>
                <div
                  className="mt-0.5 text-sm font-semibold"
                  style={{
                    color:
                      cexVsDex.cexVsSolanaDexBasisBps !== null &&
                      Math.abs(cexVsDex.cexVsSolanaDexBasisBps) >= 35
                        ? 'var(--amber)'
                        : 'var(--ink)',
                  }}
                >
                  {formatBps(cexVsDex.cexVsSolanaDexBasisBps)}
                </div>
                <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                  Solana vs CEX
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[9.5px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                  Best Spreads
                </div>
                <div className="mt-0.5 text-sm font-semibold">
                  {cexVsDex.bestCexSpreadBps !== null
                    ? `${cexVsDex.bestCexSpreadBps.toFixed(1)} bps`
                    : '—'}
                </div>
                <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                  vs{' '}
                  {cexVsDex.bestDexSpreadBps !== null
                    ? `${cexVsDex.bestDexSpreadBps.toFixed(0)} bps DEX`
                    : '—'}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[9.5px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                  Total ±2% Depth
                </div>
                <div className="mt-0.5 text-sm font-semibold">
                  {formatUsd(cexVsDex.totalCexDepth2PctUsd, true)}
                </div>
                <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                  vs {formatUsd(cexVsDex.totalDexDepth2PctUsd, true)} DEX
                </div>
              </div>
            </div>

            {cexVsDex.venues.length === 0 ? (
              <div
                className="py-6 text-center font-mono-tabular text-xs"
                style={{ color: 'var(--ink-muted)' }}
              >
                No active CoinGecko CEX/DEX venue tickers reported for this wrapper.
              </div>
            ) : (
              <section
                tabIndex={0}
                aria-label={`${ticker} CEX vs DEX venues`}
                className="mt-3 overflow-x-auto border"
                style={{ borderColor: 'var(--rule)' }}
              >
                <table className="w-full border-collapse font-mono-tabular text-xs">
                  <thead>
                    <tr
                      className="border-b text-left"
                      style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--rule-strong)' }}
                    >
                      <th scope="col" className="micro-label px-2.5 py-2">
                        Venue
                      </th>
                      <th scope="col" className="micro-label px-2.5 py-2 text-right">
                        Price
                      </th>
                      <th scope="col" className="micro-label px-2.5 py-2 text-right">
                        Spread
                      </th>
                      <th scope="col" className="micro-label px-2.5 py-2 text-right">
                        ±2% Depth
                      </th>
                      <th scope="col" className="micro-label px-2.5 py-2 text-right">
                        24h Vol
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {cexVsDex.venues.slice(0, 8).map((v) => {
                      const avgDepth =
                        v.depthUp2PctUsd !== null && v.depthDown2PctUsd !== null
                          ? Math.round((v.depthUp2PctUsd + v.depthDown2PctUsd) / 2)
                          : (v.depthUp2PctUsd ?? v.depthDown2PctUsd);
                      return (
                        <tr
                          key={`${v.marketId}-${v.pair}-${v.tokenSymbol}-${v.marketType}`}
                          className="border-b last:border-b-0"
                          style={{ borderColor: 'var(--rule)' }}
                        >
                          <td className="px-2.5 py-2 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span
                                className="border px-1 text-[9px] font-semibold uppercase"
                                style={{
                                  borderColor:
                                    v.marketType === 'cex' ? 'var(--backpack)' : 'var(--xstocks)',
                                  color:
                                    v.marketType === 'cex' ? 'var(--backpack)' : 'var(--xstocks)',
                                  borderRadius: '2px',
                                }}
                              >
                                {v.marketType}
                              </span>
                              <span className="font-semibold" style={{ color: 'var(--ink)' }}>
                                {v.marketName}
                              </span>
                              <span className="text-[10px]" style={{ color: 'var(--ink-faint)' }}>
                                {v.tokenSymbol}
                              </span>
                            </div>
                          </td>
                          <td className="px-2.5 py-2 text-right whitespace-nowrap font-semibold">
                            {formatUsd(v.priceUsd)}
                          </td>
                          <td
                            className="px-2.5 py-2 text-right whitespace-nowrap"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            {v.spreadBps !== null ? `${v.spreadBps.toFixed(1)} bps` : '—'}
                          </td>
                          <td className="px-2.5 py-2 text-right whitespace-nowrap">
                            {avgDepth !== null ? formatUsd(avgDepth, true) : '—'}
                          </td>
                          <td
                            className="px-2.5 py-2 text-right whitespace-nowrap"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            {formatUsd(v.volume24hUsd, true)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </section>
            )}
          </div>
          <p className="mt-3 text-[11px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
            Powered by{' '}
            <a
              href={COINGECKO_API_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="underline"
              style={{ color: 'var(--ink)' }}
            >
              CoinGecko API
            </a>{' '}
            <code>/coins/&#123;id&#125;/tickers?depth=true</code>. Separates Solana DEX AMM
            dislocation from 24/7 CEX orderbook parity (Kraken, Bybit, BloFin).
          </p>
        </div>

        {/* Feature 5: 24/7 RWA Equity Perpetuals, Crypto Perp Stress & Live G5 Orderflow */}
        <div
          className="border p-4 sm:p-5 lg:col-span-5 flex flex-col justify-between"
          style={{
            backgroundColor: 'var(--surface)',
            borderColor: 'var(--rule)',
            borderRadius: '2px',
          }}
        >
          <div>
            <span className="micro-label">24/7 Derivatives &amp; Live WS Orderflow</span>
            <h3 className="font-serif-editorial mt-1 text-lg font-semibold">
              24/7 Perp Stress &amp; Real-Time Flow
            </h3>

            {/* Live CoinGecko OnchainPoolStats (G5) Buy vs. Sell Orderflow */}
            {livePoolStats &&
              (livePoolStats.h1.buyVolUsd > 0 || livePoolStats.h1.sellVolUsd > 0) &&
              (() => {
                const h1Tot = Math.max(1, livePoolStats.h1.buyVolUsd + livePoolStats.h1.sellVolUsd);
                const buyPct = Math.round((livePoolStats.h1.buyVolUsd / h1Tot) * 100);
                const sellPct = 100 - buyPct;
                return (
                  <div
                    className="mt-3 border p-3 font-mono-tabular text-xs"
                    style={{ borderColor: 'var(--rule)', backgroundColor: 'var(--bg)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase"
                        style={{ color: 'var(--positive)' }}
                      >
                        <span
                          className="live-dot inline-block h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: 'var(--positive)' }}
                        />
                        LIVE G5 POOL ORDERFLOW (1H)
                      </span>
                      <span className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                        5m: {livePoolStats.m5.buys}B / {livePoolStats.m5.sells}S
                      </span>
                    </div>
                    <div className="mt-2 flex justify-between text-[11px]">
                      <span style={{ color: 'var(--positive)' }}>
                        Buy {buyPct}% ({formatUsd(livePoolStats.h1.buyVolUsd, true)})
                      </span>
                      <span style={{ color: 'var(--negative)' }}>
                        Sell {sellPct}% ({formatUsd(livePoolStats.h1.sellVolUsd, true)})
                      </span>
                    </div>
                    <div
                      className="mt-1 flex h-2 w-full overflow-hidden"
                      style={{ backgroundColor: 'var(--surface-subtle)' }}
                    >
                      <div style={{ width: `${buyPct}%`, backgroundColor: 'var(--positive)' }} />
                      <div style={{ width: `${sellPct}%`, backgroundColor: 'var(--negative)' }} />
                    </div>
                  </div>
                );
              })()}

            {/* Ticker's Own 24/7 RWA Perpetual (e.g., NVDA $1.2B OI or Gold XAU $2.6B OI) */}
            {derivatives.equityPerp && (
              <div
                className="mt-3 border p-3 font-mono-tabular"
                style={{
                  borderColor: 'var(--ondo)',
                  backgroundColor: 'var(--bg)',
                  borderRadius: '2px',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="text-[10px] font-semibold uppercase tracking-wider"
                    style={{ color: 'var(--ondo)' }}
                  >
                    24/7 RWA PERPETUAL · {derivatives.equityPerp.symbol}-PERP
                  </span>
                  <span className="text-xs font-bold">
                    {formatUsd(derivatives.equityPerp.priceUsd)}
                  </span>
                </div>
                <div className="mt-2 grid grid-cols-3 gap-2 text-xs">
                  <div>
                    <div className="text-[9.5px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                      Open Interest
                    </div>
                    <strong>{formatUsd(derivatives.equityPerp.openInterestUsd, true)}</strong>
                    {derivatives.equityPerp.oiChange1hPct !== null && (
                      <div
                        className="text-[10px]"
                        style={{
                          color:
                            derivatives.equityPerp.oiChange1hPct >= 0
                              ? 'var(--positive)'
                              : 'var(--negative)',
                        }}
                      >
                        1h {derivatives.equityPerp.oiChange1hPct >= 0 ? '+' : ''}
                        {derivatives.equityPerp.oiChange1hPct.toFixed(1)}%
                      </div>
                    )}
                  </div>
                  <div>
                    <div className="text-[9.5px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                      Funding
                    </div>
                    <strong
                      style={{
                        color:
                          (derivatives.equityPerp.fundingRatePct ?? 0) < 0
                            ? 'var(--negative)'
                            : 'var(--positive)',
                      }}
                    >
                      {derivatives.equityPerp.fundingRatePct !== null
                        ? `${derivatives.equityPerp.fundingRatePct >= 0 ? '+' : ''}${derivatives.equityPerp.fundingRatePct.toFixed(4)}%`
                        : '—'}
                    </strong>
                    <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                      perp rate
                    </div>
                  </div>
                  <div>
                    <div className="text-[9.5px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                      24h Volume
                    </div>
                    <strong>{formatUsd(derivatives.equityPerp.volume24hUsd, true)}</strong>
                    <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                      global CEX
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Crypto Perpetuals Macro Stress Bar (BTC / ETH / SOL) */}
            <div className="mt-3">
              <div className="micro-label mb-2">
                {category === 'Crypto-Proxy'
                  ? 'Crypto-Proxy Perp Risk Drivers (BTC / ETH / SOL)'
                  : '24/7 Crypto Risk Sentiment (CoinGecko Derivatives)'}
              </div>
              <div className="space-y-2">
                {derivatives.cryptoStress.map((u) => (
                  <div
                    key={u.id}
                    className="flex flex-wrap items-center justify-between gap-2 border px-3 py-2 font-mono-tabular text-xs"
                    style={{ borderColor: 'var(--rule)', backgroundColor: 'var(--bg)' }}
                  >
                    <div className="flex items-baseline gap-2">
                      <strong>{u.symbol}</strong>
                      <span>{formatUsd(u.priceUsd)}</span>
                      {u.priceChange24hPct !== null && (
                        <span
                          className="text-[10.5px]"
                          style={{
                            color: u.priceChange24hPct >= 0 ? 'var(--positive)' : 'var(--negative)',
                          }}
                        >
                          {u.priceChange24hPct >= 0 ? '+' : ''}
                          {u.priceChange24hPct.toFixed(1)}%
                        </span>
                      )}
                    </div>
                    <div
                      className="flex items-center gap-3 text-[11px]"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      <span>
                        OI{' '}
                        <strong style={{ color: 'var(--ink)' }}>
                          {formatUsd(u.openInterestUsd, true)}
                        </strong>
                      </span>
                      <span>
                        Fund{' '}
                        <strong
                          style={{
                            color:
                              (u.fundingRatePct ?? 0) < 0 ? 'var(--negative)' : 'var(--positive)',
                          }}
                        >
                          {u.fundingRatePct !== null
                            ? `${u.fundingRatePct >= 0 ? '+' : ''}${u.fundingRatePct.toFixed(4)}%`
                            : '—'}
                        </strong>
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <p className="mt-3 text-[11px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
            Powered by{' '}
            <a
              href={COINGECKO_API_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="underline"
              style={{ color: 'var(--ink)' }}
            >
              CoinGecko API
            </a>{' '}
            <code>/derivatives/underlyings</code> + 4-channel WS (<code>G1</code>, <code>G2</code>,{' '}
            <code>G3</code> OHLCV, <code>G5</code> PoolStats).
          </p>
        </div>
      </div>

      {/* Row 2: Top Traders & Arb PnL Attribution + Live 30d Holder Adoption & All Solana Pools */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Feature 2a: Who Harvests the Weekend Premium? (Top Traders) */}
        <div
          className="border p-4 sm:p-5 lg:col-span-6 flex flex-col justify-between"
          style={{
            backgroundColor: 'var(--surface)',
            borderColor: 'var(--rule)',
            borderRadius: '2px',
          }}
        >
          <div>
            <span className="micro-label">Smart-Money &amp; Arbitrageur Attribution</span>
            <h3 className="font-serif-editorial mt-1 text-lg font-semibold">
              Who Harvests the {ticker} Tape? (Top Realized PnL Wallets)
            </h3>
            <p className="mt-1 text-xs" style={{ color: 'var(--ink-muted)' }}>
              Top on-chain wallets by realized PnL via CoinGecko <code>/top_traders</code>. Matching
              makers are automatically tagged in the Print Tape below.
            </p>

            {topTraders.length === 0 ? (
              <div
                className="mt-4 border py-6 text-center font-mono-tabular text-xs"
                style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}
              >
                No top trader attribution data returned yet for this token.
              </div>
            ) : (
              <section
                tabIndex={0}
                aria-label={`${ticker} top realized PnL traders`}
                className="mt-3 overflow-x-auto border"
                style={{ borderColor: 'var(--rule)' }}
              >
                <table className="w-full border-collapse font-mono-tabular text-xs">
                  <thead>
                    <tr
                      className="border-b text-left"
                      style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--rule-strong)' }}
                    >
                      <th scope="col" className="micro-label px-2.5 py-2">
                        Wallet
                      </th>
                      <th scope="col" className="micro-label px-2.5 py-2 text-right">
                        Realized PnL
                      </th>
                      <th scope="col" className="micro-label px-2.5 py-2 text-right">
                        Avg Buy / Sell
                      </th>
                      <th scope="col" className="micro-label px-2.5 py-2 text-right">
                        Trades (B/S)
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {topTraders.slice(0, 6).map((t, i) => (
                      <tr
                        key={t.address}
                        className="border-b last:border-b-0"
                        style={{ borderColor: 'var(--rule)' }}
                      >
                        <td className="px-2.5 py-2 whitespace-nowrap">
                          <span
                            className="mr-1.5 text-[10px]"
                            style={{ color: 'var(--ink-faint)' }}
                          >
                            #{i + 1}
                          </span>
                          <a
                            href={t.explorerUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="underline font-semibold"
                            style={{ color: 'var(--ink)' }}
                          >
                            {shortAddr(t.address)}
                          </a>
                        </td>
                        <td
                          className="px-2.5 py-2 text-right whitespace-nowrap font-semibold"
                          style={{
                            color: t.realizedPnlUsd >= 0 ? 'var(--positive)' : 'var(--negative)',
                          }}
                        >
                          {t.realizedPnlUsd >= 0 ? '+' : ''}
                          {formatUsd(t.realizedPnlUsd, true)}
                        </td>
                        <td
                          className="px-2.5 py-2 text-right whitespace-nowrap text-[11px]"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {t.avgBuyPriceUsd !== null ? `$${t.avgBuyPriceUsd.toFixed(2)}` : '—'} /{' '}
                          {t.avgSellPriceUsd !== null ? `$${t.avgSellPriceUsd.toFixed(2)}` : '—'}
                        </td>
                        <td
                          className="px-2.5 py-2 text-right whitespace-nowrap text-[11px]"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {t.buyCount.toLocaleString()} / {t.sellCount.toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            )}
          </div>
        </div>

        {/* Features 2b & 4: Live 30d Holder Adoption + Full Solana Multi-Pool Ecosystem */}
        <div
          className="border p-4 sm:p-5 lg:col-span-6 flex flex-col justify-between"
          style={{
            backgroundColor: 'var(--surface)',
            borderColor: 'var(--rule)',
            borderRadius: '2px',
          }}
        >
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="micro-label">Onchain Holder Growth &amp; Ecosystem Depth</span>
                <h3 className="font-serif-editorial mt-1 text-lg font-semibold">
                  {liquidityTab === 'holders'
                    ? '30d Holder Adoption & Supply Concentration'
                    : `All Solana DEX Pools (${solanaPools.poolCount} pools · ${formatUsd(solanaPools.totalTvlUsd, true)} TVL)`}
                </h3>
              </div>

              <div
                className="inline-flex border"
                style={{ borderColor: 'var(--rule)', borderRadius: '2px' }}
              >
                <button
                  type="button"
                  onClick={() => setLiquidityTab('holders')}
                  aria-pressed={liquidityTab === 'holders'}
                  className="font-mono-tabular cursor-pointer px-2.5 py-1 text-[10.5px] font-medium border-0"
                  style={{
                    backgroundColor: liquidityTab === 'holders' ? 'var(--ink)' : 'transparent',
                    color: liquidityTab === 'holders' ? 'var(--bg)' : 'var(--ink-muted)',
                  }}
                >
                  30d Holders
                </button>
                <button
                  type="button"
                  onClick={() => setLiquidityTab('pools')}
                  aria-pressed={liquidityTab === 'pools'}
                  className="font-mono-tabular cursor-pointer px-2.5 py-1 text-[10.5px] font-medium border-0"
                  style={{
                    backgroundColor: liquidityTab === 'pools' ? 'var(--ink)' : 'transparent',
                    color: liquidityTab === 'pools' ? 'var(--bg)' : 'var(--ink-muted)',
                  }}
                >
                  All Pools ({solanaPools.poolCount})
                </button>
              </div>
            </div>

            {liquidityTab === 'holders' ? (
              <div className="mt-3 space-y-3">
                {holderAnalytics.map((ha) => {
                  const meta = getIssuerMeta(ha.issuer);
                  const color = theme === 'dark' ? meta.colorInk : meta.colorPaper;
                  return (
                    <div
                      key={ha.issuer}
                      className="border p-3 font-mono-tabular"
                      style={{ borderColor: 'var(--rule)', backgroundColor: 'var(--bg)' }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <div className="flex items-baseline gap-2 text-xs">
                            <strong style={{ color }}>{ha.tokenSymbol}</strong>
                            <span style={{ color: 'var(--ink-muted)' }}>({meta.shortLabel})</span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-baseline gap-2.5">
                            <span className="text-base font-bold">
                              {ha.holderCount !== null ? ha.holderCount.toLocaleString() : '—'}{' '}
                              holders
                            </span>
                            {ha.holderChange30dPct !== null && (
                              <span
                                className="text-[11px] font-semibold"
                                style={{
                                  color:
                                    ha.holderChange30dPct >= 0
                                      ? 'var(--positive)'
                                      : 'var(--negative)',
                                }}
                              >
                                {ha.holderChange30dPct >= 0 ? '+' : ''}
                                {ha.holderChange30dPct}% (30d)
                              </span>
                            )}
                            {ha.top10Pct !== null && (
                              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                                Top-10:{' '}
                                <strong style={{ color: 'var(--ink)' }}>{ha.top10Pct}%</strong>
                              </span>
                            )}
                          </div>
                        </div>
                        <HolderSparkline points={ha.history} color={color} />
                      </div>

                      {ha.topHolders.length > 0 && (
                        <div
                          className="mt-2.5 flex flex-wrap gap-1.5 pt-2 border-t text-[10px]"
                          style={{ borderColor: 'var(--rule)' }}
                        >
                          {ha.topHolders.slice(0, 4).map((h) => (
                            <a
                              key={h.address}
                              href={`https://solscan.io/account/${h.address}`}
                              target="_blank"
                              rel="noreferrer"
                              className="border px-1.5 py-0.5 no-underline"
                              style={{
                                borderColor: 'var(--rule)',
                                color: 'var(--ink-muted)',
                                borderRadius: '2px',
                              }}
                            >
                              #{h.rank} {shortAddr(h.address)} ·{' '}
                              <strong style={{ color: 'var(--ink)' }}>{h.percentage}%</strong>
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <section
                tabIndex={0}
                aria-label={`All Solana DEX pools for ${ticker}`}
                className="mt-3 overflow-x-auto border"
                style={{ borderColor: 'var(--rule)' }}
              >
                <table className="w-full border-collapse font-mono-tabular text-xs">
                  <thead>
                    <tr
                      className="border-b text-left"
                      style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--rule-strong)' }}
                    >
                      <th scope="col" className="micro-label px-2.5 py-2">
                        Pool / DEX
                      </th>
                      <th scope="col" className="micro-label px-2.5 py-2 text-right">
                        TVL
                      </th>
                      <th scope="col" className="micro-label px-2.5 py-2 text-right">
                        24h Vol
                      </th>
                      <th scope="col" className="micro-label px-2.5 py-2 text-right">
                        24h Tx
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {solanaPools.pools.slice(0, 8).map((p) => (
                      <tr
                        key={p.poolAddress}
                        className="border-b last:border-b-0"
                        style={{ borderColor: 'var(--rule)' }}
                      >
                        <td className="px-2.5 py-2 whitespace-nowrap">
                          <a
                            href={`https://solscan.io/account/${p.poolAddress}`}
                            target="_blank"
                            rel="noreferrer"
                            className="font-semibold underline"
                            style={{ color: 'var(--ink)' }}
                          >
                            {p.poolName}
                          </a>{' '}
                          <span className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                            {p.dexId}
                          </span>
                          {p.isTrackedPrimary && (
                            <span
                              className="ml-1.5 border px-1 text-[9px] uppercase"
                              style={{ borderColor: 'var(--positive)', color: 'var(--positive)' }}
                            >
                              PRIMARY
                            </span>
                          )}
                        </td>
                        <td className="px-2.5 py-2 text-right whitespace-nowrap font-semibold">
                          {formatUsd(p.reserveUsd, true)}
                        </td>
                        <td
                          className="px-2.5 py-2 text-right whitespace-nowrap"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {formatUsd(p.volume24hUsd, true)}
                        </td>
                        <td
                          className="px-2.5 py-2 text-right whitespace-nowrap"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {p.txCount24h.toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            )}
          </div>
        </div>
      </div>
      <DataCredit />
    </section>
  );
}
