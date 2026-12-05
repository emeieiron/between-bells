import assert from 'node:assert/strict';
import { CoinGeckoRestClient } from '../src/coingecko/rest-client.js';
import { CoinGeckoWsIngestor } from '../src/coingecko/ws-ingestor.js';
import { loadConfig } from '../src/config.js';
import { BetweenBellsDb } from '../src/db/database.js';
import { EquityAnchorService } from '../src/equity/equity-anchor.js';
import { GapBackfiller } from '../src/workers/backfiller.js';
import { SnapshotPoller } from '../src/workers/poller.js';

async function run(): Promise<void> {
  const config = loadConfig();
  const db = new BetweenBellsDb(config.databasePath);
  const pools = db.getActivePools();
  assert(pools.length >= 8, `Expected >= 8 active pools, got ${pools.length}`);

  const cg = new CoinGeckoRestClient(config, db);
  const equity = new EquityAnchorService(config);
  const poller = new SnapshotPoller({ db, cg, intervalMs: 60_000 });
  const backfiller = new GapBackfiller(db, cg);

  console.log('1. Testing CoinGecko /ping & /pools/multi snapshot poll...');
  const ping = await cg.ping();
  assert(Boolean(ping.gecko_says), 'CoinGecko ping failed');
  const polled = await poller.pollOnce();
  assert(polled >= 8, `Expected >= 8 pool snapshots inserted, got ${polled}`);
  const sampleSnap = db.getLatestSnapshot(pools[0].pool_address);
  assert(
    sampleSnap && sampleSnap.price_usd > 0 && sampleSnap.reserve_usd > 0,
    'Snapshot values invalid'
  );
  console.log(
    `   PASS: Polled ${polled} pools; sample ${pools[0].token_symbol} = $${sampleSnap.price_usd.toFixed(2)} (res $${Math.round(sampleSnap.reserve_usd).toLocaleString()})`
  );

  console.log('2. Testing 5m OHLCV backfill for 1 pool over past 24h...');
  const now = Math.floor(Date.now() / 1000);
  const candles = await backfiller.backfillPoolOhlcv(pools[0], now - 86_400, now, 1);
  assert(candles >= 50, `Expected >= 50 5m candles in 24h, got ${candles}`);
  console.log(`   PASS: Backfilled ${candles} 5m candles for ${pools[0].token_symbol}`);

  console.log('3. Testing EquityAnchorService (Yahoo Finance 30d history + sigma_ann)...');
  const anchor = await equity.getAnchorForSession('TSLA', '2026-12-02', '2026-12-03', true);
  assert(anchor && anchor.closeUsd > 50, 'TSLA close price invalid');
  assert(
    anchor.volatility30dAnn >= 0.1 && anchor.volatility30dAnn <= 1.8,
    `Unexpected TSLA vol: ${anchor.volatility30dAnn}`
  );
  console.log(
    `   PASS: TSLA close=$${anchor.closeUsd.toFixed(2)}, 30d sigma=${(anchor.volatility30dAnn * 100).toFixed(1)}%`
  );

  console.log('4. Testing CoinGecko WebSocket ingestor + forced disconnect auto-reconnect...');
  let eventsSeen = 0;
  let reconnected = false;
  const wsIngestor = new CoinGeckoWsIngestor(config, db, {
    onEvent: () => {
      eventsSeen += 1;
    },
    onReconnect: () => {
      reconnected = true;
    },
    getRefCloseUsd: () => anchor.closeUsd,
  });

  wsIngestor.start(pools.slice(0, 6));
  await new Promise<void>((resolve, reject) => {
    const t0 = Date.now();
    const check = setInterval(() => {
      if (wsIngestor.connected && (eventsSeen > 0 || Date.now() - t0 > 6000)) {
        clearInterval(check);
        resolve();
      } else if (Date.now() - t0 > 15_000) {
        clearInterval(check);
        reject(new Error('WS failed to connect within 15s'));
      }
    }, 250);
  });
  console.log(`   PASS: WS connected and subscribed (live events received so far: ${eventsSeen})`);

  // Force drop internal socket to verify automatic reconnect
  const internalWs = (wsIngestor as unknown as { ws: { terminate: () => void } | null }).ws;
  assert(internalWs, 'Internal WS instance missing');
  internalWs.terminate();

  await new Promise<void>((resolve, reject) => {
    const t0 = Date.now();
    const check = setInterval(() => {
      if (reconnected && wsIngestor.connected) {
        clearInterval(check);
        resolve();
      } else if (Date.now() - t0 > 12_000) {
        clearInterval(check);
        reject(new Error('WS did not auto-reconnect within 12s'));
      }
    }, 250);
  });
  console.log('   PASS: WS auto-reconnected cleanly after forced drop');

  wsIngestor.stop();
  db.close();
  console.log('\nALL SMOKE TESTS PASSED.');
}

run().catch((err) => {
  console.error('\nSMOKE TEST FAILED:', err);
  process.exit(1);
});
