import type { RwaEcosystemResponse } from '@between-bells/shared';
import { formatUsd } from '../lib/format';
import { DataCredit } from './DataCredit';

interface RwaEcosystemBarProps {
  data: RwaEcosystemResponse;
  onSelectTicker: (ticker: string) => void;
}

export function RwaEcosystemBar({ data, onSelectTicker }: RwaEcosystemBarProps) {
  return (
    <section aria-labelledby="rwa-macro-heading" className="mt-12">
      <div className="border-t-2 pt-5" style={{ borderColor: 'var(--rule-strong)' }}>
        <div className="mb-5 flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <span className="micro-label">
              CoinGecko RWA API · Global Tokenized Equities Context
            </span>
            <h2
              id="rwa-macro-heading"
              className="font-serif-editorial mt-1 text-2xl font-semibold tracking-tight"
            >
              Tokenized Stocks Ecosystem &amp; 24/7 RWA Perpetuals
            </h2>
          </div>
          <span className="font-mono-tabular text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {data.totalRwaAssetsTracked.toLocaleString()} RWAs · {data.totalRwaIssuersCount} issuers
            indexed on CoinGecko
          </span>
        </div>

        {/* Macro Summary Ribbon */}
        <div
          className="grid grid-cols-2 border lg:grid-cols-4 font-mono-tabular"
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
            <div className="micro-label">Tokenized Stocks Mcap</div>
            <div className="mt-1 text-lg sm:text-xl font-semibold">
              {formatUsd(data.totalTokenizedStocksMcapUsd, true)}
            </div>
            {data.totalTokenizedStocksChange24hPct !== null && (
              <div
                className="mt-0.5 text-[10.5px]"
                style={{
                  color:
                    data.totalTokenizedStocksChange24hPct >= 0
                      ? 'var(--positive)'
                      : 'var(--negative)',
                }}
              >
                {data.totalTokenizedStocksChange24hPct >= 0 ? '+' : ''}
                {data.totalTokenizedStocksChange24hPct.toFixed(2)}% (24h)
              </div>
            )}
          </div>

          <div
            className="border-b p-3 sm:p-4 lg:border-b-0 lg:border-r min-w-0"
            style={{ borderColor: 'var(--rule)' }}
          >
            <div className="micro-label">Global 24h Volume</div>
            <div className="mt-1 text-lg sm:text-xl font-semibold">
              {formatUsd(data.totalTokenizedStocksVol24hUsd, true)}
            </div>
            <div className="mt-0.5 text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
              CEX + DEX tokenized equities
            </div>
          </div>

          <div className="border-r p-3 sm:p-4 min-w-0" style={{ borderColor: 'var(--rule)' }}>
            <div className="micro-label">Indexed RWA Universe</div>
            <div className="mt-1 text-lg sm:text-xl font-semibold">
              {data.totalRwaAssetsTracked.toLocaleString()}
            </div>
            <div className="mt-0.5 text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
              across {data.totalRwaIssuersCount} RWA issuers
            </div>
          </div>

          <div className="p-3 sm:p-4 min-w-0">
            <div className="micro-label">Top 24/7 RWA Perp OI</div>
            <div className="mt-1 text-lg sm:text-xl font-semibold" style={{ color: 'var(--ondo)' }}>
              {data.rwaPerpLeaders[0]
                ? `${data.rwaPerpLeaders[0].symbol} ${formatUsd(data.rwaPerpLeaders[0].openInterestUsd, true)}`
                : '—'}
            </div>
            <div className="mt-0.5 text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
              {data.rwaPerpLeaders.length} active RWA perp markets
            </div>
          </div>
        </div>

        {/* Two-Column Breakdown: Issuer Market Share + 24/7 RWA Equity Perpetuals */}
        <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Issuer Share */}
          <div
            className="border p-4 sm:p-5 lg:col-span-6"
            style={{
              backgroundColor: 'var(--surface)',
              borderColor: 'var(--rule)',
              borderRadius: '2px',
            }}
          >
            <span className="micro-label">
              Issuer Landscape (/rwas/issuers &amp; /coins/categories)
            </span>
            <h3 className="font-serif-editorial mt-1 text-lg font-semibold">
              Tokenized Stock Issuer Volume &amp; Market Cap
            </h3>
            <div className="mt-4 space-y-3">
              {data.issuers.map((iss) => (
                <div key={iss.id} className="font-mono-tabular">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold">{iss.name}</span>
                      {iss.trackedInBetweenBells && (
                        <span
                          className="border px-1 text-[9px] uppercase font-semibold"
                          style={{
                            borderColor: 'var(--positive)',
                            color: 'var(--positive)',
                            borderRadius: '2px',
                          }}
                        >
                          TRACKED LIVE
                        </span>
                      )}
                    </div>
                    <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      Mcap{' '}
                      <strong style={{ color: 'var(--ink)' }}>
                        {formatUsd(iss.marketCapUsd, true)}
                      </strong>{' '}
                      · 24h{' '}
                      <strong style={{ color: 'var(--ink)' }}>
                        {formatUsd(iss.volume24hUsd, true)}
                      </strong>{' '}
                      ({iss.volumeSharePct}%)
                    </span>
                  </div>
                  <div
                    className="mt-1.5 h-1.5 w-full"
                    style={{ backgroundColor: 'var(--surface-subtle)' }}
                  >
                    <div
                      className="h-full"
                      style={{
                        width: `${Math.max(2, Math.min(100, iss.volumeSharePct))}%`,
                        backgroundColor: iss.trackedInBetweenBells
                          ? 'var(--xstocks)'
                          : 'var(--ink-faint)',
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* 24/7 RWA Perpetuals + Top RWA Stocks */}
          <div
            className="border p-4 sm:p-5 lg:col-span-6 flex flex-col justify-between"
            style={{
              backgroundColor: 'var(--surface)',
              borderColor: 'var(--rule)',
              borderRadius: '2px',
            }}
          >
            <div>
              <span className="micro-label">24/7 RWA Derivatives (/derivatives/underlyings)</span>
              <h3 className="font-serif-editorial mt-1 text-lg font-semibold">
                Leading 24/7 RWA Perpetual Markets
              </h3>
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 font-mono-tabular">
                {data.rwaPerpLeaders.map((p) => {
                  const tickerLink = p.symbol === 'XAU' ? 'GLD' : p.symbol;
                  const clickable =
                    data.topRwaStocks.some((s) => s.symbol === p.symbol && s.isTrackedHere) ||
                    p.symbol === 'NVDA' ||
                    p.symbol === 'XAU';
                  return (
                    <div
                      key={p.id}
                      className="border p-2.5 text-xs"
                      style={{
                        borderColor: 'var(--rule)',
                        backgroundColor: 'var(--bg)',
                        borderRadius: '2px',
                      }}
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        {clickable ? (
                          <button
                            type="button"
                            onClick={() => onSelectTicker(tickerLink)}
                            className="row-trigger bg-transparent border-0 p-0 cursor-pointer font-bold underline"
                            style={{ color: 'var(--ink)' }}
                          >
                            {p.symbol}-PERP
                          </button>
                        ) : (
                          <strong>{p.symbol}-PERP</strong>
                        )}
                        <span className="font-semibold">{formatUsd(p.priceUsd)}</span>
                      </div>
                      <div
                        className="mt-1 flex items-center justify-between text-[10.5px]"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        <span>
                          OI{' '}
                          <strong style={{ color: 'var(--ink)' }}>
                            {formatUsd(p.openInterestUsd, true)}
                          </strong>
                        </span>
                        <span
                          style={{
                            color:
                              (p.fundingRatePct ?? 0) < 0 ? 'var(--negative)' : 'var(--positive)',
                          }}
                        >
                          {p.fundingRatePct !== null
                            ? `Fund ${p.fundingRatePct >= 0 ? '+' : ''}${p.fundingRatePct.toFixed(4)}%`
                            : '—'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {data.topRwaStocks.length > 0 && (
              <div className="mt-4 pt-3 border-t" style={{ borderColor: 'var(--rule)' }}>
                <div className="micro-label mb-2">Most Active Tokenized Stocks (/rwas/markets)</div>
                <div className="flex flex-wrap gap-1.5 font-mono-tabular text-[11px]">
                  {data.topRwaStocks.map((st) =>
                    st.isTrackedHere ? (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => onSelectTicker(st.symbol)}
                        className="cursor-pointer border px-2 py-1"
                        style={{
                          borderColor: 'var(--rule-strong)',
                          backgroundColor: 'var(--bg)',
                          color: 'var(--ink)',
                          borderRadius: '2px',
                        }}
                      >
                        <strong>{st.symbol}</strong> {formatUsd(st.volume24hUsd, true)}
                      </button>
                    ) : (
                      <span
                        key={st.id}
                        className="border px-2 py-1"
                        style={{
                          borderColor: 'var(--rule)',
                          color: 'var(--ink-muted)',
                          borderRadius: '2px',
                        }}
                      >
                        {st.symbol} {formatUsd(st.volume24hUsd, true)}
                      </span>
                    )
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
        <DataCredit />
      </div>
    </section>
  );
}
