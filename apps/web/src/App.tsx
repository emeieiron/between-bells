import type {
  IntradayBasisResponse,
  RwaEcosystemResponse,
  SessionSummary,
  SseEvent,
  StatusResponse,
  StripRow,
  SwapPrint,
  TermStructureBucket,
} from '@between-bells/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { MarketClock } from './components/MarketClock';
import { api, subscribeLiveStream } from './lib/api';
import { DataModeContext } from './lib/data-mode';
import { HomePage } from './pages/HomePage';
import { TickerDossierPage } from './pages/TickerDossierPage';

type RouteState =
  | { view: 'home' }
  | { view: 'session'; sessionId: string }
  | { view: 'dossier'; sessionId: string; ticker: string };

export type PriceTickEvent = Extract<SseEvent, { type: 'price_tick' }>;
export type PoolStatsEvent = Extract<SseEvent, { type: 'pool_stats' }>;
export type OhlcvTickEvent = Extract<SseEvent, { type: 'ohlcv_tick' }>;

function parseRoute(pathname: string): RouteState {
  const dossierMatch = pathname.match(/^\/session\/([^/]+)\/([^/]+)\/?$/);
  if (dossierMatch) {
    return {
      view: 'dossier',
      sessionId: decodeURIComponent(dossierMatch[1]),
      ticker: decodeURIComponent(dossierMatch[2]).toUpperCase(),
    };
  }
  const sessionMatch = pathname.match(/^\/session\/([^/]+)\/?$/);
  if (sessionMatch) {
    return {
      view: 'session',
      sessionId: decodeURIComponent(sessionMatch[1]),
    };
  }
  return { view: 'home' };
}

function getInitialTheme(): 'light' | 'dark' {
  try {
    const stored = localStorage.getItem('color-scheme');
    if (stored === 'dark' || stored === 'light') return stored;
    if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
  } catch {}
  return 'light';
}

