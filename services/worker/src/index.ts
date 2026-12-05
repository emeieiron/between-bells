import { buildReplicationNotebook, overlayLiveQuotesOnStripRow } from '@between-bells/analytics';
import { getMarketClockState, type StatusResponse } from '@between-bells/shared';
import { Hono } from 'hono';
import {
  applyRefPriceToIntelligence,
  buildCanonicalCacheUrl,
  evaluateApiAccess,
  isAllowedOrigin,
  isPublicApiPath,
} from './api-security.js';
import { fetchRwaEcosystem, fetchTickerIntelligence } from './coingecko-intel.js';
import { runCronIngestion } from './cron-ingestor.js';
import { D1Store } from './d1-store.js';
import { LiveTapeDO } from './live-tape-do.js';
import { type LiveQuoteSnapshot, WorkerMetricsService } from './metrics-service.js';
import { renderDossierOgPng, renderSessionOgPng } from './og-card.js';
import { buildRssFeedXml } from './rss.js';
import {
  handleTelegramUpdate,
  postOpeningSettlementToTelegram,
  syncTelegramBotConfig,
  type TgUpdate,
} from './telegram.js';

export { LiveTapeDO };

type WorkerEnv = Env & {
  COINGECKO_PRO_API_KEY: string;
  ALPACA_API_KEY?: string;
  ALPACA_API_SECRET?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHANNEL_ID?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  PUBLIC_ORIGIN?: string;
  PUBLIC_CHANNEL_URL?: string;
};

const app = new Hono<{ Bindings: WorkerEnv }>();

async function verifyWebhookSecret(
  provided: string | undefined,
  expected: string | undefined
): Promise<boolean> {
  if (!expected || !provided) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(provided)),
    crypto.subtle.digest('SHA-256', enc.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

function cloneWithHeaders(res: Response, mutate: (headers: Headers) => void): Response {
  const headers = new Headers(res.headers);
  mutate(headers);
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

app.use('*', async (c, next) => {
  const url = new URL(c.req.url);
  if (url.hostname === 'www.betweenbells.online') {
    return c.redirect(`https://betweenbells.online${url.pathname}${url.search}`, 301);
  }
  await next();
  c.res = cloneWithHeaders(c.res, (headers) => {
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  });
});

// Strict domain-locked API access control:
// - Public external routes (/api/v1/status, /api/v1/og/*, /api/v1/rss.xml, /api/v1/telegram/*,
//   and .ipynb notebook links) remain reachable externally without wildcard CORS.
// - All other UI JSON & SSE endpoints require same-origin browser context (403 for cross-site & bare curl).
app.use('/api/*', async (c, next) => {
  const reqUrl = new URL(c.req.url);
  const originHeader = c.req.header('origin');

  if (isPublicApiPath(c.req.path)) {
    const matchedOrigin =
      originHeader && isAllowedOrigin(originHeader, reqUrl, c.env.PUBLIC_ORIGIN)
        ? originHeader
        : null;
    if (c.req.method === 'OPTIONS') {
      if (!matchedOrigin) {
        return c.json({ error: 'Forbidden' }, 403);
      }
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': matchedOrigin,
          'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
          Vary: 'Origin',
        },
      });
    }
    await next();
    c.res = cloneWithHeaders(c.res, (headers) => {
      headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
      headers.append('Vary', 'Origin');
      if (matchedOrigin) {
        headers.set('Access-Control-Allow-Origin', matchedOrigin);
      }
    });
    return;
  }

  const decision = evaluateApiAccess(c.req.raw, c.env.PUBLIC_ORIGIN);
  if (!decision.allowed) {
    return c.json({ error: 'Forbidden: API restricted to betweenbells.online' }, 403, {
      'Cache-Control': 'no-store',
      'Cross-Origin-Resource-Policy': 'same-origin',
      Vary: 'Origin, Sec-Fetch-Site',
    });
  }

  if (c.req.method === 'OPTIONS') {
    const headers: Record<string, string> = {
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      Vary: 'Origin, Sec-Fetch-Site',
    };
    if (decision.corsOrigin) {
      headers['Access-Control-Allow-Origin'] = decision.corsOrigin;
    }
    return new Response(null, { status: 204, headers });
  }

  await next();
  c.res = cloneWithHeaders(c.res, (headers) => {
    headers.set('Cross-Origin-Resource-Policy', 'same-origin');
    headers.append('Vary', 'Origin, Sec-Fetch-Site');
    if (decision.corsOrigin) {
      headers.set('Access-Control-Allow-Origin', decision.corsOrigin);
    }
  });
});

