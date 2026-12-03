import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '../../..');

// Load root .env if present
const envPath = path.join(REPO_ROOT, '.env');
if (fs.existsSync(envPath)) {
  dotenv.config({ path: envPath });
}

export interface ServerConfig {
  nodeEnv: string;
  port: number;
  databasePath: string;
  poolsConfigPath: string;
  webDistPath: string;
  coingeckoTier: 'pro' | 'demo';
  coingeckoApiKey: string;
  coingeckoRestBase: string;
  coingeckoWsUrl: string;
  equityProvider: 'yahoo' | 'alpaca';
  alpacaApiKey: string;
  alpacaApiSecret: string;
  snapshotIntervalMs: number;
  dailyCreditWarnThreshold: number;
  enableWs: boolean;
  enablePoller: boolean;
  dataMode: 'live' | 'fixture';
}

export function loadConfig(): ServerConfig {
  const tier = (process.env.COINGECKO_API_TIER === 'demo' ? 'demo' : 'pro') as 'pro' | 'demo';
  const apiKey =
    tier === 'pro'
      ? process.env.COINGECKO_PRO_API_KEY ?? ''
      : process.env.COINGECKO_DEMO_API_KEY ?? '';

  const dbPathRaw = process.env.DATABASE_PATH ?? './data/between-bells.sqlite';
  const databasePath = path.isAbsolute(dbPathRaw)
    ? dbPathRaw
    : path.resolve(REPO_ROOT, dbPathRaw);

  return {
    nodeEnv: process.env.NODE_ENV ?? 'development',
    port: Number(process.env.PORT ?? 3000),
    databasePath,
    poolsConfigPath: path.join(REPO_ROOT, 'config', 'pools.json'),
    webDistPath: path.join(REPO_ROOT, 'apps', 'web', 'dist'),
    coingeckoTier: tier,
    coingeckoApiKey: apiKey,
    coingeckoRestBase:
      tier === 'pro'
        ? 'https://pro-api.coingecko.com/api/v3'
        : 'https://api.coingecko.com/api/v3',
    coingeckoWsUrl: 'wss://stream.coingecko.com/v1',
    equityProvider: process.env.EQUITY_PROVIDER === 'alpaca' ? 'alpaca' : 'yahoo',
    alpacaApiKey: process.env.ALPACA_API_KEY ?? '',
    alpacaApiSecret: process.env.ALPACA_API_SECRET ?? '',
    snapshotIntervalMs: Number(process.env.SNAPSHOT_INTERVAL_MS ?? (tier === 'demo' ? 120_000 : 60_000)),
    dailyCreditWarnThreshold: Number(process.env.DAILY_CREDIT_WARN_THRESHOLD ?? 25_000),
    enableWs: process.env.ENABLE_WS !== 'false' && tier === 'pro',
    enablePoller: process.env.ENABLE_POLLER !== 'false',
    dataMode: process.env.DATA_MODE === 'fixture' ? 'fixture' : 'live',
  };
}
