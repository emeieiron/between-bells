-- Migration 0002: D1 performance indexes, daily baselines, Jupiter executable depth,
-- macro/extended-hours benchmarks, and automated RSS editorial digests.

-- 1. Drop redundant indexes that duplicate UNIQUE / PRIMARY KEY constraints
DROP INDEX IF EXISTS idx_snapshots_pool_ts;
DROP INDEX IF EXISTS idx_ohlcv_pool_tf_ts;

-- 2. Add optimal query & covering indexes eliminating full-table scans
CREATE INDEX IF NOT EXISTS idx_snapshots_ts ON pool_snapshots(ts);
CREATE INDEX IF NOT EXISTS idx_snapshots_regime_ts
  ON pool_snapshots(market_regime, ts, pool_address, reserve_usd);
CREATE INDEX IF NOT EXISTS idx_ohlcv_tf_ts ON ohlcv_candles(timeframe, ts);
CREATE INDEX IF NOT EXISTS idx_ohlcv_ts ON ohlcv_candles(ts);
CREATE INDEX IF NOT EXISTS idx_metrics_ticker ON session_metrics(ticker, session_id);

-- 3. Precomputed daily REGULAR_HOURS baselines (eliminates 125k-row median scans)
CREATE TABLE IF NOT EXISTS pool_baselines (
  pool_address TEXT NOT NULL REFERENCES pools(pool_address),
  as_of_date TEXT NOT NULL,
  weekday_median_reserve_usd REAL,
  weekday_median_rt10k_bps REAL,
  sample_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (pool_address, as_of_date)
);
CREATE INDEX IF NOT EXISTS idx_baselines_date ON pool_baselines(as_of_date DESC);

-- 4. Live Jupiter /quote executable depth snapshots (true CLMM spread & impact)
CREATE TABLE IF NOT EXISTS jupiter_depth_snapshots (
  pool_address TEXT NOT NULL REFERENCES pools(pool_address),
  ts INTEGER NOT NULL,
  round_trip_1k_bps REAL NOT NULL,
  round_trip_10k_bps REAL NOT NULL,
  buy_impact_10k_bps REAL,
  buy_impact_25k_bps REAL,
  market_regime TEXT NOT NULL,
  PRIMARY KEY (pool_address, ts)
);
CREATE INDEX IF NOT EXISTS idx_jup_ts ON jupiter_depth_snapshots(ts DESC);
CREATE INDEX IF NOT EXISTS idx_jup_regime_ts ON jupiter_depth_snapshots(market_regime, ts);

-- 5. 5-minute macro & extended-hours equity benchmark bars (BTC-USD, ES=F, NQ=F, GC=F, equities)
CREATE TABLE IF NOT EXISTS benchmark_candles (
  symbol TEXT NOT NULL,
  ts INTEGER NOT NULL,
  close REAL NOT NULL,
  PRIMARY KEY (symbol, ts)
);
CREATE INDEX IF NOT EXISTS idx_bench_ts ON benchmark_candles(ts DESC);

-- 6. Automated editorial digests for RSS (/rss.xml): 09:35 ET Settlement & Sun 18:00 ET Pre-Futures
CREATE TABLE IF NOT EXISTS editorial_digests (
  digest_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  session_id TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  link_path TEXT NOT NULL,
  pub_ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_digests_pub ON editorial_digests(pub_ts DESC);