app.onError((err, c) => {
  console.error(
    JSON.stringify({
      event: 'worker_unhandled_error',
      path: c.req.path,
      error: err instanceof Error ? err.message : String(err),
    })
  );
  return c.json({ error: 'Internal server error' }, 500);
});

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
  } catch (err) {
    console.warn(JSON.stringify({ event: 'do_status_error', error: String(err) }));
  }
  return {
    connected: false,
    lastMessageTs: null,
    subscribedPools: 0,
    subscribedTokens: 0,
    quotes: {},
  };
}

/**
 * Edge-cache helper using Cloudflare's default Cache API with explicit canonical keys
 * so unknown query parameters cannot bust edge caches. Always clones cached hits so
 * outer security middleware can safely attach response headers.
 */
async function withEdgeCache(
  cacheUrl: string,
  ctx: { waitUntil(promise: Promise<unknown>): void },
  ttlSeconds: number,
  compute: () => Promise<Response>
): Promise<Response> {
  const cache = caches.default;
  const cacheKey = new Request(cacheUrl, { method: 'GET' });
  const hit = await cache.match(cacheKey);
  if (hit) {
    return new Response(hit.body, {
      status: hit.status,
      statusText: hit.statusText,
      headers: new Headers(hit.headers),
    });
  }

  const res = await compute();
  if (res.ok && ttlSeconds > 0) {
    const headers = new Headers(res.headers);
    if (!headers.has('Cache-Control')) {
      headers.set(
        'Cache-Control',
        `public, max-age=${Math.min(60, ttlSeconds)}, s-maxage=${ttlSeconds}`
      );
    }
    const cacheable = new Response(res.body, { status: res.status, headers });
    ctx.waitUntil(cache.put(cacheKey, cacheable.clone()));
    return cacheable;
  }
  return res;
}

app.get('/api/v1/status', async (c) => {
  return withEdgeCache(buildCanonicalCacheUrl(c.req.url), c.executionCtx, 5, async () => {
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
      sessions.find((s) => s.status === 'live' || s.status === 'settling') ??
      (clock.activeClosure
        ? sessions.find((s) => s.session_id === clock.activeClosure?.sessionId)
        : undefined);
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
        channels: ['OnchainTrade', 'OnchainSimpleTokenPrice', 'OnchainPoolStats', 'OnchainOHLCV'],
      },
      dataFreshnessTs: freshness,
      telemetryToday: telemetry,
      trackedTickers: instruments.length,
      trackedPools: pools.length,
    };
    return c.json(payload, 200, { 'Cache-Control': 'public, max-age=3, s-maxage=5' });
  });
});

app.get('/api/v1/sessions', async (c) => {
  return withEdgeCache(buildCanonicalCacheUrl(c.req.url), c.executionCtx, 15, async () => {
    const metrics = new WorkerMetricsService(new D1Store(c.env.DB));
    const sessions = await metrics.getAllSessionSummaries();
    return c.json({ sessions }, 200, { 'Cache-Control': 'public, max-age=10, s-maxage=15' });
  });
});

app.get('/api/v1/term-structure', async (c) => {
  return withEdgeCache(buildCanonicalCacheUrl(c.req.url), c.executionCtx, 60, async () => {
    const metrics = new WorkerMetricsService(new D1Store(c.env.DB));
    const buckets = await metrics.buildTermStructure();
    return c.json({ buckets }, 200, { 'Cache-Control': 'public, max-age=30, s-maxage=60' });
  });
});

