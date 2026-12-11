import type { IntradayBasisResponse } from '@between-bells/shared';
import { getIssuerMeta } from '@between-bells/shared';
import { formatBps, formatUsd } from '../lib/format';
import { DataCredit } from './DataCredit';

interface IntradayBasisStripProps {
  data: IntradayBasisResponse;
  theme: 'light' | 'dark';
  onSelectTicker: (ticker: string) => void;
}

export function IntradayBasisStrip({ data, theme, onSelectTicker }: IntradayBasisStripProps) {
  const sorted = [...data.rows].sort(
    (a, b) => Math.abs(b.primaryBasisBps ?? 0) - Math.abs(a.primaryBasisBps ?? 0)
  );

  return (
    <section aria-labelledby="intraday-heading" className="mt-8">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <span className="micro-label" style={{ color: 'var(--positive)' }}>
            LIVE REGULAR HOURS · INTRADAY RWA BASIS MONITOR
          </span>
          <h2
            id="intraday-heading"
            className="font-serif-editorial mt-0.5 text-2xl font-semibold tracking-tight"
          >
            Wall Street Spot vs. Solana Tokenized Equities
          </h2>
          <p className="mt-0.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
            Real-time Solana DEX execution marks vs. live 5m NYSE/Nasdaq spot and Jupiter $10K
            executable round-trip costs.
          </p>
        </div>
        <span className="font-mono-tabular text-[11px]" style={{ color: 'var(--ink-muted)' }}>
          {data.rows.length} tracked tickers · updated{' '}
          {new Date(data.asOfTs * 1000).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          })}
        </span>
      </div>

      <section
        tabIndex={0}
        aria-labelledby="intraday-heading"
        className="strip-table-region border"
        style={{
          borderColor: 'var(--rule)',
          backgroundColor: 'var(--surface)',
          borderRadius: '2px',
        }}
      >
        <table className="strip-table">
          <caption className="sr-only">
            Live Wall Street spot prices versus Solana tokenized equity DEX marks, primary basis,
            cross-issuer split, Jupiter $10K executable round-trip costs, and pool liquidity
          </caption>
          <colgroup>
            <col style={{ width: '24%' }} />
            <col style={{ width: '13%' }} />
            <col style={{ width: '19%' }} />
            <col style={{ width: '12%' }} />
            <col style={{ width: '10%' }} />
            <col style={{ width: '12%' }} />
            <col style={{ width: '10%' }} />
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className="micro-label text-left">
                Ticker
              </th>
              <th scope="col" className="micro-label text-right">
                Wall St Spot
              </th>
              <th scope="col" className="micro-label text-right">
                Solana Marks
              </th>
              <th scope="col" className="micro-label text-right">
                Primary Basis
              </th>
              <th scope="col" className="micro-label text-right">
                Issuer Split
              </th>
              <th scope="col" className="micro-label text-right">
                Jupiter $10K RT
              </th>
              <th scope="col" className="micro-label text-right">
                Pool TVL
              </th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((row) => {
              const basis = row.primaryBasisBps;
              const basisColor =
                basis === null
                  ? 'var(--ink-faint)'
                  : Math.abs(basis) < 15
                    ? 'var(--ink-muted)'
                    : Math.abs(basis) >= 75
                      ? 'var(--negative)'
                      : 'var(--amber)';
              const primaryRt = row.issuers[0]?.roundTrip10kBps ?? null;
              const primaryTvl = row.issuers[0]?.reserveUsd ?? null;
              return (
                <tr
                  key={row.ticker}
                  onClick={(e) => {
                    if ((e.target as HTMLElement).closest('button')) return;
                    onSelectTicker(row.ticker);
                  }}
                >
                  <th scope="row" className="text-left font-normal">
                    <button
                      type="button"
                      onClick={() => onSelectTicker(row.ticker)}
                      className="row-trigger block w-full text-left bg-transparent border-0 p-0 cursor-pointer"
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
                      </div>
                      <div
                        className="text-[11px] truncate max-w-[260px] md:max-w-[190px]"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {row.name}
                      </div>
                    </button>
                  </th>
                  <td
                    data-label="Wall St Spot"
                    className="font-mono-tabular text-right text-xs font-semibold whitespace-nowrap"
                  >
                    {row.wallStPriceUsd !== null ? (
                      formatUsd(row.wallStPriceUsd)
                    ) : (
                      <span style={{ color: 'var(--ink-faint)' }}>—</span>
                    )}
                  </td>
                  <td
                    data-label="Solana Marks"
                    className="font-mono-tabular text-right text-xs whitespace-nowrap"
                  >
                    <div className="flex flex-col items-end gap-0.5">
                      {row.issuers.map((iss) => {
                        const meta = getIssuerMeta(iss.issuer);
                        const color = theme === 'dark' ? meta.colorInk : meta.colorPaper;
                        return (
                          <div
                            key={iss.poolAddress}
                            className="inline-flex items-baseline justify-end gap-2"
                          >
                            <span style={{ color, fontWeight: 600 }}>{iss.tokenSymbol}</span>
                            <span>{formatUsd(iss.priceUsd)}</span>
                          </div>
                        );
                      })}
                    </div>
                  </td>
                  <td
                    data-label="Primary Basis"
                    className="font-mono-tabular text-right text-xs font-semibold whitespace-nowrap"
                    style={{ color: basisColor }}
                  >
                    {basis !== null ? formatBps(basis) : '—'}
                  </td>
                  <td
                    data-label="Issuer Split"
                    className="font-mono-tabular text-right text-xs whitespace-nowrap"
                  >
                    {row.isDualIssuer ? (
                      formatBps(row.liveDispersionBps, false)
                    ) : (
                      <span style={{ color: 'var(--ink-faint)' }}>Single</span>
                    )}
                  </td>
                  <td
                    data-label="Jupiter $10K RT"
                    className="font-mono-tabular text-right text-xs whitespace-nowrap"
                  >
                    {primaryRt !== null ? (
                      <span className="font-semibold" style={{ color: 'var(--ink)' }}>
                        {primaryRt.toFixed(1)} bps
                      </span>
                    ) : (
                      <span style={{ color: 'var(--ink-faint)' }}>—</span>
                    )}
                  </td>
                  <td
                    data-label="Pool TVL"
                    className="font-mono-tabular text-right text-xs whitespace-nowrap"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    {formatUsd(primaryTvl, true)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
      <DataCredit others="NYSE/Nasdaq spot: Yahoo Finance · Round trips: Jupiter quotes" />
    </section>
  );
}
