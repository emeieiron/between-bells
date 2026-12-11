/**
 * Rebuilds the sample-data database (data/sample.sqlite by default) from scratch.
 * Usage: pnpm sample   (no API key or network needed)
 */
import fs from 'node:fs';
import type { PoolsConfigFile } from '@between-bells/shared';
import { loadConfig } from '../src/config.js';
import { BetweenBellsDb } from '../src/db/database.js';
import { seedSampleDatabase } from '../src/fixtures/sample-data.js';
import { MetricsEngine } from '../src/workers/metrics-engine.js';

process.env.DATA_MODE = 'fixture';
const config = loadConfig();

for (const suffix of ['', '-wal', '-shm']) {
  const file = `${config.databasePath}${suffix}`;
  if (fs.existsSync(file)) fs.rmSync(file);
}

const parsed = JSON.parse(fs.readFileSync(config.poolsConfigPath, 'utf8')) as PoolsConfigFile;
const db = new BetweenBellsDb(config.databasePath);
for (const inst of parsed.instruments) db.upsertInstrument(inst);
for (const pool of parsed.pools) db.upsertPool(pool);

const metrics = new MetricsEngine(db);
const result = seedSampleDatabase(
  db,
  metrics,
  parsed.pools.filter((p) => p.enabled)
);
db.close();

console.log(
  `[sample] Wrote ${result.sessions} sessions, ${result.candles} candles and ${result.prints} swap prints to ${config.databasePath}`
);
console.log('[sample] Start the app on it with: pnpm dev:sample');