app.get('/api/v1/intraday', async (c) => {
  return withEdgeCache(buildCanonicalCacheUrl(c.req.url), c.executionCtx, 5, async () => {
    const store = new D1Store(c.env.DB);
    const metrics = new WorkerMetricsService(store);
    const doStatus = await getDoStatus(c.env);
    const data = await metrics.buildIntradayBasis(doStatus.quotes);
    return c.json(data, 200, { 'Cache-Control': 'public, max-age=3, s-maxage=5' });
  });
});

app.get('/api/v1/tickers/:ticker/history', async (c) => {
  return withEdgeCache(buildCanonicalCacheUrl(c.req.url), c.executionCtx, 60, async () => {
    const ticker = c.req.param('ticker').toUpperCase();
    const metrics = new WorkerMetricsService(new D1Store(c.env.DB));
    const history = await metrics.buildTickerHistory(ticker);
    if (!history) {
      return c.json({ error: `Ticker '${ticker}' not found` }, 404);
    }
    return c.json(history, 200, { 'Cache-Control': 'public, max-age=30, s-maxage=60' });
  });
});

app.get('/api/v1/tickers/:ticker/intelligence', async (c) => {
  const ticker = c.req.param('ticker').toUpperCase();
  const store = new D1Store(c.env.DB);
  const inst = await store.getInstrument(ticker);
  if (!inst) {
    return c.json({ error: `Ticker '${ticker}' not found` }, 404);
  }
  const refRaw = Number(c.req.query('refPrice'));
  const refPriceUsd = Number.isFinite(refRaw) && refRaw > 0 ? refRaw : null;

  // Cache upstream CoinGecko Pro bundle strictly per ticker (independent of ?refPrice=) so
  // query-string fuzzing can never bypass the 3-minute edge cache or drain Pro API credits.
  const baseResp = await withEdgeCache(
    buildCanonicalCacheUrl(c.req.url),
    c.executionCtx,
    180,
    async () => {
      const data = await fetchTickerIntelligence(c.env, store, ticker, null);
      if (!data) {
        return c.json({ error: `Intelligence unavailable for '${ticker}'` }, 404);
      }
      return c.json(data, 200, { 'Cache-Control': 'public, max-age=60, s-maxage=180' });
    }
  );
  if (!baseResp.ok || refPriceUsd === null) {
    return baseResp;
  }
  const baseData = (await baseResp.json()) as Awaited<ReturnType<typeof fetchTickerIntelligence>>;
  if (!baseData) return baseResp;
  return c.json(applyRefPriceToIntelligence(baseData, refPriceUsd), 200, {
    'Cache-Control': 'public, max-age=60, s-maxage=180',
  });
});

app.get('/api/v1/rwa/ecosystem', async (c) => {
  return withEdgeCache(buildCanonicalCacheUrl(c.req.url), c.executionCtx, 300, async () => {
    const store = new D1Store(c.env.DB);
    const instruments = await store.getInstruments();
    const tracked = new Set(instruments.map((i) => i.ticker.toUpperCase()));
    const data = await fetchRwaEcosystem(c.env, tracked);
    return c.json(data, 200, { 'Cache-Control': 'public, max-age=120, s-maxage=300' });
  });
});

app.get('/api/v1/sessions/:sessionId/strip', async (c) => {
  const sessionId = c.req.param('sessionId');
  const store = new D1Store(c.env.DB);
  const metrics = new WorkerMetricsService(store);
  const sessionRow = await store.getSession(sessionId);
  if (!sessionRow) {
    return c.json({ error: `Session '${sessionId}' not found` }, 404);
  }

  const isSettled = sessionRow.status === 'settled';
  return withEdgeCache(
    buildCanonicalCacheUrl(c.req.url),
    c.executionCtx,
    isSettled ? 3600 : 3,
    async () => {
      let rows = await store.getSessionStripRows(sessionId);
      let freshSessionRow = sessionRow;
      if (rows.length === 0) {
        rows = await metrics.recomputeSession(sessionId);
        freshSessionRow = (await store.getSession(sessionId)) ?? sessionRow;
      }

      if (freshSessionRow.status === 'live') {
        const doStatus = await getDoStatus(c.env);
        rows = rows.map((row) =>
          overlayLiveQuotesOnStripRow(row, (poolAddress) => doStatus.quotes[poolAddress])
        );
      }

      // Build summary AFTER recompute & live overlay so KPI ribbon is never stale/$0
      const summary = metrics.buildSummaryFromRows(freshSessionRow, rows);
      return c.json({ session: summary, rows }, 200, {
        'Cache-Control': isSettled
          ? 'public, max-age=300, s-maxage=3600'
          : 'public, max-age=2, s-maxage=3',
      });
    }
  );
});

