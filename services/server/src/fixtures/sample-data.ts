/**
 * Sample-data mode (DATA_MODE=fixture).
 *
 * Seeds a local SQLite database with deterministic, synthetic off-hours tape for every pool in
 * config/pools.json so the full app can be run and reviewed without any CoinGecko key or network
 * access. The numbers are generated, not recorded market data, and the UI labels them as sample
 * data. The normal MetricsEngine then derives every strip row, dossier, edition and term-structure
 * bucket from this tape exactly as it does from live CoinGecko data.
 */
import {
  getClosureWindowForCloseDate,
  getMarketRegimeAt,
  type OhlcvCandle,
  type PoolConfig,
  type SwapPrint,
} from '@between-bells/shared';
import type { BetweenBellsDb } from '../db/database.js';
import type { MetricsEngine } from '../workers/metrics-engine.js';

/** Close dates (America/New_York) of the closures the sample archive covers. */
export const SAMPLE_CLOSE_DATES = [
  '2026-11-25', // Thanksgiving mid-week holiday
  '2026-11-27', // Black Friday holiday weekend
  '2026-12-04', // standard weekend
  '2026-12-08', // weeknight overnight
  '2026-12-09', // weeknight overnight
];

export const SAMPLE_SOURCE = 'sample';
const SAMPLE_TX_PREFIX = 'sample-';

/** Rough reference closes so sample prices look like the real instruments. */
const BASE_CLOSE_USD: Record<string, number> = {
  NVDA: 125.5,
  TSLA: 347.9,
  META: 649.2,
  AMZN: 250.0,
  GOOGL: 271.9,
  AAPL: 341.6,
  INTC: 53.3,
  MSTR: 64.3,
  CRCL: 45.8,
  COIN: 100.6,
  HOOD: 69.2,
  SPY: 703.8,
  QQQ: 632.6,
  GLD: 338.3,
};

export function isSampleTxHash(txHash: string): boolean {
  return txHash.startsWith(SAMPLE_TX_PREFIX);
}