export function App() {
  const [route, setRoute] = useState<RouteState>(() => parseRoute(window.location.pathname));
  const routeRef = useRef(route);
  routeRef.current = route;
  const [theme, setTheme] = useState<'light' | 'dark'>(getInitialTheme);

  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(() => {
    const init = parseRoute(window.location.pathname);
    return init.view === 'home' ? null : init.sessionId;
  });
  const [activeSession, setActiveSession] = useState<SessionSummary | null>(null);
  const [rows, setRows] = useState<StripRow[]>([]);
  const [termStructure, setTermStructure] = useState<TermStructureBucket[]>([]);
  const [intraday, setIntraday] = useState<IntradayBasisResponse | null>(null);
  const [rwaEcosystem, setRwaEcosystem] = useState<RwaEcosystemResponse | null>(null);

  const [stripLoading, setStripLoading] = useState(false);
  const [stripError, setStripError] = useState<string | null>(null);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [livePrints, setLivePrints] = useState<SwapPrint[]>([]);
  const [freshTxHashes, setFreshTxHashes] = useState<Set<string>>(new Set());
  const [latestPriceTick, setLatestPriceTick] = useState<PriceTickEvent | null>(null);
  const [poolStatsByTicker, setPoolStatsByTicker] = useState<Record<string, PoolStatsEvent>>({});
  const [latestOhlcvTick, setLatestOhlcvTick] = useState<OhlcvTickEvent | null>(null);

  const activeSessionRef = useRef<SessionSummary | null>(null);
  activeSessionRef.current = activeSession;
  const flashTimersRef = useRef<Map<string, number>>(new Map());

  const applySchemeMeta = useCallback((scheme: 'light' | 'dark') => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    if (meta) meta.content = scheme;
    setTheme(scheme);
  }, []);

  const handleToggleTheme = useCallback(() => {
    const next: 'light' | 'dark' = theme === 'light' ? 'dark' : 'light';
    try {
      localStorage.setItem('color-scheme', next);
    } catch {}
    applySchemeMeta(next);
  }, [theme, applySchemeMeta]);

  useEffect(() => {
    applySchemeMeta(theme);
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'color-scheme' && (e.newValue === 'light' || e.newValue === 'dark')) {
        applySchemeMeta(e.newValue);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [theme, applySchemeMeta]);

  // Browser history navigation + sync selectedSessionId on popstate
  useEffect(() => {
    const onPop = () => {
      const next = parseRoute(window.location.pathname);
      setRoute(next);
      if (next.view !== 'home') {
        setSelectedSessionId(next.sessionId);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((nextPath: string) => {
    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath);
    }
    const next = parseRoute(nextPath);
    setRoute(next);
    if (next.view !== 'home') {
      setSelectedSessionId(next.sessionId);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  // Keep document.title aligned with active route/session
  useEffect(() => {
    if (route.view === 'dossier') {
      document.title = `${route.ticker} (${route.sessionId}) | Between Bells`;
    } else if (activeSession) {
      document.title = `${activeSession.label} | Between Bells`;
    } else {
      document.title = 'Between Bells — Solana Tokenized Equities Off-Hours Monitor';
    }
  }, [route, activeSession]);

  // Metadata bootstrap (re-runs when bell elapses or user retries)
  useEffect(() => {
    void reloadNonce;
    let cancelled = false;
    setBootstrapError(null);
    Promise.all([
      api.getStatus(),
      api.getSessions(),
      api.getTermStructure(),
      api.getIntradayBasis().catch(() => null),
      api.getRwaEcosystem().catch(() => null),
    ])
      .then(([st, sessRes, tsRes, intra, rwaEco]) => {
        if (cancelled) return;
        setStatus(st);
        setSessions(sessRes.sessions);
        setTermStructure(tsRes.buckets);
        if (intra) setIntraday(intra);
        if (rwaEco) setRwaEcosystem(rwaEco);

        setSelectedSessionId((prev) => {
          const curRoute = routeRef.current;
          if (curRoute.view !== 'home') return curRoute.sessionId;
          if (prev && sessRes.sessions.some((s) => s.sessionId === prev)) return prev;
          const live = sessRes.sessions.find((s) => s.status === 'live' || s.status === 'settling');
          const wknd = sessRes.sessions.find((s) => s.sessionType !== 'overnight');
          return live?.sessionId ?? wknd?.sessionId ?? sessRes.sessions[0]?.sessionId ?? null;
        });
      })
      .catch((err) => {
        if (!cancelled) {
          setBootstrapError(err instanceof Error ? err.message : 'Failed to load market metadata');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [reloadNonce]);

  // Fetch Strip ONLY when viewing home or session route (never redundantly on direct dossier entry)
  useEffect(() => {
    void reloadNonce;
    if (route.view === 'dossier' || !selectedSessionId) return;
    let cancelled = false;
    setStripLoading(true);
    setStripError(null);
    api
      .getSessionStrip(selectedSessionId)
      .then((res) => {
        if (cancelled) return;
        setActiveSession(res.session);
        setRows(res.rows);
      })
      .catch((err) => {
        if (!cancelled) {
          setStripError(err instanceof Error ? err.message : 'Failed to load session strip');
        }
      })
      .finally(() => {
        if (!cancelled) setStripLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedSessionId, route.view, reloadNonce]);

  // Single-mount SSE subscription (zero reconnect churn on session switches!)
  useEffect(() => {
    const unsubscribe = subscribeLiveStream((ev) => {
      if (ev.type === 'heartbeat') {
        setStatus((prev) =>
          prev
            ? {
                ...prev,
                clock: ev.clock,
                ws:
                  ev.wsConnected !== undefined
                    ? { ...prev.ws, connected: ev.wsConnected }
                    : prev.ws,
              }
            : prev
        );
        return;
      }

      if (ev.type === 'swap_print') {
        setLivePrints((prev) => [ev.print, ...prev].slice(0, 240));
        const flashKey = `${ev.print.txHash}-${ev.print.poolAddress}`;
        setFreshTxHashes((prev) => {
          const next = new Set(prev);
          next.add(flashKey);
          return next;
        });
        const prevTimer = flashTimersRef.current.get(flashKey);
        if (prevTimer) window.clearTimeout(prevTimer);
        const timerId = window.setTimeout(() => {
          flashTimersRef.current.delete(flashKey);
          setFreshTxHashes((prev) => {
            const next = new Set(prev);
            next.delete(flashKey);
            return next;
          });
        }, 2000);
        flashTimersRef.current.set(flashKey, timerId);
        return;
      }

      if (ev.type === 'pool_stats') {
        setPoolStatsByTicker((prev) => ({ ...prev, [ev.ticker]: ev }));
        return;
      }

      if (ev.type === 'ohlcv_tick') {
        setLatestOhlcvTick(ev);
        return;
      }

      if (ev.type === 'price_tick') {
        setLatestPriceTick(ev);

        // Keep intraday basis rows fresh in real time too
        setIntraday((prev) => {
          if (!prev) return prev;
          let changed = false;
          const nextRows = prev.rows.map((r) => {
            if (r.ticker !== ev.ticker) return r;
            const issuers = r.issuers.map((iss) => {
              if (iss.poolAddress !== ev.poolAddress) return iss;
              changed = true;
              const basisBps =
                r.wallStPriceUsd && r.wallStPriceUsd > 0
                  ? Math.round(
                      ((ev.priceUsd - r.wallStPriceUsd) / r.wallStPriceUsd) * 10_000 * 100
                    ) / 100
                  : iss.basisBps;
              return { ...iss, priceUsd: Math.round(ev.priceUsd * 10000) / 10000, basisBps };
            });
            if (!changed) return r;
            const px = issuers
              .map((i) => i.priceUsd)
              .filter((p): p is number => p !== null && p > 0);
            const ref = r.wallStPriceUsd ?? px[0] ?? 0;
            const disp =
              px.length >= 2 && ref > 0
                ? Math.round(((Math.max(...px) - Math.min(...px)) / ref) * 10_000 * 100) / 100
                : null;
            return {
              ...r,
              issuers,
              primaryBasisBps: issuers[0]?.basisBps ?? r.primaryBasisBps,
              liveDispersionBps: disp,
            };
          });
          return changed ? { ...prev, asOfTs: ev.ts, rows: nextRows } : prev;
        });

        setRows((prev) => {
          if (activeSessionRef.current?.status !== 'live') return prev;
          let changed = false;
          const next = prev.map((row) => {
            if (row.ticker !== ev.ticker) return row;
            const issuers = row.issuers.map((iss) => {
              if (iss.poolAddress !== ev.poolAddress) return iss;
              changed = true;
              const driftBps =
                Math.round(((ev.priceUsd - row.refCloseUsd) / row.refCloseUsd) * 10_000 * 100) /
                100;
              const nextReserveUsd =
                ev.reserveUsd !== null && Number.isFinite(ev.reserveUsd) && ev.reserveUsd > 0
                  ? Math.round(ev.reserveUsd)
                  : iss.reserveUsd;
              const nextCostToMove1Pct =
                nextReserveUsd !== null && nextReserveUsd > 0
                  ? Math.round(0.005 * nextReserveUsd)
                  : iss.costToMove1PctUsd;
              return {
                ...iss,
                latestPriceUsd: Math.round(ev.priceUsd * 10000) / 10000,
                latestDriftBps: driftBps,
                reserveUsd: nextReserveUsd,
                costToMove1PctUsd: nextCostToMove1Pct,
              };
            });
            if (!changed) return row;
            const px = issuers
              .map((i) => i.latestPriceUsd)
              .filter((p): p is number => p !== null && p > 0);
            const liveDisp =
              px.length >= 2
                ? Math.round(
                    ((Math.max(...px) - Math.min(...px)) / row.refCloseUsd) * 10_000 * 100
                  ) / 100
                : null;
            return {
              ...row,
              issuers,
              primaryDriftBps: issuers[0]?.latestDriftBps ?? row.primaryDriftBps,
              costToMove1PctUsd: issuers[0]?.costToMove1PctUsd ?? row.costToMove1PctUsd,
              liveDispersionBps: liveDisp,
              peakDispersionBps:
                liveDisp !== null &&
                (row.peakDispersionBps === null || liveDisp > row.peakDispersionBps)
                  ? liveDisp
                  : row.peakDispersionBps,
            };
          });
          return changed ? next : prev;
        });
      }
    });

    return () => {
      unsubscribe();
      for (const timerId of flashTimersRef.current.values()) {
        window.clearTimeout(timerId);
      }
      flashTimersRef.current.clear();
    };
  }, []);

  const handleSelectSession = useCallback(
    (sessionId: string) => {
      setSelectedSessionId(sessionId);
      if (route.view === 'dossier') {
        navigate(`/session/${encodeURIComponent(sessionId)}/${encodeURIComponent(route.ticker)}`);
      } else {
        navigate(`/session/${encodeURIComponent(sessionId)}`);
      }
    },
    [route, navigate]
  );

  const handleSelectTicker = useCallback(
    (ticker: string) => {
      const sid = selectedSessionId ?? activeSession?.sessionId ?? sessions[0]?.sessionId;
      if (!sid) return;
      navigate(`/session/${encodeURIComponent(sid)}/${encodeURIComponent(ticker)}`);
    },
    [selectedSessionId, activeSession?.sessionId, sessions, navigate]
  );

  const handleBellElapsed = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  // Keep the home page in its loading state until the first session strip has arrived, so a
  // first visit never flashes "No ticker metrics archived" before the data loads.
  const homeLoading =
    stripLoading ||
    (!bootstrapError &&
      (status === null || (selectedSessionId !== null && activeSession === null && !stripError)));

  return (
    <DataModeContext.Provider value={status?.dataMode === 'fixture' ? 'fixture' : 'live'}>
      <div className="min-h-screen" style={{ backgroundColor: 'var(--bg)', color: 'var(--ink)' }}>
        <MarketClock
          clock={status?.clock ?? null}
          wsConnected={status?.ws.connected ?? false}
          sessions={sessions}
          selectedSessionId={route.view === 'dossier' ? route.sessionId : selectedSessionId}
          onSelectSession={handleSelectSession}
          onGoHome={() => navigate('/')}
          onBellElapsed={handleBellElapsed}
          theme={theme}
          onToggleTheme={handleToggleTheme}
        />

        {route.view !== 'dossier' ? (
          <HomePage
            status={status}
            sessions={sessions}
            activeSession={activeSession}
            rows={rows}
            termStructure={termStructure}
            intraday={intraday}
            rwaEcosystem={rwaEcosystem}
            loading={homeLoading}
            error={bootstrapError ?? stripError}
            onRetry={() => setReloadNonce((n) => n + 1)}
            theme={theme}
            onSelectSession={handleSelectSession}
            onSelectTicker={handleSelectTicker}
          />
        ) : (
          <TickerDossierPage
            sessionId={route.sessionId}
            ticker={route.ticker}
            theme={theme}
            livePrints={livePrints}
            freshTxHashes={freshTxHashes}
            latestPriceTick={latestPriceTick}
            livePoolStats={poolStatsByTicker[route.ticker] ?? null}
            latestOhlcvTick={latestOhlcvTick}
            onSelectSession={(sid) =>
              navigate(`/session/${encodeURIComponent(sid)}/${encodeURIComponent(route.ticker)}`)
            }
            onBack={() =>
              navigate(route.sessionId ? `/session/${encodeURIComponent(route.sessionId)}` : '/')
            }
          />
        )}
      </div>
    </DataModeContext.Provider>
  );
}
