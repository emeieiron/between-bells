import type { MarketClockState, SessionSummary } from '@between-bells/shared';
import { useEffect, useRef, useState } from 'react';
import { formatCountdown, regimeLabel } from '../lib/format';

interface MarketClockProps {
  clock: MarketClockState | null;
  wsConnected: boolean;
  sessions: SessionSummary[];
  selectedSessionId: string | null;
  onSelectSession: (sessionId: string) => void;
  onGoHome: () => void;
  onBellElapsed?: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

export function MarketClock({
  clock,
  wsConnected,
  sessions,
  selectedSessionId,
  onSelectSession,
  onGoHome,
  onBellElapsed,
  theme,
  onToggleTheme,
}: MarketClockProps) {
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const firedBellRef = useRef<number | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(id);
  }, []);

  const secondsLeft = clock ? Math.max(0, clock.nextBellTs - nowSec) : 0;
  const isClosed = clock?.isClosed ?? true;

  // Trigger a clean status/sessions refresh once when the bell countdown hits 0
  useEffect(() => {
    if (!clock || !onBellElapsed) return;
    if (nowSec >= clock.nextBellTs && firedBellRef.current !== clock.nextBellTs) {
      firedBellRef.current = clock.nextBellTs;
      onBellElapsed();
    }
  }, [clock, nowSec, onBellElapsed]);

  // Show up to 4 top session pills (Live + Flagship Weekend + recent settled)
  const sortedForTabs = [...sessions].sort((a, b) => {
    if (a.status === 'live' && b.status !== 'live') return -1;
    if (b.status === 'live' && a.status !== 'live') return 1;
    const aIsWknd = a.sessionType !== 'overnight';
    const bIsWknd = b.sessionType !== 'overnight';
    if (aIsWknd !== bIsWknd) return aIsWknd ? -1 : 1;
    return b.closeTs - a.closeTs;
  });

  const primaryPills = sortedForTabs.slice(0, 3);
  const extraSessions = sortedForTabs.slice(3);

  return (
    <header
      className="sticky top-0 z-30 border-b"
      style={{
        backgroundColor: 'var(--surface)',
        borderColor: 'var(--rule-strong)',
        paddingTop: 'env(safe-area-inset-top, 0px)',
      }}
    >
      <div className="mx-auto flex max-w-[1320px] flex-wrap xl:flex-nowrap items-center justify-between gap-x-3 gap-y-2 px-3 py-2 sm:px-6">
        {/* Left: Brand + Live Market Clock Status */}
        <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onGoHome}
            className="row-trigger inline-flex items-center gap-2 font-serif-editorial text-sm sm:text-base font-bold tracking-tight whitespace-nowrap cursor-pointer bg-transparent border-0 p-0"
            style={{ color: 'var(--ink)' }}
          >
            <img
              src="/favicon.svg"
              alt=""
              width={22}
              height={22}
              className="h-[22px] w-[22px] rounded-[5px] shrink-0 border"
              style={{ borderColor: 'var(--rule)' }}
            />
            <span>BETWEEN BELLS</span>
          </button>
          <span
            className="hidden xs:inline sm:inline"
            style={{ color: 'var(--rule)' }}
            aria-hidden="true"
          >
            |
          </span>
          <div className="flex items-center gap-1.5 font-mono-tabular text-[10px] sm:text-[10.5px] tracking-wide whitespace-nowrap min-w-0">
            <span
              className="live-dot inline-block h-2 w-2 rounded-full shrink-0"
              style={{
                backgroundColor: isClosed ? 'var(--xstocks)' : 'var(--positive)',
              }}
              aria-hidden="true"
            />
            <span className="font-semibold hidden md:inline" style={{ color: 'var(--ink)' }}>
              {clock
                ? isClosed
                  ? `NYSE CLOSED · ${regimeLabel(clock.regime)}`
                  : 'NYSE OPEN · LIVE BASIS'
                : 'SYNCING'}
            </span>
            <span className="font-semibold md:hidden" style={{ color: 'var(--ink)' }}>
              {clock ? (isClosed ? 'CLOSED' : 'OPEN') : 'SYNC'}
            </span>
            {clock && (
              <span style={{ color: 'var(--ink-muted)' }}>· {formatCountdown(secondsLeft)}</span>
            )}
          </div>
        </div>

        {/* Right Controls (stays on Row 1 on mobile; moves right on xl+) */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 xl:order-3">
          <span
            className="hidden xl:inline-flex items-center gap-1.5 font-mono-tabular text-[10px] tracking-wider uppercase px-2 py-1 border whitespace-nowrap"
            style={{
              borderColor: 'var(--rule)',
              color: 'var(--ink-muted)',
              borderRadius: '2px',
            }}
            title={
              wsConnected
                ? 'CoinGecko 4-channel WebSocket streaming live (Trade, Price, OHLCV, PoolStats)'
                : 'CoinGecko Pro REST cache'
            }
          >
            <span
              className="inline-block h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: wsConnected ? 'var(--positive)' : 'var(--amber)' }}
            />
            COINGECKO
          </span>

          <a
            href="https://t.me/betweenbells"
            target="_blank"
            rel="noreferrer"
            className="font-mono-tabular inline-flex items-center justify-center whitespace-nowrap border px-2 py-1 text-[10.5px] font-medium tracking-wider uppercase no-underline"
            style={{
              borderRadius: '2px',
              borderColor: 'var(--rule)',
              color: 'var(--ink-muted)',
            }}
            title="Join @betweenbells on Telegram for Opening Settlement briefs & live split alerts"
          >
            TG
          </a>

          <a
            href="/rss.xml"
            target="_blank"
            rel="noreferrer"
            className="font-mono-tabular inline-flex items-center justify-center whitespace-nowrap border px-2 py-1 text-[10.5px] font-medium tracking-wider uppercase no-underline"
            style={{
              borderRadius: '2px',
              borderColor: 'var(--rule)',
              color: 'var(--ink-muted)',
            }}
            title="Subscribe to automated 09:35 ET Opening Settlement & Sunday 18:00 ET Pre-Futures RSS Digests"
          >
            RSS
          </a>

          <button
            type="button"
            onClick={onToggleTheme}
            className="font-mono-tabular inline-flex items-center justify-center whitespace-nowrap cursor-pointer border px-2 py-1 text-[10.5px] font-semibold tracking-wider uppercase"
            style={{
              borderRadius: '2px',
              borderColor: 'var(--rule-strong)',
              backgroundColor: 'transparent',
              color: 'var(--ink)',
            }}
            aria-label={
              theme === 'light'
                ? 'Switch to Bloomberg Ink dark theme'
                : 'Switch to Editorial Paper light theme'
            }
          >
            <span className="hidden sm:inline">
              {theme === 'light' ? 'PAPER / INK' : 'INK / PAPER'}
            </span>
            <span className="sm:hidden">{theme === 'light' ? 'INK' : 'PAPER'}</span>
          </button>
        </div>

        {/* Center / Row-2 on Mobile: Horizontally Scrollable Session Switcher */}
        <nav
          aria-label="Session editions"
          className="no-scrollbar flex w-full xl:w-auto xl:order-2 items-center gap-1.5 overflow-x-auto border-t xl:border-t-0 pt-2 pb-1 xl:py-1"
          style={{ borderColor: 'var(--rule)' }}
        >
          {primaryPills.map((s) => {
            const active = s.sessionId === selectedSessionId;
            const shortTitle =
              s.status === 'live'
                ? 'LIVE TAPE'
                : s.label
                    .replace(' · Black Friday Wknd', ' · Black Fri')
                    .replace(' · Overnight', ' · Ovn');
            return (
              <button
                key={s.sessionId}
                type="button"
                onClick={() => onSelectSession(s.sessionId)}
                aria-pressed={active}
                className="session-pill font-mono-tabular cursor-pointer px-2.5"
                style={{
                  borderColor: active ? 'var(--rule-strong)' : 'var(--rule)',
                  backgroundColor: active ? 'var(--ink)' : 'transparent',
                  color: active ? 'var(--bg)' : 'var(--ink-muted)',
                }}
              >
                {s.status === 'live' && (
                  <span
                    className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle"
                    style={{ backgroundColor: active ? 'var(--bg)' : 'var(--xstocks)' }}
                  />
                )}
                {shortTitle}
              </button>
            );
          })}
          {extraSessions.length > 0 &&
            (() => {
              const archiveActive = extraSessions.some((s) => s.sessionId === selectedSessionId);
              return (
                <select
                  name="session-archive"
                  aria-label="More sessions"
                  data-active={archiveActive ? 'true' : 'false'}
                  value={archiveActive ? (selectedSessionId ?? '') : ''}
                  onChange={(e) => {
                    if (e.target.value) onSelectSession(e.target.value);
                  }}
                  className="session-select font-mono-tabular cursor-pointer"
                >
                  <option value="">Archive ({extraSessions.length})</option>
                  {extraSessions.map((s) => (
                    <option key={s.sessionId} value={s.sessionId}>
                      {s.label}
                    </option>
                  ))}
                </select>
              );
            })()}
        </nav>
      </div>
    </header>
  );
}