/** Small deterministic PRNG (mulberry32) so every run produces the same sample archive. */
function makeRng(seedText: string): () => number {
  let h = 1779033703 ^ seedText.length;
  for (let i = 0; i < seedText.length; i++) {
    h = Math.imul(h ^ seedText.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rng: () => number): number {
  const u = Math.max(rng(), 1e-9);
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

const FIVE_MIN = 300;

export interface SampleSeedResult {
  sessions: number;
  candles: number;
  prints: number;
}

/**
 * Writes the sample archive into `db` (instruments and pools must already be loaded) and computes
 * every session's metrics. Safe to call on an empty database only.
 */
export function seedSampleDatabase(
  db: BetweenBellsDb,
  metrics: MetricsEngine,
  pools: PoolConfig[]
): SampleSeedResult {
  let candleCount = 0;
  let printCount = 0;
  const nowTs = Math.floor(Date.now() / 1000);

  const windows = SAMPLE_CLOSE_DATES.map((d) => getClosureWindowForCloseDate(d)).filter(
    (w) => w.openTs + 4 * 3600 < nowTs
  );

  const tickers = [...new Set(pools.map((p) => p.ticker))];

  for (const win of windows) {
    db.upsertSession(win, 'settled');
    const horizonScale = Math.sqrt(win.durationHours / 17.5);

    for (const ticker of tickers) {
      const rng = makeRng(`${win.sessionId}:${ticker}`);
      const base = BASE_CLOSE_USD[ticker] ?? 100;
      const closeUsd = base * (1 + gaussian(rng) * 0.01);
      const sigmaBps = 45 * horizonScale;
      const openDriftBps = gaussian(rng) * sigmaBps;
      const openUsd = closeUsd * (1 + openDriftBps / 10_000);
      const nextCloseUsd = openUsd * (1 + (gaussian(rng) * 30) / 10_000);

      db.upsertReferencePrice({
        session_id: win.sessionId,
        ticker,
        close_usd: round(closeUsd, 4),
        open_usd: round(openUsd, 4),
        next_close_usd: round(nextCloseUsd, 4),
        volatility_30d_ann: round(0.25 + rng() * 0.45, 4),
        source_provider: SAMPLE_SOURCE,
        captured_at: win.openTs,
      });

      // Shared overshoot that snaps back at the open, plus issuer-specific noise.
      const overshootBps = gaussian(rng) * sigmaBps * 1.2;

      for (const pool of pools.filter((p) => p.ticker === ticker)) {
        const prng = makeRng(`${win.sessionId}:${pool.poolAddress}`);
        const issuerBiasBps = pool.issuer === 'xstocks' ? 0 : gaussian(prng) * 25 * horizonScale;
        const volumePerBar = Math.max(40, (pool.initialVolume24hUsd / 288) * 0.35);

        const candles: OhlcvCandle[] = [];
        const prints: SwapPrint[] = [];
        let prevClose = closeUsd;
        const startTs = win.closeTs - 3600;
        const endTs = win.openTs + 4 * 3600;

        for (let ts = startTs; ts < endTs; ts += FIVE_MIN) {
          let driftBps: number;
          if (ts < win.closeTs) {
            driftBps = gaussian(prng) * 4;
          } else if (ts < win.openTs) {
            const t = (ts - win.closeTs) / (win.openTs - win.closeTs);
            driftBps =
              openDriftBps * t +
              (overshootBps + issuerBiasBps) * Math.sin(Math.PI * t) +
              gaussian(prng) * 8 * horizonScale;
          } else {
            const t = Math.min(1, (ts - win.openTs) / (4 * 3600));
            driftBps = openDriftBps + (gaussian(prng) * 10 + issuerBiasBps * 0.1) * (1 - t * 0.5);
          }
          const close = closeUsd * (1 + driftBps / 10_000);
          const open = prevClose;
          const wick = Math.abs(gaussian(prng)) * 0.0008;
          const high = Math.max(open, close) * (1 + wick);
          const low = Math.min(open, close) * (1 - wick);

          const inDark = ts >= win.darkStartTs && ts < win.darkEndTs;
          const quiet = inDark ? prng() < 0.55 : prng() < 0.15;
          const regular = ts >= win.openTs;
          const volumeUsd = quiet
            ? 0
            : volumePerBar * (regular ? 3 : 1) * Math.exp(gaussian(prng) * 0.6);

          candles.push({
            poolAddress: pool.poolAddress,
            timeframe: '5m',
            ts,
            open: round(open, 6),
            high: round(high, 6),
            low: round(low, 6),
            close: round(close, 6),
            volumeUsd: round(volumeUsd, 2),
          });
          prevClose = close;

          if (volumeUsd > 0 && ts >= win.closeTs && ts < win.openTs) {
            const n = 1 + Math.floor(prng() * 2);
            for (let i = 0; i < n; i++) {
              const px = close * (1 + (gaussian(prng) * 3) / 10_000);
              const vol = volumeUsd / n;
              prints.push({
                txHash: `${SAMPLE_TX_PREFIX}${pool.poolAddress.slice(0, 6)}-${ts}-${i}`,
                poolAddress: pool.poolAddress,
                ts: ts + Math.floor(prng() * FIVE_MIN),
                side: prng() < 0.5 ? 'buy' : 'sell',
                priceUsd: round(px, 6),
                volumeUsd: round(vol, 2),
                tokenAmount: round(vol / px, 6),
                makerAddress: null,
                driftBps: round(((px - closeUsd) / closeUsd) * 10_000, 2),
                source: 'rest_backfill',
              });
            }
          }
        }

        db.upsertOhlcvBatch(candles);
        printCount += db.insertSwapPrintsBatch(prints);
        candleCount += candles.length;

        // Reserve snapshots: weekday baseline during regular hours, then thinner off-hours books.
        const baseReserve = Math.max(5_000, pool.initialReserveUsd);
        for (let d = 1; d <= 5; d++) {
          for (const hourOffset of [1, 3, 5]) {
            const ts = win.closeTs - d * 86_400 - hourOffset * 3600;
            db.insertSnapshot({
              pool_address: pool.poolAddress,
              ts,
              price_usd: round(closeUsd, 4),
              reserve_usd: round(baseReserve * (0.95 + prng() * 0.1), 2),
              volume_24h_usd: pool.initialVolume24hUsd,
              tx_count_5m: null,
              market_regime: getMarketRegimeAt(ts),
            });
          }
        }
        const thinning = 0.7 + prng() * 0.25;
        for (let ts = win.closeTs + 1800; ts < win.openTs; ts += 2 * 3600) {
          db.insertSnapshot({
            pool_address: pool.poolAddress,
            ts,
            price_usd: round(closeUsd, 4),
            reserve_usd: round(baseReserve * thinning * (0.97 + prng() * 0.06), 2),
            volume_24h_usd: pool.initialVolume24hUsd,
            tx_count_5m: null,
            market_regime: getMarketRegimeAt(ts),
          });
        }
      }
    }

    metrics.recomputeSession(win.sessionId);
  }

  return { sessions: windows.length, candles: candleCount, prints: printCount };
}

function round(v: number, dp: number): number {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
}