app.get('/api/v1/sessions/:sessionId/tickers/:ticker', async (c) => {
  const sessionId = c.req.param('sessionId');
  const ticker = c.req.param('ticker').toUpperCase();
  const issuer = c.req.query('issuer') || undefined;
  const minUsdRaw = c.req.query('minUsd');
  const minUsd = minUsdRaw ? Number(minUsdRaw) : undefined;

  const store = new D1Store(c.env.DB);
  const sessionRow = await store.getSession(sessionId);
  if (!sessionRow) {
    return c.json({ error: `Session '${sessionId}' not found` }, 404);
  }

  const isSettled = sessionRow.status === 'settled';
  const safeIssuer =
    issuer && /^(xstocks|backpack|ondo)$/i.test(issuer) ? issuer.toLowerCase() : undefined;
  const safeMinUsd =
    minUsd !== undefined && Number.isFinite(minUsd) && minUsd > 0 ? Math.floor(minUsd) : undefined;
  const dossierCacheUrl = buildCanonicalCacheUrl(c.req.url, {
    issuer: safeIssuer,
    minUsd: safeMinUsd !== undefined ? String(safeMinUsd) : undefined,
  });
  return withEdgeCache(dossierCacheUrl, c.executionCtx, isSettled ? 3600 : 3, async () => {
    const metrics = new WorkerMetricsService(store);
    const dossier = await metrics.buildDossier(sessionId, ticker, {
      issuer: safeIssuer,
      minUsd: safeMinUsd,
    });
    if (!dossier) {
      return c.json({ error: `Dossier for ${ticker} in session ${sessionId} not found` }, 404);
    }
    if (dossier.session.status === 'live') {
      const doStatus = await getDoStatus(c.env);
      dossier.stripRow = overlayLiveQuotesOnStripRow(
        dossier.stripRow,
        (poolAddress) => doStatus.quotes[poolAddress]
      );
    }
    return c.json(dossier, 200, {
      'Cache-Control': isSettled
        ? 'public, max-age=300, s-maxage=3600'
        : 'public, max-age=2, s-maxage=3',
    });
  });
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
      'Cache-Control': dossier.session.status === 'settled' ? 'public, max-age=3600' : 'no-cache',
    },
  });
});

app.get('/api/v1/prints/recent', async (c) => {
  const store = new D1Store(c.env.DB);
  const ticker = c.req.query('ticker')?.toUpperCase();
  const issuer = c.req.query('issuer');
  const minUsdRaw = Number(c.req.query('minUsd') ?? 0);
  const limitRaw = Number(c.req.query('limit') ?? 80);
  const limit = Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, Math.floor(limitRaw))) : 80;

  let pools = await store.getActivePools();
  if (ticker) pools = pools.filter((p) => p.ticker === ticker);
  if (issuer) pools = pools.filter((p) => p.issuer === issuer);

  const prints = await store.getSwapPrints({
    poolAddresses: pools.map((p) => p.pool_address),
    minUsd: Number.isFinite(minUsdRaw) && minUsdRaw > 0 ? minUsdRaw : 0,
    limit,
  });
  return c.json({ prints }, 200, { 'Cache-Control': 'public, max-age=2, s-maxage=3' });
});

app.get('/api/v1/stream', async (c) => {
  const id = c.env.LIVE_TAPE_DO.idFromName('global-live-tape');
  const stub = c.env.LIVE_TAPE_DO.get(id);
  return stub.fetch(c.req.raw);
});

