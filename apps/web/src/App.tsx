import { useCallback, useEffect, useState } from 'react';
import type {
  SessionSummary,
  StatusResponse,
  StripRow,
  SwapPrint,
  TermStructureBucket,
} from '@between-bells/shared';
import { api, subscribeLiveStream } from './lib/api';
import { MarketClock } from './components/MarketClock';
import { HomePage } from './pages/HomePage';
import { TickerDossierPage } from './pages/TickerDossierPage';

type RouteState =
  | { view: 'home' }
  | { view: 'dossier'; sessionId: string; ticker: string };

function parseRoute(pathname: string): RouteState {
  const m = pathname.match(/^\/session\/([^/]+)\/([^/]+)\/?$/);
  if (m) {
    return {
      view: 'dossier',
      sessionId: decodeURIComponent(m[1]),
      ticker: decodeURIComponent(m[2]).toUpperCase(),
    };
  }
  return { view: 'home' };
}

function getInitialTheme(): 'light' | 'dark' {
  try {
    const stored = localStorage.getItem('color-scheme');
    if (stored === 'dark' || stored === 'light') return stored;
  } catch {}
  return 'light';
}

export function App() {
  const [route, setRoute] = useState<RouteState>(() => parseRoute(window.location.pathname));
  const [theme, setTheme] = useState<'light' | 'dark'>(getInitialTheme);

  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [activeSession, setActiveSession] = useState<SessionSummary | null>(null);
  const [rows, setRows] = useState<StripRow[]>([]);
  const [termStructure, setTermStructure] = useState<TermStructureBucket[]>([]);

  const [livePrints, setLivePrints] = useState<SwapPrint[]>([]);
  const [freshTxHashes, setFreshTxHashes] = useState<Set<string>>(new Set());

  // Apply color-scheme to <meta name="color-scheme"> and sync across tabs (per Modern Web Guidance)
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

  // Browser history navigation
  useEffect(() => {
    const onPop = () => setRoute(parseRoute(window.location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((nextPath: string) => {
    window.history.pushState({}, '', nextPath);
    setRoute(parseRoute(nextPath));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  // Initial metadata bootstrap
  useEffect(() => {
    let cancelled = false;
    Promise.all([api.getStatus(), api.getSessions(), api.getTermStructure()])
      .then(([st, sessRes, tsRes]) => {
        if (cancelled) return;
        setStatus(st);
        setSessions(sessRes.sessions);
        setTermStructure(tsRes.buckets);

        // Default session: if on dossier route use that session; otherwise prefer live session, else latest weekend/settled
        if (route.view === 'dossier') {
          setSelectedSessionId(route.sessionId);
        } else {
          const live = sessRes.sessions.find((s) => s.status === 'live');
          const wknd = sessRes.sessions.find((s) => s.sessionType !== 'overnight');
          const pick = live?.sessionId ?? wknd?.sessionId ?? sessRes.sessions[0]?.sessionId ?? null;
          setSelectedSessionId(pick);
        }
      })
      .catch((err) => console.error('Bootstrap error:', err));
    return () => {
      cancelled = true;
    };
  }, []);

  // Fetch Strip whenever selectedSessionId changes
  useEffect(() => {
    if (!selectedSessionId) return;
    let cancelled = false;
    api
      .getSessionStrip(selectedSessionId)
      .then((res) => {
        if (cancelled) return;
        setActiveSession(res.session);
        setRows(res.rows);
      })
      .catch((err) => console.error('Strip load error:', err));
    return () => {
      cancelled = true;
    };
  }, [selectedSessionId]);

  // Subscribe to live SSE stream for real-time price ticks & swap prints
  useEffect(() => {
    const unsubscribe = subscribeLiveStream((ev) => {
      if (ev.type === 'heartbeat') {
        setStatus((prev) => (prev ? { ...prev, clock: ev.clock } : prev));
        return;
      }

      if (ev.type === 'swap_print') {
        setLivePrints((prev) => [ev.print, ...prev].slice(0, 180));
        setFreshTxHashes((prev) => {
          const next = new Set(prev);
          next.add(ev.print.txHash);
          return next;
        });
        window.setTimeout(() => {
          setFreshTxHashes((prev) => {
            const next = new Set(prev);
            next.delete(ev.print.txHash);
            return next;
          });
        }, 2000);
        return;
      }

      if (ev.type === 'price_tick') {
        setRows((prev) => {
          // Only mutate rows in real time when viewing a live session
          if (activeSession?.status !== 'live') return prev;
          let changed = false;
          const next = prev.map((row) => {
            if (row.ticker !== ev.ticker) return row;
            const issuers = row.issuers.map((iss) => {
              if (iss.poolAddress !== ev.poolAddress) return iss;
              changed = true;
              const driftBps =
                Math.round(((ev.priceUsd - row.refCloseUsd) / row.refCloseUsd) * 10_000 * 100) / 100;
              const nextReserveUsd =
                ev.reserveUsd !== null && Number.isFinite(ev.reserveUsd) && ev.reserveUsd > 0
                  ? Math.round(ev.reserveUsd)
                  : iss.reserveUsd;
              const nextCostToMove1Pct =
                nextReserveUsd !== null && nextReserveUsd > 0
                  ? Math.round((0.01 / 0.99) * 0.5 * nextReserveUsd)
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
                ? Math.round(((Math.max(...px) - Math.min(...px)) / row.refCloseUsd) * 10_000 * 100) /
                  100
                : null;
            return {
              ...row,
              issuers,
              primaryDriftBps: issuers[0]?.latestDriftBps ?? row.primaryDriftBps,
              costToMove1PctUsd: issuers[0]?.costToMove1PctUsd ?? row.costToMove1PctUsd,
              liveDispersionBps: liveDisp,
              peakDispersionBps:
                liveDisp !== null && (row.peakDispersionBps === null || liveDisp > row.peakDispersionBps)
                  ? liveDisp
                  : row.peakDispersionBps,
            };
          });
          return changed ? next : prev;
        });
      }
    });
    return unsubscribe;
  }, [activeSession?.status]);

  const handleSelectSession = (sessionId: string) => {
    setSelectedSessionId(sessionId);
    if (route.view === 'dossier') {
      navigate(`/session/${encodeURIComponent(sessionId)}/${encodeURIComponent(route.ticker)}`);
    }
  };

  const handleSelectTicker = (ticker: string) => {
    const sid = selectedSessionId ?? activeSession?.sessionId;
    if (!sid) return;
    navigate(`/session/${encodeURIComponent(sid)}/${encodeURIComponent(ticker)}`);
  };

  return (
    <div className="min-h-screen" style={{ backgroundColor: 'var(--bg)', color: 'var(--ink)' }}>
      <MarketClock
        clock={status?.clock ?? null}
        wsConnected={status?.ws.connected ?? false}
        sessions={sessions}
        selectedSessionId={route.view === 'dossier' ? route.sessionId : selectedSessionId}
        onSelectSession={handleSelectSession}
        onGoHome={() => navigate('/')}
        theme={theme}
        onToggleTheme={handleToggleTheme}
      />

      {route.view === 'home' ? (
        <HomePage
          status={status}
          sessions={sessions}
          activeSession={activeSession}
          rows={rows}
          termStructure={termStructure}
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
          onBack={() => navigate('/')}
        />
      )}
    </div>
  );
}
