CREATE TABLE IF NOT EXISTS instruments (
  ticker TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  exchange TEXT NOT NULL,
  category TEXT NOT NULL,
  volatility_30d_ann REAL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS pools (
  pool_address TEXT PRIMARY KEY,
  ticker TEXT NOT NULL REFERENCES instruments(ticker),
  issuer TEXT NOT NULL,
  token_symbol TEXT NOT NULL,
  coingecko_coin_id TEXT,
  mint_address TEXT NOT NULL,
  quote_symbol TEXT NOT NULL,
  dex_id TEXT NOT NULL,
  is_base_target INTEGER NOT NULL DEFAULT 1,
  pool_fee_bps REAL NOT NULL DEFAULT 25,
  top10_holder_pct REAL,
  holder_count INTEGER,
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  session_type TEXT NOT NULL,
  label TEXT NOT NULL,
  close_date TEXT NOT NULL,
  open_date TEXT NOT NULL,
  close_ts INTEGER NOT NULL,
  open_ts INTEGER NOT NULL,
  dark_start_ts INTEGER NOT NULL,
  dark_end_ts INTEGER NOT NULL,
  duration_hours REAL NOT NULL,
  status TEXT NOT NULL,
  editorial_headline TEXT,
  editorial_summary TEXT
);

CREATE TABLE IF NOT EXISTS reference_prices (
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  ticker TEXT NOT NULL REFERENCES instruments(ticker),
  close_usd REAL NOT NULL,
  open_usd REAL,
  next_close_usd REAL,
  volatility_30d_ann REAL NOT NULL,
  source_provider TEXT NOT NULL,
  captured_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, ticker)
);

CREATE TABLE IF NOT EXISTS pool_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pool_address TEXT NOT NULL REFERENCES pools(pool_address),
  ts INTEGER NOT NULL,
  price_usd REAL NOT NULL,
  reserve_usd REAL NOT NULL,
  volume_24h_usd REAL,
  tx_count_5m INTEGER,
  market_regime TEXT NOT NULL,
  UNIQUE(pool_address, ts)
);
CREATE INDEX IF NOT EXISTS idx_snapshots_pool_ts ON pool_snapshots(pool_address, ts);
CREATE INDEX IF NOT EXISTS idx_snapshots_regime ON pool_snapshots(pool_address, market_regime, ts);

CREATE TABLE IF NOT EXISTS ohlcv_candles (
  pool_address TEXT NOT NULL REFERENCES pools(pool_address),
  timeframe TEXT NOT NULL,
  ts INTEGER NOT NULL,
  open REAL NOT NULL,
  high REAL NOT NULL,
  low REAL NOT NULL,
  close REAL NOT NULL,
  volume_usd REAL NOT NULL,
  PRIMARY KEY (pool_address, timeframe, ts)
);
CREATE INDEX IF NOT EXISTS idx_ohlcv_pool_tf_ts ON ohlcv_candles(pool_address, timeframe, ts);

CREATE TABLE IF NOT EXISTS swap_prints (
  tx_hash TEXT NOT NULL,
  pool_address TEXT NOT NULL REFERENCES pools(pool_address),
  ts INTEGER NOT NULL,
  side TEXT NOT NULL,
  price_usd REAL NOT NULL,
  volume_usd REAL NOT NULL,
  token_amount REAL,
  maker_address TEXT,
  drift_bps REAL,
  source TEXT NOT NULL,
  PRIMARY KEY (tx_hash, pool_address, ts)
);
CREATE INDEX IF NOT EXISTS idx_prints_pool_ts ON swap_prints(pool_address, ts DESC);
CREATE INDEX IF NOT EXISTS idx_prints_ts ON swap_prints(ts DESC);

CREATE TABLE IF NOT EXISTS session_metrics (
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  ticker TEXT NOT NULL REFERENCES instruments(ticker),
  strip_json TEXT NOT NULL,
  realized_tlp_bps REAL,
  discovery_share_pct REAL,
  peak_dispersion_bps REAL,
  total_volume_usd REAL NOT NULL DEFAULT 0,
  fragility_ratio REAL,
  verdict TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, ticker)
);

CREATE TABLE IF NOT EXISTS api_telemetry (
  date_utc TEXT NOT NULL,
  source TEXT NOT NULL,
  calls_or_msgs INTEGER NOT NULL DEFAULT 0,
  estimated_credits REAL NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (date_utc, source)
);
