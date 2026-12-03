import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { getMarketClockState, type StatusResponse } from '@between-bells/shared';
import { buildReplicationNotebook } from '@between-bells/analytics';
import type { ServerConfig } from '../config.js';
import type { BetweenBellsDb } from '../db/database.js';
import type { CoinGeckoWsIngestor } from '../coingecko/ws-ingestor.js';
import type { MetricsEngine } from '../workers/metrics-engine.js';
import type { SseHub } from './sse-hub.js';

export interface ApiDeps {
  config: ServerConfig;
  db: BetweenBellsDb;
  wsIngestor: CoinGeckoWsIngestor;
  metrics: MetricsEngine;
  sseHub: SseHub;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

export function createApiApp(deps: ApiDeps): Hono {
  const { config, db, wsIngestor, metrics, sseHub } = deps;
  const app = new Hono();

  app.use('/api/*', cors());

  app.get('/api/v1/status', (c) => {
    const clock = getMarketClockState();
    const sessions = db.getSessions();
    const activeSession =
      sessions.find((s) => s.status === 'live') ??
      (clock.activeClosure ? db.getSession(clock.activeClosure.sessionId) : undefined);
    const latestSettled = sessions.find((s) => s.status === 'settled');

    const payload: StatusResponse = {
      clock,
      activeSessionId: activeSession?.session_id ?? null,
      latestSettledSessionId: latestSettled?.session_id ?? null,
      ws: wsIngestor.getStatus(),
      dataFreshnessTs: db.getLatestDataFreshnessTs(),
      telemetryToday: db.getTelemetryToday(),
      trackedTickers: db.getInstruments().length,
      trackedPools: db.getActivePools().length,
    };
    return c.json(payload);
  });

  app.get('/api/v1/sessions', (c) => {
    const sessions = metrics.getAllSessionSummaries();
    return c.json({ sessions });
  });

  app.get('/api/v1/term-structure', (c) => {
    const buckets = metrics.buildTermStructure();
    return c.json({ buckets });
  });

  app.get('/api/v1/sessions/:sessionId/strip', (c) => {
    const sessionId = c.req.param('sessionId');
    const summary = metrics.getSessionSummary(sessionId);
    if (!summary) {
      return c.json({ error: `Session '${sessionId}' not found` }, 404);
    }

    let rows = db.getSessionStripRows(sessionId);
    if (rows.length === 0) {
      rows = metrics.recomputeSession(sessionId);
    }

    // Overlay real-time WS quotes onto live sessions so strip is sub-second fresh
    if (summary.status === 'live') {
      rows = rows.map((row) => {
        let updated = false;
        const issuers = row.issuers.map((iss) => {
          const live = wsIngestor.liveQuotes.get(iss.poolAddress);
          if (!live || !Number.isFinite(live.priceUsd) || live.priceUsd <= 0) return iss;
          updated = true;
          const driftBps =
            Math.round(((live.priceUsd - row.refCloseUsd) / row.refCloseUsd) * 10_000 * 100) / 100;
          return {
            ...iss,
            latestPriceUsd: Math.round(live.priceUsd * 10000) / 10000,
            latestDriftBps: driftBps,
            reserveUsd: live.reserveUsd !== null ? Math.round(live.reserveUsd) : iss.reserveUsd,
          };
        });
        if (!updated) return row;
        const prices = issuers
          .map((i) => i.latestPriceUsd)
          .filter((p): p is number => p !== null && p > 0);
        const liveDispersionBps =
          prices.length >= 2
            ? Math.round(((Math.max(...prices) - Math.min(...prices)) / row.refCloseUsd) * 10_000 * 100) /
              100
            : null;
        return {
          ...row,
          issuers,
          primaryDriftBps: issuers[0]?.latestDriftBps ?? row.primaryDriftBps,
          liveDispersionBps,
        };
      });
    }

    return c.json({ session: summary, rows });
  });

  app.get('/api/v1/sessions/:sessionId/tickers/:ticker', (c) => {
    const sessionId = c.req.param('sessionId');
    const ticker = c.req.param('ticker').toUpperCase();
    const issuer = c.req.query('issuer') || undefined;
    const minUsdRaw = c.req.query('minUsd');
    const minUsd = minUsdRaw ? Number(minUsdRaw) : undefined;

    const dossier = metrics.buildDossier(sessionId, ticker, {
      issuer,
      minUsd: minUsd !== undefined && Number.isFinite(minUsd) ? minUsd : undefined,
    });
    if (!dossier) {
      return c.json({ error: `Dossier for ${ticker} in session ${sessionId} not found` }, 404);
    }
    return c.json(dossier);
  });

  app.get('/api/v1/sessions/:sessionId/tickers/:ticker/notebook', (c) => {
    const sessionId = c.req.param('sessionId');
    const ticker = c.req.param('ticker').toUpperCase();
    const dossier = metrics.buildDossier(sessionId, ticker);
    if (!dossier) {
      return c.json({ error: `Dossier for ${ticker} in session ${sessionId} not found` }, 404);
    }
    const nb = buildReplicationNotebook(dossier);
    const filename = `between-bells-${ticker}-${sessionId}.ipynb`;
    return new Response(JSON.stringify(nb, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/x-ipynb+json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    });
  });

  app.get('/api/v1/prints/recent', (c) => {
    const ticker = c.req.query('ticker')?.toUpperCase();
    const issuer = c.req.query('issuer');
    const minUsd = Number(c.req.query('minUsd') ?? 0);
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 80)));

    let pools = db.getActivePools();
    if (ticker) pools = pools.filter((p) => p.ticker === ticker);
    if (issuer) pools = pools.filter((p) => p.issuer === issuer);

    const prints = db.getSwapPrints({
      poolAddresses: pools.map((p) => p.pool_address),
      minUsd: Number.isFinite(minUsd) ? minUsd : 0,
      limit,
    });
    return c.json({ prints });
  });

  app.get('/api/v1/stream', (c) => {
    return streamSSE(c, async (stream) => {
      // Send initial heartbeat immediately
      await stream.writeSSE({
        event: 'heartbeat',
        data: JSON.stringify({
          type: 'heartbeat',
          ts: Math.floor(Date.now() / 1000),
          clock: getMarketClockState(),
        }),
      });

      const unsubscribe = sseHub.subscribe((rawChunk) => {
        void stream.write(rawChunk);
      });

      await new Promise<void>((resolve) => {
        stream.onAbort(() => {
          unsubscribe();
          resolve();
        });
      });
    });
  });

  // Serve built frontend static bundle (SPA fallback) when present
  app.get('*', (c) => {
    const reqPath = c.req.path;
    if (reqPath.startsWith('/api/')) {
      return c.json({ error: 'Not found' }, 404);
    }

    const distDir = config.webDistPath;
    if (!fs.existsSync(distDir)) {
      return c.text('Between Bells API running. Build apps/web to serve the frontend.', 200);
    }

    const safeRel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
    const candidate = path.resolve(distDir, safeRel);
    const filePath =
      candidate.startsWith(distDir) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()
        ? candidate
        : path.join(distDir, 'index.html');

    if (!fs.existsSync(filePath)) {
      return c.text('Frontend build missing index.html', 404);
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
    const content = fs.readFileSync(filePath);
    return new Response(content, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
      },
    });
  });

  return app;
}