// ============================================================================
// Telegram Bot Webhook (Interactive Slash Commands) & Authenticated Broadcast
// ============================================================================
app.post('/api/v1/telegram/webhook', async (c) => {
  const authorized = await verifyWebhookSecret(
    c.req.header('x-telegram-bot-api-secret-token'),
    c.env.TELEGRAM_WEBHOOK_SECRET
  );
  if (!authorized) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  const update = (await c.req.json().catch(() => null)) as TgUpdate | null;
  if (!update) return c.json({ ok: true });

  c.executionCtx.waitUntil(
    (async () => {
      try {
        const store = new D1Store(c.env.DB);
        const metrics = new WorkerMetricsService(store);
        const doStatus = await getDoStatus(c.env);
        await handleTelegramUpdate(c.env, store, metrics, doStatus.quotes, update);
      } catch (err) {
        console.error(
          JSON.stringify({
            event: 'tg_webhook_error',
            error: err instanceof Error ? err.message : String(err),
          })
        );
      }
    })()
  );

  return c.json({ ok: true });
});

app.post('/api/v1/telegram/broadcast', async (c) => {
  const authorized = await verifyWebhookSecret(
    c.req.header('x-telegram-bot-api-secret-token'),
    c.env.TELEGRAM_WEBHOOK_SECRET
  );
  if (!authorized) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  const body = (await c.req.json().catch(() => ({}))) as { sessionId?: string; force?: boolean };
  const store = new D1Store(c.env.DB);
  const metrics = new WorkerMetricsService(store);
  const sessions = await store.getSessions();
  const targetId =
    body.sessionId ??
    sessions.find((s) => s.status === 'settled' && s.session_type !== 'overnight')?.session_id ??
    sessions.find((s) => s.status === 'settled')?.session_id;
  if (!targetId) {
    return c.json({ ok: false, error: 'No settled session available' }, 404);
  }
  const result = await postOpeningSettlementToTelegram(
    c.env,
    store,
    metrics,
    targetId,
    Boolean(body.force)
  );
  return c.json(
    { ok: result.sent, sessionId: targetId, error: result.error ?? null },
    result.sent ? 200 : 502
  );
});

app.post('/api/v1/telegram/sync', async (c) => {
  const authorized = await verifyWebhookSecret(
    c.req.header('x-telegram-bot-api-secret-token'),
    c.env.TELEGRAM_WEBHOOK_SECRET
  );
  if (!authorized) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  const result = await syncTelegramBotConfig(c.env);
  return c.json(result, result.ok ? 200 : 502);
});

// ============================================================================
// RSS 2.0 Editorial Digest Feed (09:35 ET Opening Settlement & Sun 18:00 ET Pre-Futures)
// ============================================================================
const handleRss = async (c: {
  req: { url: string; raw: Request };
  env: WorkerEnv;
  executionCtx: { waitUntil(promise: Promise<unknown>): void };
}) => {
  const rssUrl = new URL('/rss.xml', c.req.url).toString();
  return withEdgeCache(rssUrl, c.executionCtx, 300, async () => {
    const store = new D1Store(c.env.DB);
    const metrics = new WorkerMetricsService(store);
    const [digests, allSessions] = await Promise.all([
      store.getEditorialDigests(40),
      metrics.getAllSessionSummaries(),
    ]);
    const settled = allSessions.filter((s) => s.status === 'settled');
    const origin = new URL(c.req.url).origin;
    const xml = buildRssFeedXml({ origin, digests, settledSessions: settled });
    return new Response(xml, {
      status: 200,
      headers: {
        'Content-Type': 'application/rss+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=300, s-maxage=300',
      },
    });
  });
};

app.get('/rss.xml', handleRss);
app.get('/api/v1/rss.xml', handleRss);

// ============================================================================
// Dynamic Edge-Rendered 1200x630 PNG OpenGraph Preview Cards
// ============================================================================
app.get('/api/v1/og/home.png', async (c) => {
  return withEdgeCache(buildCanonicalCacheUrl(c.req.url), c.executionCtx, 300, async () => {
    const store = new D1Store(c.env.DB);
    const metrics = new WorkerMetricsService(store);
    const sessions = await metrics.getAllSessionSummaries();
    const target = sessions.find((s) => s.status === 'live') ?? sessions[0];
    if (!target) return c.text('No sessions available', 404);
    let rows = await store.getSessionStripRows(target.sessionId);
    if (rows.length === 0) rows = await metrics.recomputeSession(target.sessionId);
    const png = await renderSessionOgPng(target, rows);
    return new Response(png, {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'Cache-Control': 'public, max-age=120, s-maxage=300',
      },
    });
  });
});

