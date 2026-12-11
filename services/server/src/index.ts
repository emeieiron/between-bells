import fs from 'node:fs';
import type { PoolsConfigFile } from '@between-bells/shared';
import { serve } from '@hono/node-server';
import { createApiApp } from './api/server.js';
import { SseHub } from './api/sse-hub.js';
import { CoinGeckoRestClient } from './coingecko/rest-client.js';
import { CoinGeckoWsIngestor } from './coingecko/ws-ingestor.js';
import { loadConfig } from './config.js';
import { BetweenBellsDb } from './db/database.js';
import { EquityAnchorService } from './equity/equity-anchor.js';
import { seedSampleDatabase } from './fixtures/sample-data.js';
import { GapBackfiller } from './workers/backfiller.js';
import { MetricsEngine } from './workers/metrics-engine.js';
import { SnapshotPoller } from './workers/poller.js';
import { SessionManager } from './workers/session-manager.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const db = new BetweenBellsDb(config.databasePath);

  // Ensure DB is hydrated from config/pools.json on boot
  let poolsConfig: PoolsConfigFile | null = null;
  if (fs.existsSync(config.poolsConfigPath)) {
    const parsed = JSON.parse(fs.readFileSync(config.poolsConfigPath, 'utf8')) as PoolsConfigFile;
    poolsConfig = parsed;
    for (const inst of parsed.instruments) db.upsertInstrument(inst);
    for (const pool of parsed.pools) db.upsertPool(pool);
    db.deactivatePoolsNotIn(parsed.pools.map((p) => p.poolAddress));
  }

  const pools = db.getActivePools();
  console.log(
    `[between-bells] Loaded ${pools.length} active Solana pools from SQLite (${config.databasePath})`
  );

  const cg = new CoinGeckoRestClient(config, db);
  const equity = new EquityAnchorService(config);
  const backfiller = new GapBackfiller(db, cg);
  const sseHub = new SseHub();

  let sessionManager!: SessionManager;
  const wsIngestor = new CoinGeckoWsIngestor(config, db, {
    onEvent: (ev) => sseHub.broadcast(ev),
    onReconnect: (disconnectedAtTs) => {
      const now = Math.floor(Date.now() / 1000);
      console.log(
        `[between-bells] WS reconnected — healing gap from ${disconnectedAtTs} to ${now}`
      );
      void (async () => {
        for (const pool of db.getActivePools()) {
          try {
            await backfiller.backfillPoolOhlcv(pool, disconnectedAtTs - 600, now, 1);
            await backfiller.backfillPoolTrades(pool, sessionManager.getRefCloseUsd(pool.ticker));
          } catch {}
        }
      })();
    },
    getRefCloseUsd: (ticker) => sessionManager.getRefCloseUsd(ticker),
  });

  const metrics = new MetricsEngine(db, (poolAddr) => wsIngestor.liveQuotes.get(poolAddr));
  sessionManager = new SessionManager({ db, equity, backfiller, metrics });

  if (config.dataMode === 'fixture') {
    if (db.getSessions().length === 0 && poolsConfig) {
      const seeded = seedSampleDatabase(
        db,
        metrics,
        poolsConfig.pools.filter((p) => p.enabled)
      );
      console.log(
        `[between-bells] Sample-data mode: generated ${seeded.sessions} sessions, ${seeded.candles} candles and ${seeded.prints} swap prints (synthetic, no API key used)`
      );
    } else {
      console.log('[between-bells] Sample-data mode: using the existing sample database');
    }
  }

  const poller = new SnapshotPoller({
    db,
    cg,
    intervalMs: config.snapshotIntervalMs,
    onEvent: (ev) => sseHub.broadcast(ev),
    getRefCloseUsd: (ticker) => sessionManager.getRefCloseUsd(ticker),
  });

  sseHub.start();
  if (config.dataMode === 'live') {
    sessionManager.start();
  }
  if (config.enablePoller) {
    poller.start();
  }
  if (config.enableWs) {
    wsIngestor.start(pools);
  }

  const app = createApiApp({ config, db, wsIngestor, metrics, sseHub });

  const server = serve(
    {
      fetch: app.fetch,
      port: config.port,
    },
    (info) => {
      console.log(`[between-bells] HTTP & SSE server listening on http://localhost:${info.port}`);
    }
  );

  const shutdown = () => {
    console.log('\n[between-bells] Shutting down cleanly...');
    wsIngestor.stop();
    poller.stop();
    sessionManager.stop();
    sseHub.stop();
    server.close();
    db.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[between-bells] Fatal startup error:', err);
  process.exit(1);
});
