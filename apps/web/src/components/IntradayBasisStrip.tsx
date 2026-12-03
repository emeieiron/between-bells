import type { IntradayBasisResponse } from '@between-bells/shared';
import { getIssuerMeta } from '@between-bells/shared';
import { formatBps, formatUsd } from '../lib/format';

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
          <h2 id="intraday-heading" className="font-serif-editorial mt-0.5 text-2xl font-semibold tracking-tight">
            Wall Street Spot vs. Solana Tokenized Equities
          </h2>
          <p className="mt-0.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
            Real-time Solana DEX execution marks vs. live 5m NYSE/Nasdaq spot and Jupiter $10K executable round-trip costs.
          </p>
        </div>
        <span className="font-mono-tabular text-[11px]" style={{ color: 'var(--ink-muted)' }}>
          {data.rows.length} tracked tickers · updated {new Date(data.asOfTs * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
        </span>
      </div>

      <div
        tabIndex={0}
        role="region"
        aria-labelledby="intraday-heading"
        className="strip-table-region border"
        style={{
          borderColor: 'var(--rule)',
          backgroundColor: 'var(--surface)',
          borderRadius: '2px',
        }}
      >
        <table className="strip-table">
          <thead>
            <tr>
              <th scope="col" className="micro-label">Ticker</th>
              <th scope="col" className="micro-label text-right">Wall St Spot</th>
              <th scope="col" className="micro-label text-right">Solana Marks</th>
              <th scope="col" className="micro-label text-right">Primary Basis</th>
              <th scope="col" className="micro-label text-right">Issuer Split</th>
              <th scope="col" className="micro-label text-right">Jupiter $10K RT</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((row) => {
              const basis = row.primaryBasisBps ?? 0;
              const basisColor =
                Math.abs(basis) < 15
                  ? 'var(--ink-muted)'
                  : Math.abs(basis) >= 75
                    ? 'var(--negative)'
                    : 'var(--amber)';
              const primaryRt = row.issuers[0]?.roundTrip10kBps ?? null;
              return (
                <tr key={row.ticker}>
                  <th scope="row" className="text-left font-normal">
                    <button
                      type="button"
                      onClick={() => onSelectTicker(row.ticker)}
                      className="text-left bg-transparent border-0 p-0 cursor-pointer"
                    >
                      <div className="flex items-baseline gap-2">
                        <span className="font-mono-tabular text-sm font-bold" style={{ color: 'var(--ink)' }}>
                          {row.ticker}
                        </span>
                        <span className="text-[10px] uppercase" style={{ color: 'var(--ink-faint)' }}>
                          {row.category}
                        </span>
                      </div>
                      <div className="text-[11px] truncate max-w-[165px]" style={{ color: 'var(--ink-muted)' }}>
                        {row.name}
                      </div>
                    </button>
                  </th>
                  <td data-label="Wall St Spot" className="font-mono-tabular text-right text-xs font-semibold">
                    {formatUsd(row.wallStPriceUsd)}
                  </td>
                  <td data-label="Solana Marks" className="font-mono-tabular text-right text-xs">
                    <div className="flex flex-col items-end gap-0.5">
                      {row.issuers.map((iss) => {
                        const meta = getIssuerMeta(iss.issuer);
                        const color = theme === 'dark' ? meta.colorInk : meta.colorPaper;
                        return (
                          <span key={iss.poolAddress}>
                            <span style={{ color, fontWeight: 600 }}>{iss.tokenSymbol}</span>{' '}
                            {formatUsd(iss.priceUsd)}
                          </span>
                        );
                      })}
                    </div>
                  </td>
                  <td data-label="Primary Basis" className="font-mono-tabular text-right text-xs font-semibold" style={{ color: basisColor }}>
                    {formatBps(row.primaryBasisBps)}
                  </td>
                  <td data-label="Issuer Split" className="font-mono-tabular text-right text-xs">
                    {row.isDualIssuer ? formatBps(row.liveDispersionBps, false) : <span style={{ color: 'var(--ink-faint)' }}>Single</span>}
                  </td>
                  <td data-label="Jupiter $10K RT" className="font-mono-tabular text-right text-xs">
                    {primaryRt !== null ? `${primaryRt.toFixed(1)} bps` : formatUsd(row.issuers[0]?.reserveUsd, true)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