app.get('/api/v1/og/session/:sessionId/:tickerPng', async (c) => {
  const sessionId = c.req.param('sessionId');
  const ticker = c.req
    .param('tickerPng')
    .replace(/\.png$/i, '')
    .toUpperCase();
  return withEdgeCache(buildCanonicalCacheUrl(c.req.url), c.executionCtx, 1800, async () => {
    const metrics = new WorkerMetricsService(new D1Store(c.env.DB));
    const dossier = await metrics.buildDossier(sessionId, ticker);
    if (!dossier) return c.text('Not found', 404);
    const png = await renderDossierOgPng(dossier);
    return new Response(png, {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'Cache-Control':
          dossier.session.status === 'settled'
            ? 'public, max-age=3600, s-maxage=86400'
            : 'public, max-age=60, s-maxage=120',
      },
    });
  });
});

app.get('/api/v1/og/session/:sessionIdPng', async (c) => {
  const sessionId = c.req.param('sessionIdPng').replace(/\.png$/i, '');
  return withEdgeCache(buildCanonicalCacheUrl(c.req.url), c.executionCtx, 1800, async () => {
    const store = new D1Store(c.env.DB);
    const metrics = new WorkerMetricsService(store);
    const summary = await metrics.getSessionSummary(sessionId);
    if (!summary) return c.text('Not found', 404);
    let rows = await store.getSessionStripRows(sessionId);
    if (rows.length === 0) rows = await metrics.recomputeSession(sessionId);
    const png = await renderSessionOgPng(summary, rows);
    return new Response(png, {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'Cache-Control':
          summary.status === 'settled'
            ? 'public, max-age=3600, s-maxage=86400'
            : 'public, max-age=60, s-maxage=120',
      },
    });
  });
});

// ============================================================================
// Dynamic Worker-Injected OG/Twitter Meta Tags for Deep-Link HTML Routes
// ============================================================================
function escapeHtmlAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function serveHtmlWithOgMeta(
  request: Request,
  env: WorkerEnv,
  meta: { title: string; description: string; imageUrl: string; url: string }
): Promise<Response> {
  const assetUrl = new URL('/index.html', request.url);
  const assetResp = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: 'GET' }));
  if (!assetResp.ok) return assetResp;

  const metaTags = [
    `<link rel="canonical" href="${escapeHtmlAttr(meta.url)}" />`,
    `<meta name="description" content="${escapeHtmlAttr(meta.description)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="Between Bells" />`,
    `<meta property="og:title" content="${escapeHtmlAttr(meta.title)}" />`,
    `<meta property="og:description" content="${escapeHtmlAttr(meta.description)}" />`,
    `<meta property="og:image" content="${escapeHtmlAttr(meta.imageUrl)}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:url" content="${escapeHtmlAttr(meta.url)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtmlAttr(meta.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtmlAttr(meta.description)}" />`,
    `<meta name="twitter:image" content="${escapeHtmlAttr(meta.imageUrl)}" />`,
    `<link rel="alternate" type="application/rss+xml" title="Between Bells Dispatches" href="${escapeHtmlAttr(new URL('/rss.xml', request.url).toString())}" />`,
  ].join('\n    ');

  const transformed = new HTMLRewriter()
    .on('title', {
      element(el) {
        el.setInnerContent(meta.title);
      },
    })
    .on('head', {
      element(el) {
        el.append(`\n    ${metaTags}\n`, { html: true });
      },
    })
    .transform(assetResp);

  const headers = new Headers(transformed.headers);
  headers.set('Cache-Control', 'public, max-age=0, s-maxage=60');
  return new Response(transformed.body, { status: transformed.status, headers });
}

