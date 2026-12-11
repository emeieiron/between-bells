import type { SwapPrint } from '@between-bells/shared';
import { getIssuerMeta } from '@between-bells/shared';
import { useMemo, useState } from 'react';
import { isSampleTxHash } from '../lib/data-mode';
import { formatBps, formatEtTime, formatUsd } from '../lib/format';
import { DataCredit } from './DataCredit';

interface PrintTapeProps {
  prints: SwapPrint[];
  issuers: string[];
  isLive: boolean;
  freshTxHashes: Set<string>;
  topTraderAddresses?: Set<string>;
  theme: 'light' | 'dark';
}

export function PrintTape({
  prints,
  issuers,
  isLive,
  freshTxHashes,
  topTraderAddresses,
  theme,
}: PrintTapeProps) {
  const [issuerFilter, setIssuerFilter] = useState<string>('ALL');
  const [whalesOnly, setWhalesOnly] = useState(false);

  const visiblePrints = useMemo(() => {
    return prints.filter((p) => {
      if (issuerFilter !== 'ALL' && p.issuer !== issuerFilter) return false;
      if (whalesOnly && p.volumeUsd < 2500) return false;
      return true;
    });
  }, [prints, issuerFilter, whalesOnly]);

  return (
    <section
      aria-labelledby="print-tape-heading"
      className="mt-6 border p-5"
      style={{
        backgroundColor: 'var(--surface)',
        borderColor: 'var(--rule)',
        borderRadius: '2px',
      }}
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="micro-label">
              {isLive ? 'Live On-Chain Swap Stream' : 'Archived Session Print Tape'}
            </span>
            {isLive && (
              <span
                className="inline-flex items-center gap-1 font-mono-tabular text-[10px]"
                style={{ color: 'var(--positive)' }}
              >
                <span
                  className="live-dot inline-block h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: 'var(--positive)' }}
                />
                SSE STREAMING
              </span>
            )}
          </div>
          <h3 id="print-tape-heading" className="font-serif-editorial mt-0.5 text-lg font-semibold">
            Solana DEX Print Tape (
            {visiblePrints.length > 100
              ? `latest 100 of ${visiblePrints.length}`
              : visiblePrints.length}
            )
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {issuers.length > 1 && (
            <div
              className="inline-flex border"
              style={{ borderColor: 'var(--rule)', borderRadius: '2px' }}
            >
              <button
                type="button"
                onClick={() => setIssuerFilter('ALL')}
                aria-pressed={issuerFilter === 'ALL'}
                className="font-mono-tabular cursor-pointer px-2.5 py-1 text-[11px] border-0"
                style={{
                  backgroundColor: issuerFilter === 'ALL' ? 'var(--ink)' : 'transparent',
                  color: issuerFilter === 'ALL' ? 'var(--bg)' : 'var(--ink-muted)',
                }}
              >
                All Issuers
              </button>
              {issuers.map((iss) => {
                const meta = getIssuerMeta(iss);
                const active = issuerFilter === iss;
                return (
                  <button
                    key={iss}
                    type="button"
                    onClick={() => setIssuerFilter(iss)}
                    aria-pressed={active}
                    className="font-mono-tabular cursor-pointer px-2.5 py-1 text-[11px] border-0"
                    style={{
                      backgroundColor: active ? 'var(--ink)' : 'transparent',
                      color: active ? 'var(--bg)' : 'var(--ink-muted)',
                    }}
                  >
                    {meta.shortLabel}
                  </button>
                );
              })}
            </div>
          )}

          <button
            type="button"
            onClick={() => setWhalesOnly((v) => !v)}
            aria-pressed={whalesOnly}
            className="font-mono-tabular cursor-pointer border px-2.5 py-1 text-[11px]"
            style={{
              borderRadius: '2px',
              borderColor: whalesOnly ? 'var(--amber)' : 'var(--rule)',
              backgroundColor: whalesOnly ? 'rgba(183,121,31,0.12)' : 'transparent',
              color: whalesOnly ? 'var(--amber)' : 'var(--ink-muted)',
            }}
          >
            Whales Only (≥ $2,500)
          </button>
        </div>
      </div>

      {visiblePrints.length === 0 ? (
        <div
          className="border py-8 text-center font-mono-tabular text-xs"
          style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}
        >
          No swap prints match the active filter for this window.
        </div>
      ) : (
        <section
          tabIndex={0}
          aria-labelledby="print-tape-heading"
          className="overflow-x-auto max-h-[380px] overflow-y-auto border"
          style={{ borderColor: 'var(--rule)' }}
        >
          <table className="w-full border-collapse font-mono-tabular text-xs">
            <thead>
              <tr
                className="sticky top-0 z-10 border-b text-left"
                style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--rule-strong)' }}
              >
                <th scope="col" className="micro-label px-3 py-2">
                  Time (ET)
                </th>
                <th scope="col" className="micro-label px-3 py-2">
                  Issuer
                </th>
                <th scope="col" className="micro-label px-3 py-2">
                  Side
                </th>
                <th scope="col" className="micro-label px-3 py-2 text-right">
                  Price
                </th>
                <th scope="col" className="micro-label px-3 py-2 text-right">
                  Drift vs Close
                </th>
                <th scope="col" className="micro-label px-3 py-2 text-right">
                  Size (USD)
                </th>
                <th scope="col" className="micro-label px-3 py-2 text-right">
                  Tx
                </th>
              </tr>
            </thead>
            <tbody>
              {visiblePrints.slice(0, 100).map((p) => {
                const meta = getIssuerMeta(p.issuer ?? 'xstocks');
                const issuerColor = theme === 'dark' ? meta.colorInk : meta.colorPaper;
                const isWhale = p.volumeUsd >= 2500;
                const isTopTrader = Boolean(
                  p.makerAddress && topTraderAddresses?.has(p.makerAddress)
                );
                const isFresh = freshTxHashes.has(`${p.txHash}-${p.poolAddress}`);

                return (
                  <tr
                    key={`${p.txHash}-${p.poolAddress}-${p.ts}`}
                    className={`border-b last:border-b-0 ${isFresh ? 'print-flash' : ''}`}
                    style={{
                      borderColor: 'var(--rule)',
                      backgroundColor: isWhale ? 'var(--surface-subtle)' : undefined,
                    }}
                  >
                    <td
                      className="px-3 py-2 whitespace-nowrap"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {formatEtTime(p.ts, true)}
                    </td>
                    <td
                      className="px-3 py-2 whitespace-nowrap font-semibold"
                      style={{ color: issuerColor }}
                    >
                      {p.tokenSymbol ?? meta.shortLabel}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <span
                        className="font-semibold uppercase"
                        style={{ color: p.side === 'buy' ? 'var(--positive)' : 'var(--negative)' }}
                      >
                        {p.side}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      {formatUsd(p.priceUsd)}
                    </td>
                    <td
                      className="px-3 py-2 text-right whitespace-nowrap"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {formatBps(p.driftBps)}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap font-semibold">
                      {formatUsd(p.volumeUsd, false)}
                      {isTopTrader && (
                        <span
                          className="ml-1.5 border px-1 py-0.2 text-[9px] uppercase"
                          style={{ borderColor: 'var(--positive)', color: 'var(--positive)' }}
                          title="Matched CoinGecko Top Realized PnL Trader wallet"
                        >
                          TOP TRADER
                        </span>
                      )}
                      {isWhale && (
                        <span
                          className="ml-1.5 border px-1 py-0.2 text-[9px] uppercase"
                          style={{ borderColor: 'var(--amber)', color: 'var(--amber)' }}
                        >
                          BIG
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      {isSampleTxHash(p.txHash) ? (
                        <span style={{ color: 'var(--ink-faint)' }}>sample</span>
                      ) : (
                        <a
                          href={`https://solscan.io/tx/${p.txHash}`}
                          target="_blank"
                          rel="noreferrer"
                          className="underline"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {p.txHash.slice(0, 6)}…
                        </a>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}
      <DataCredit />
    </section>
  );
}
