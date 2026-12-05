import fs from 'node:fs';
import {
  getClosureWindowForCloseDate,
  getMarketClockState,
  getPreviousTradingDay,
  type PoolsConfigFile,
} from '@between-bells/shared';
import { CoinGeckoRestClient } from '../src/coingecko/rest-client.js';
import { loadConfig } from '../src/config.js';
import { BetweenBellsDb } from '../src/db/database.js';
import { EquityAnchorService } from '../src/equity/equity-anchor.js';
import { GapBackfiller } from '../src/workers/backfiller.js';
import { MetricsEngine } from '../src/workers/metrics-engine.js';
import { SnapshotPoller } from '../src/workers/poller.js';

async function run(): Promise<void> {
  const config = loadConfig();
  if (!config.coingeckoApiKey) {
    throw new Error('COINGECKO_PRO_API_KEY is required in .env');
  }

  const db = new BetweenBellsDb(config.databasePath);

  // Seed instruments & pools from config/pools.json if present
  if (fs.existsSync(config.poolsConfigPath)) {
    const parsed = JSON.parse(fs.readFileSync(config.poolsConfigPath, 'utf8')) as PoolsConfigFile;
    for (const inst of parsed.instruments) db.upsertInstrument(inst);
    for (const pool of parsed.pools) db.upsertPool(pool);
    db.deactivatePoolsNotIn(parsed.pools.map((p) => p.poolAddress));
  }

  const pools = db.getActivePools();
  const instruments = db.getInstruments();
  if (pools.length === 0) {
    throw new Error('No active pools in database. Run `pnpm discover` first.');
  }

  const cg = new CoinGeckoRestClient(config, db);
  const equity = new EquityAnchorService(config);
  const backfiller = new GapBackfiller(db, cg);
  const metrics = new MetricsEngine(db);
  const poller = new SnapshotPoller({ db, cg, intervalMs: config.snapshotIntervalMs });

  const nowTs = Math.floor(Date.now() / 1000);
  const clock = getMarketClockState(nowTs);

  // Build real historical session windows going back from current closure through Black Friday weekend (Nov 27 -> Nov 30)
  // Plus check Nov 20 -> Nov 23 weekend!
  const closeDates: string[] = [];
  const startCloseDate = clock.activeClosure?.closeDate ?? clock.lastCompletedClosure.closeDate;
  let cursor = startCloseDate;
  // Walk back 7 trading sessions (covers active closure + this week's overnights + Nov 27 Black Friday Wknd + Nov 25 Thanksgiving)
  for (let i = 0; i < 6; i++) {
    closeDates.push(cursor);
    cursor = getPreviousTradingDay(cursor);
  }
  // Ensure Black Friday Weekend (2026-11-27 -> 2026-11-30) is definitely included
  if (!closeDates.includes('2026-11-27')) {
    closeDates.push('2026-11-27');
  }

  const windows = closeDates
    .map((d) => getClosureWindowForCloseDate(d))
    .sort((a, b) => a.closeTs - b.closeTs);

  const earliestTs = windows[0].closeTs - 3600;
  const latestTs = nowTs;

  console.log(`[backfill] Target sessions (${windows.length}):`);
  for (const w of windows) {
    console.log(
      `  - ${w.sessionId} (${w.label}) | ${w.durationHours}h | ${w.closeDate} -> ${w.openDate}`
    );
  }

  // 1. Fetch live pool snapshot right now so every pool has current reserve_usd & price_usd
  console.log('\n[backfill] Step 1: Capturing live /pools/multi snapshot...');
  const snapCount = await poller.pollOnce();
  console.log(`[backfill] Captured ${snapCount} live pool snapshots.`);

  // 2. Fetch Wall Street reference close/open + 30d realized vol for every ticker & session
  console.log('\n[backfill] Step 2: Fetching official NYSE/Nasdaq anchors via Yahoo Finance...');
  for (const inst of instruments) {
    // Warm cache once per ticker
    try {
      await equity.fetchDailyBars(inst.ticker, true);
    } catch (err) {
      console.warn(
        `[backfill] Failed Yahoo fetch for ${inst.ticker}:`,
        err instanceof Error ? err.message : err
      );
      continue;
    }
    for (const w of windows) {
      const anchor = await equity.getAnchorForSession(inst.ticker, w.closeDate, w.openDate, false);
      if (!anchor) continue;
      const status = nowTs >= w.openTs && anchor.openUsd !== null ? 'settled' : 'live';
      db.upsertSession(w, status);
      db.upsertReferencePrice({
        session_id: w.sessionId,
        ticker: inst.ticker,
        close_usd: anchor.closeUsd,
        open_usd: anchor.openUsd,
        next_close_usd: anchor.nextCloseUsd,
        volatility_30d_ann: anchor.volatility30dAnn,
        source_provider: anchor.sourceProvider,
        captured_at: nowTs,
      });
      db.updateInstrumentVolatility(inst.ticker, anchor.volatility30dAnn);
    }
    console.log(`  Anchored ${inst.ticker}`);
  }

  // 3. Backfill 5-minute OHLCV candles from earliestTs -> nowTs across all 23 pools
  console.log(
    `\n[backfill] Step 3: Backfilling 5m OHLCV across ${pools.length} Solana pools (${new Date(earliestTs * 1000).toISOString()} -> now)...`
  );
  let totalCandles = 0;
  for (const pool of pools) {
    try {
      const n = await backfiller.backfillPoolOhlcv(pool, earliestTs, latestTs, 5);
      totalCandles += n;
      console.log(
        `  ${pool.ticker.padEnd(5)} ${pool.issuer.padEnd(9)} (${pool.token_symbol.padEnd(6)}): ${n} 5m candles`
      );
    } catch (err) {
      console.warn(
        `  [warn] OHLCV failed for ${pool.token_symbol}:`,
        err instanceof Error ? err.message : err
      );
    }
  }
  console.log(`[backfill] Total 5m candles stored: ${totalCandles.toLocaleString()}`);

  // 4. Backfill recent trades (up to 300/pool) so Print Tape & empirical trade impact are populated immediately
  console.log(
    `\n[backfill] Step 4: Backfilling recent swap prints across ${pools.length} pools...`
  );
  const activeSessionId = clock.activeClosure?.sessionId ?? windows[windows.length - 1].sessionId;
  const activeRefs = new Map(
    db.getReferencePrices(activeSessionId).map((r) => [r.ticker, r.close_usd])
  );
  let totalPrints = 0;
  for (const pool of pools) {
    try {
      const n = await backfiller.backfillPoolTrades(pool, activeRefs.get(pool.ticker) ?? null);
      totalPrints += n;
    } catch (err) {
      console.warn(
        `  [warn] Trades failed for ${pool.token_symbol}:`,
        err instanceof Error ? err.message : err
      );
    }
  }
  console.log(`[backfill] Total swap prints stored: ${totalPrints.toLocaleString()}`);

  // 5. Recompute empirical metrics and editorial dispatches for every session
  console.log('\n[backfill] Step 5: Computing empirical TLP metrics & verdicts...');
  for (const w of windows) {
    const rows = metrics.recomputeSession(w.sessionId);
    const summary = metrics.getSessionSummary(w.sessionId);
    console.log(
      `  ${w.sessionId} [${summary?.status}] ${w.label}: ${rows.length} tickers | vol=$${summary?.aggregateVolumeUsd.toLocaleString()} | meanTLP=${summary?.meanRealizedTlpBps ?? 'live'} bps | peakSplit=${summary?.peakDispersionBps ?? 'n/a'} bps`
    );
    if (summary?.editorialHeadline) {
      console.log(`    Headline: "${summary.editorialHeadline}"`);
    }
  }

  const telemetry = db.getTelemetryToday();
  console.log(
    `\n[backfill] Complete! Today's API telemetry: ${telemetry.restCalls} REST calls, ~${telemetry.estimatedCredits} credits used.`
  );
  db.close();
}

run().catch((err) => {
  console.error('[backfill] Fatal error:', err);
  process.exit(1);
});