app.all('*', async (c) => {
  const reqPath = c.req.path;
  if (reqPath.startsWith('/api/')) {
    return c.json({ error: 'Not found' }, 404);
  }

  // Pass through static asset files directly (js, css, svg, png, ico, etc.)
  if (/\.[a-zA-Z0-9]{2,6}$/.test(reqPath) && !reqPath.endsWith('.html')) {
    return c.env.ASSETS.fetch(c.req.raw);
  }

  const origin = new URL(c.req.url).origin;
  const store = new D1Store(c.env.DB);
  const metrics = new WorkerMetricsService(store);

  // Route: /session/:sessionId/:ticker
  const dossierMatch = reqPath.match(/^\/session\/([^/]+)\/([^/]+)\/?$/);
  if (dossierMatch) {
    const sid = decodeURIComponent(dossierMatch[1]);
    const tkr = decodeURIComponent(dossierMatch[2]).toUpperCase();
    const [sess, inst, existingRow] = await Promise.all([
      store.getSession(sid),
      store.getInstrument(tkr),
      store.getSessionStripRow(sid, tkr),
    ]);
    let row = existingRow;
    if (sess && inst && !row) {
      const computed = await metrics.recomputeSession(sid);
      row = computed.find((r) => r.ticker === tkr) ?? null;
    }
    if (sess && row) {
      const headlineStat =
        row.verdict === 'LIVE'
          ? `Live Drift ${row.primaryDriftBps !== null && row.primaryDriftBps > 0 ? '+' : ''}${Math.round(row.primaryDriftBps ?? 0)} bps`
          : `Realized TLP ${Math.round(row.realizedTlpBps ?? 0)} bps (${row.verdict.replace(/_/g, ' ')})`;
      return serveHtmlWithOgMeta(c.req.raw, c.env, {
        title: `${row.ticker} — ${sess.label} | Between Bells`,
        description: `${row.name} on Solana DEXs (${sess.close_date} → ${sess.open_date}): ${headlineStat}, Peak Cross-Issuer Split ${row.peakDispersionBps !== null ? `${Math.round(row.peakDispersionBps)} bps` : 'Single Issuer'}.`,
        imageUrl: `${origin}/api/v1/og/session/${encodeURIComponent(sid)}/${encodeURIComponent(tkr)}.png`,
        url: c.req.url,
      });
    }
  }

  // Route: /session/:sessionId
  const sessionMatch = reqPath.match(/^\/session\/([^/]+)\/?$/);
  if (sessionMatch) {
    const sid = decodeURIComponent(sessionMatch[1]);
    const summary = await metrics.getSessionSummary(sid);
    if (summary) {
      return serveHtmlWithOgMeta(c.req.raw, c.env, {
        title: `${summary.label} — ${summary.editorialHeadline ?? 'Solana Off-Hours Tape'} | Between Bells`,
        description:
          summary.editorialSummary ??
          `Measuring the Liquidity-of-Time Premium across ${summary.tickerCount} Solana tokenized U.S. equities during ${summary.durationHours}h closed NYSE/Nasdaq rails.`,
        imageUrl: `${origin}/api/v1/og/session/${encodeURIComponent(sid)}.png`,
        url: c.req.url,
      });
    }
  }

  // Default Route: /
  return serveHtmlWithOgMeta(c.req.raw, c.env, {
    title: 'Between Bells — Solana Tokenized Equities · Liquidity-of-Time Premium',
    description:
      'Live empirical market-microstructure monitor measuring the Liquidity-of-Time Premium (TLP), cross-issuer fragmentation, and executable CLMM depth on Solana tokenized U.S. equities when Wall Street is closed.',
    imageUrl: `${origin}/api/v1/og/home.png`,
    url: c.req.url,
  });
});

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    return app.fetch(request, env, ctx);
  },

  async scheduled(
    controller: ScheduledController,
    env: WorkerEnv,
    ctx: ExecutionContext
  ): Promise<void> {
    ctx.waitUntil(
      runCronIngestion(env, controller.scheduledTime).catch((err) => {
        console.error(
          JSON.stringify({
            event: 'cron_unhandled_error',
            error: err instanceof Error ? err.message : String(err),
          })
        );
      })
    );
  },
} satisfies ExportedHandler<WorkerEnv>;
