import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { getMarketClockState, type StatusResponse } from '@between-bells/shared';
import { buildReplicationNotebook } from '@between-bells/analytics';
import { D1Store } from './d1-store.js';
import { WorkerMetricsService, type LiveQuoteSnapshot } from './metrics-service.js';
import { runCronIngestion } from './cron-ingestor.js';
import { LiveTapeDO } from './live-tape-do.js';

export { LiveTapeDO };

type WorkerEnv = Env & { COINGECKO_PRO_API_KEY: string };

const app = new Hono<{ Bindings: WorkerEnv }>();

app.use('/api/*', cors());

async function getDoStatus(env: WorkerEnv): Promise<{
  connected: boolean;
  lastMessageTs: number | null;
  subscribedPools: number;
  subscribedTokens: number;
  quotes: Record<string, LiveQuoteSnapshot>;
}> {
  try {
    const id = env.LIVE_TAPE_DO.idFromName('global-live-tape');
    const stub = env.LIVE_TAPE_DO.get(id);
    const res = await stub.fetch('https://live-tape.internal/status');
    if (res.ok) {
      return (await res.json()) as {
        connected: boolean;
        lastMessageTs: number | null;
        subscribedPools: number;
        subscribedTokens: number;
        quotes: Record<string, LiveQuoteSnapshot>;
      };
    }
  } catch {}
  return {
    connected: false,
    lastMessageTs: null,
    subscribedPools: 0,
    subscribedTokens: 0,
    quotes: {},
  };
}

app.get('/api/v1/status', async (c) => {
  const store = new D1Store(c.env.DB);
  const clock = getMarketClockState();
  const [sessions, doStatus, freshness, telemetry, instruments, pools] = await Promise.all([
    store.getSessions(),
    getDoStatus(c.env),
    store.getLatestDataFreshnessTs(),
    store.getTelemetryToday(),
    store.getInstruments(),
    store.getActivePools(),
  ]);

  const activeSession =
    sessions.find((s) => s.status === 'live') ??
    (clock.activeClosure ? sessions.find((s) => s.session_id === clock.activeClosure?.sessionId) : undefined);
  const latestSettled = sessions.find((s) => s.status === 'settled');

  const payload: StatusResponse = {
    clock,
    activeSessionId: activeSession?.session_id ?? null,
    latestSettledSessionId: latestSettled?.session_id ?? null,
    ws: {
      enabled: true,
      connected: doStatus.connected,
      lastMessageTs: doStatus.lastMessageTs,
      subscribedPools: doStatus.subscribedPools || pools.length,
      subscribedTokens: doStatus.subscribedTokens || pools.length,
    },
    dataFreshnessTs: freshness,
    telemetryToday: telemetry,
    trackedTickers: instruments.length,
    trackedPools: pools.length,
  };
  return c.json(payload);
});

app.get('/api/v1/sessions', async (c) => {
  const metrics = new WorkerMetricsService(new D1Store(c.env.DB));
  const sessions = await metrics.getAllSessionSummaries();
  return c.json({ sessions });
});

app.get('/api/v1/term-structure', async (c) => {
  const metrics = new WorkerMetricsService(new D1Store(c.env.DB));
  const buckets = await metrics.buildTermStructure();
  return c.json({ buckets });
});

app.get('/api/v1/sessions/:sessionId/strip', async (c) => {
  const sessionId = c.req.param('sessionId');
  const store = new D1Store(c.env.DB);
  const metrics = new WorkerMetricsService(store);
  const summary = await metrics.getSessionSummary(sessionId);
  if (!summary) {
    return c.json({ error: `Session '${sessionId}' not found` }, 404);
  }

  let rows = await store.getSessionStripRows(sessionId);
  if (rows.length === 0) {
    rows = await metrics.recomputeSession(sessionId);
  }

  if (summary.status === 'live') {
    const doStatus = await getDoStatus(c.env);
    rows = rows.map((row) => {
      let updated = false;
      const issuers = row.issuers.map((iss) => {
        const live = doStatus.quotes[iss.poolAddress];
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
      const px = issuers
        .map((i) => i.latestPriceUsd)
        .filter((p): p is number => p !== null && p > 0);
      const liveDispersionBps =
        px.length >= 2
          ? Math.round(((Math.max(...px) - Math.min(...px)) / row.refCloseUsd) * 10_000 * 100) / 100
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

app.get('/api/v1/sessions/:sessionId/tickers/:ticker', async (c) => {
  const sessionId = c.req.param('sessionId');
  const ticker = c.req.param('ticker').toUpperCase();
  const issuer = c.req.query('issuer') || undefined;
  const minUsdRaw = c.req.query('minUsd');
  const minUsd = minUsdRaw ? Number(minUsdRaw) : undefined;

  const metrics = new WorkerMetricsService(new D1Store(c.env.DB));
  const dossier = await metrics.buildDossier(sessionId, ticker, {
    issuer,
    minUsd: minUsd !== undefined && Number.isFinite(minUsd) ? minUsd : undefined,
  });
  if (!dossier) {
    return c.json({ error: `Dossier for ${ticker} in session ${sessionId} not found` }, 404);
  }
  return c.json(dossier);
});

app.get('/api/v1/sessions/:sessionId/tickers/:ticker/notebook', async (c) => {
  const sessionId = c.req.param('sessionId');
  const ticker = c.req.param('ticker').toUpperCase();
  const metrics = new WorkerMetricsService(new D1Store(c.env.DB));
  const dossier = await metrics.buildDossier(sessionId, ticker);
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

app.get('/api/v1/prints/recent', async (c) => {
  const store = new D1Store(c.env.DB);
  const ticker = c.req.query('ticker')?.toUpperCase();
  const issuer = c.req.query('issuer');
  const minUsd = Number(c.req.query('minUsd') ?? 0);
  const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 80)));

  let pools = await store.getActivePools();
  if (ticker) pools = pools.filter((p) => p.ticker === ticker);
  if (issuer) pools = pools.filter((p) => p.issuer === issuer);

  const prints = await store.getSwapPrints({
    poolAddresses: pools.map((p) => p.pool_address),
    minUsd: Number.isFinite(minUsd) ? minUsd : 0,
    limit,
  });
  return c.json({ prints });
});

app.get('/api/v1/stream', async (c) => {
  const id = c.env.LIVE_TAPE_DO.idFromName('global-live-tape');
  const stub = c.env.LIVE_TAPE_DO.get(id);
  return stub.fetch(c.req.raw);
});

app.all('*', async (c) => {
  if (c.req.path.startsWith('/api/')) {
    return c.json({ error: 'Not found' }, 404);
  }
  return c.env.ASSETS.fetch(c.req.raw);
});

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    return app.fetch(request, env, ctx);
  },

  async scheduled(controller: ScheduledController, env: WorkerEnv, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runCronIngestion(env, controller.scheduledTime));
  },
} satisfies ExportedHandler<WorkerEnv>;
