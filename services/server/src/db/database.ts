import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  ClosureWindow,
  InstrumentConfig,
  OhlcvCandle,
  PoolConfig,
  SessionStatus,
  StripRow,
  SwapPrint,
} from '@between-bells/shared';

export interface DbInstrument {
  ticker: string;
  name: string;
  exchange: string;
  category: string;
  volatility_30d_ann: number | null;
  updated_at: number;
}

export interface DbPool {
  pool_address: string;
  ticker: string;
  issuer: string;
  token_symbol: string;
  coingecko_coin_id: string | null;
  mint_address: string;
  quote_symbol: string;
  dex_id: string;
  is_base_target: number;
  pool_fee_bps: number;
  top10_holder_pct: number | null;
  holder_count: number | null;
  is_active: number;
}

export interface DbSession {
  session_id: string;
  session_type: string;
  label: string;
  close_date: string;
  open_date: string;
  close_ts: number;
  open_ts: number;
  dark_start_ts: number;
  dark_end_ts: number;
  duration_hours: number;
  status: string;
  editorial_headline: string | null;
  editorial_summary: string | null;
}

export interface DbReferencePrice {
  session_id: string;
  ticker: string;
  close_usd: number;
  open_usd: number | null;
  next_close_usd: number | null;
  volatility_30d_ann: number;
  source_provider: string;
  captured_at: number;
}

export interface DbPoolSnapshot {
  pool_address: string;
  ts: number;
  price_usd: number;
  reserve_usd: number;
  volume_24h_usd: number | null;
  tx_count_5m: number | null;
  market_regime: string;
}

export class BetweenBellsDb {
  public readonly db: DatabaseSync;

  constructor(dbPath: string) {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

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
    `);
  }

  public close(): void {
    this.db.close();
  }

  public upsertInstrument(inst: InstrumentConfig, volatility30dAnn?: number | null): void {
    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare(
        `INSERT INTO instruments (ticker, name, exchange, category, volatility_30d_ann, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(ticker) DO UPDATE SET
           name = excluded.name,
           exchange = excluded.exchange,
           category = excluded.category,
           volatility_30d_ann = COALESCE(excluded.volatility_30d_ann, instruments.volatility_30d_ann),
           updated_at = excluded.updated_at`
      )
      .run(inst.ticker, inst.name, inst.exchange, inst.category, volatility30dAnn ?? null, now);
  }

  public updateInstrumentVolatility(ticker: string, volatility30dAnn: number): void {
    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare(`UPDATE instruments SET volatility_30d_ann = ?, updated_at = ? WHERE ticker = ?`)
      .run(volatility30dAnn, now, ticker);
  }

  public upsertPool(pool: PoolConfig): void {
    this.db
      .prepare(
        `INSERT INTO pools (
           pool_address, ticker, issuer, token_symbol, coingecko_coin_id,
           mint_address, quote_symbol, dex_id, is_base_target, pool_fee_bps,
           top10_holder_pct, holder_count, is_active
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(pool_address) DO UPDATE SET
           ticker = excluded.ticker,
           issuer = excluded.issuer,
           token_symbol = excluded.token_symbol,
           coingecko_coin_id = excluded.coingecko_coin_id,
           mint_address = excluded.mint_address,
           quote_symbol = excluded.quote_symbol,
           dex_id = excluded.dex_id,
           is_base_target = excluded.is_base_target,
           pool_fee_bps = excluded.pool_fee_bps,
           top10_holder_pct = COALESCE(excluded.top10_holder_pct, pools.top10_holder_pct),
           holder_count = COALESCE(excluded.holder_count, pools.holder_count),
           is_active = excluded.is_active`
      )
      .run(
        pool.poolAddress,
        pool.ticker,
        pool.issuer,
        pool.tokenSymbol,
        pool.coingeckoCoinId,
        pool.mintAddress,
        pool.quoteSymbol,
        pool.dexId,
        pool.isBaseTarget ? 1 : 0,
        pool.poolFeeBps,
        pool.top10HolderPct,
        pool.holderCount,
        pool.enabled ? 1 : 0
      );
  }

  public deactivatePoolsNotIn(activeAddresses: string[]): void {
    if (activeAddresses.length === 0) return;
    const placeholders = activeAddresses.map(() => '?').join(',');
    this.db
      .prepare(`UPDATE pools SET is_active = 0 WHERE pool_address NOT IN (${placeholders})`)
      .run(...activeAddresses);
  }

  public getInstruments(): DbInstrument[] {
    return this.db
      .prepare(`SELECT * FROM instruments ORDER BY ticker ASC`)
      .all() as unknown as DbInstrument[];
  }

  public getActivePools(): DbPool[] {
    return this.db
      .prepare(`SELECT * FROM pools WHERE is_active = 1 ORDER BY ticker ASC, issuer ASC`)
      .all() as unknown as DbPool[];
  }

  public getPoolsByTicker(ticker: string): DbPool[] {
    return this.db
      .prepare(`SELECT * FROM pools WHERE ticker = ? AND is_active = 1 ORDER BY issuer ASC`)
      .all(ticker) as unknown as DbPool[];
  }

  public upsertSession(
    win: ClosureWindow,
    status: SessionStatus,
    editorialHeadline?: string | null,
    editorialSummary?: string | null
  ): void {
    this.db
      .prepare(
        `INSERT INTO sessions (
           session_id, session_type, label, close_date, open_date,
           close_ts, open_ts, dark_start_ts, dark_end_ts, duration_hours,
           status, editorial_headline, editorial_summary
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           session_type = excluded.session_type,
           label = excluded.label,
           close_date = excluded.close_date,
           open_date = excluded.open_date,
           close_ts = excluded.close_ts,
           open_ts = excluded.open_ts,
           dark_start_ts = excluded.dark_start_ts,
           dark_end_ts = excluded.dark_end_ts,
           duration_hours = excluded.duration_hours,
           status = excluded.status,
           editorial_headline = COALESCE(excluded.editorial_headline, sessions.editorial_headline),
           editorial_summary = COALESCE(excluded.editorial_summary, sessions.editorial_summary)`
      )
      .run(
        win.sessionId,
        win.sessionType,
        win.label,
        win.closeDate,
        win.openDate,
        win.closeTs,
        win.openTs,
        win.darkStartTs,
        win.darkEndTs,
        win.durationHours,
        status,
        editorialHeadline ?? null,
        editorialSummary ?? null
      );
  }

  public updateSessionEditorial(sessionId: string, headline: string, summary: string): void {
    this.db
      .prepare(
        `UPDATE sessions SET editorial_headline = ?, editorial_summary = ? WHERE session_id = ?`
      )
      .run(headline, summary, sessionId);
  }

  public getSessions(): DbSession[] {
    return this.db
      .prepare(`SELECT * FROM sessions ORDER BY close_ts DESC`)
      .all() as unknown as DbSession[];
  }

  public getSession(sessionId: string): DbSession | undefined {
    return this.db
      .prepare(`SELECT * FROM sessions WHERE session_id = ?`)
      .get(sessionId) as unknown as DbSession | undefined;
  }

  public upsertReferencePrice(ref: DbReferencePrice): void {
    this.db
      .prepare(
        `INSERT INTO reference_prices (
           session_id, ticker, close_usd, open_usd, next_close_usd,
           volatility_30d_ann, source_provider, captured_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, ticker) DO UPDATE SET
           close_usd = excluded.close_usd,
           open_usd = COALESCE(excluded.open_usd, reference_prices.open_usd),
           next_close_usd = COALESCE(excluded.next_close_usd, reference_prices.next_close_usd),
           volatility_30d_ann = excluded.volatility_30d_ann,
           source_provider = excluded.source_provider,
           captured_at = excluded.captured_at`
      )
      .run(
        ref.session_id,
        ref.ticker,
        ref.close_usd,
        ref.open_usd,
        ref.next_close_usd,
        ref.volatility_30d_ann,
        ref.source_provider,
        ref.captured_at
      );
  }

  public getReferencePrices(sessionId: string): DbReferencePrice[] {
    return this.db
      .prepare(`SELECT * FROM reference_prices WHERE session_id = ?`)
      .all(sessionId) as unknown as DbReferencePrice[];
  }

  public getReferencePrice(sessionId: string, ticker: string): DbReferencePrice | undefined {
    return this.db
      .prepare(`SELECT * FROM reference_prices WHERE session_id = ? AND ticker = ?`)
      .get(sessionId, ticker) as unknown as DbReferencePrice | undefined;
  }

  public insertSnapshot(snap: DbPoolSnapshot): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO pool_snapshots (
           pool_address, ts, price_usd, reserve_usd, volume_24h_usd, tx_count_5m, market_regime
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        snap.pool_address,
        snap.ts,
        snap.price_usd,
        snap.reserve_usd,
        snap.volume_24h_usd,
        snap.tx_count_5m,
        snap.market_regime
      );
  }

  public getLatestSnapshot(poolAddress: string): DbPoolSnapshot | undefined {
    return this.db
      .prepare(
        `SELECT pool_address, ts, price_usd, reserve_usd, volume_24h_usd, tx_count_5m, market_regime
         FROM pool_snapshots WHERE pool_address = ? ORDER BY ts DESC LIMIT 1`
      )
      .get(poolAddress) as unknown as DbPoolSnapshot | undefined;
  }

  public getSnapshotsForPoolInRange(
    poolAddress: string,
    startTs: number,
    endTs: number
  ): DbPoolSnapshot[] {
    return this.db
      .prepare(
        `SELECT pool_address, ts, price_usd, reserve_usd, volume_24h_usd, tx_count_5m, market_regime
         FROM pool_snapshots
         WHERE pool_address = ? AND ts >= ? AND ts <= ?
         ORDER BY ts ASC`
      )
      .all(poolAddress, startTs, endTs) as unknown as DbPoolSnapshot[];
  }

  public getWeekdayBaselineReserves(poolAddress: string, sinceTs: number): number[] {
    const rows = this.db
      .prepare(
        `SELECT reserve_usd FROM pool_snapshots
         WHERE pool_address = ? AND market_regime = 'REGULAR_HOURS' AND ts >= ? AND reserve_usd > 0`
      )
      .all(poolAddress, sinceTs) as unknown as Array<{ reserve_usd: number }>;
    return rows.map((r) => r.reserve_usd);
  }

  public upsertOhlcvBatch(candles: OhlcvCandle[]): void {
    if (candles.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT INTO ohlcv_candles (pool_address, timeframe, ts, open, high, low, close, volume_usd)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(pool_address, timeframe, ts) DO UPDATE SET
         open = excluded.open,
         high = excluded.high,
         low = excluded.low,
         close = excluded.close,
         volume_usd = excluded.volume_usd`
    );
    this.db.exec('BEGIN');
    try {
      for (const c of candles) {
        stmt.run(c.poolAddress, c.timeframe, c.ts, c.open, c.high, c.low, c.close, c.volumeUsd);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  public getOhlcv(
    poolAddress: string,
    timeframe: '5m' | '15m' | '1h',
    startTs: number,
    endTs: number
  ): OhlcvCandle[] {
    const rows = this.db
      .prepare(
        `SELECT pool_address, timeframe, ts, open, high, low, close, volume_usd
         FROM ohlcv_candles
         WHERE pool_address = ? AND timeframe = ? AND ts >= ? AND ts <= ?
         ORDER BY ts ASC`
      )
      .all(poolAddress, timeframe, startTs, endTs) as unknown as Array<{
      pool_address: string;
      timeframe: '5m' | '15m' | '1h';
      ts: number;
      open: number;
      high: number;
      low: number;
      close: number;
      volume_usd: number;
    }>;
    return rows.map((r) => ({
      poolAddress: r.pool_address,
      timeframe: r.timeframe,
      ts: r.ts,
      open: r.open,
      high: r.high,
      low: r.low,
      close: r.close,
      volumeUsd: r.volume_usd,
    }));
  }

  public insertSwapPrint(print: SwapPrint): boolean {
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO swap_prints (
           tx_hash, pool_address, ts, side, price_usd, volume_usd,
           token_amount, maker_address, drift_bps, source
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        print.txHash,
        print.poolAddress,
        print.ts,
        print.side,
        print.priceUsd,
        print.volumeUsd,
        print.tokenAmount,
        print.makerAddress,
        print.driftBps,
        print.source
      );
    return Number(res.changes) > 0;
  }

  public insertSwapPrintsBatch(prints: SwapPrint[]): number {
    if (prints.length === 0) return 0;
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO swap_prints (
         tx_hash, pool_address, ts, side, price_usd, volume_usd,
         token_amount, maker_address, drift_bps, source
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    let inserted = 0;
    this.db.exec('BEGIN');
    try {
      for (const p of prints) {
        const res = stmt.run(
          p.txHash,
          p.poolAddress,
          p.ts,
          p.side,
          p.priceUsd,
          p.volumeUsd,
          p.tokenAmount,
          p.makerAddress,
          p.driftBps,
          p.source
        );
        inserted += Number(res.changes);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return inserted;
  }

  public getSwapPrints(params: {
    poolAddresses: string[];
    startTs?: number;
    endTs?: number;
    minUsd?: number;
    limit?: number;
  }): SwapPrint[] {
    if (params.poolAddresses.length === 0) return [];
    const placeholders = params.poolAddresses.map(() => '?').join(',');
    const args: Array<string | number> = [...params.poolAddresses];
    let sql = `
      SELECT sp.tx_hash, sp.pool_address, sp.ts, sp.side, sp.price_usd, sp.volume_usd,
             sp.token_amount, sp.maker_address, sp.drift_bps, sp.source,
             p.ticker, p.issuer, p.token_symbol
      FROM swap_prints sp
      JOIN pools p ON p.pool_address = sp.pool_address
      WHERE sp.pool_address IN (${placeholders})
    `;
    if (params.startTs !== undefined) {
      sql += ` AND sp.ts >= ?`;
      args.push(params.startTs);
    }
    if (params.endTs !== undefined) {
      sql += ` AND sp.ts <= ?`;
      args.push(params.endTs);
    }
    if (params.minUsd !== undefined && params.minUsd > 0) {
      sql += ` AND sp.volume_usd >= ?`;
      args.push(params.minUsd);
    }
    sql += ` ORDER BY sp.ts DESC LIMIT ?`;
    args.push(params.limit ?? 150);

    const rows = this.db.prepare(sql).all(...args) as unknown as Array<{
      tx_hash: string;
      pool_address: string;
      ts: number;
      side: 'buy' | 'sell';
      price_usd: number;
      volume_usd: number;
      token_amount: number | null;
      maker_address: string | null;
      drift_bps: number | null;
      source: 'ws' | 'rest_backfill';
      ticker: string;
      issuer: string;
      token_symbol: string;
    }>;

    return rows.map((r) => ({
      txHash: r.tx_hash,
      poolAddress: r.pool_address,
      ticker: r.ticker,
      issuer: r.issuer,
      tokenSymbol: r.token_symbol,
      ts: r.ts,
      side: r.side,
      priceUsd: r.price_usd,
      volumeUsd: r.volume_usd,
      tokenAmount: r.token_amount,
      makerAddress: r.maker_address,
      driftBps: r.drift_bps,
      source: r.source,
    }));
  }

  public upsertSessionMetric(row: StripRow): void {
    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare(
        `INSERT INTO session_metrics (
           session_id, ticker, strip_json, realized_tlp_bps, discovery_share_pct,
           peak_dispersion_bps, total_volume_usd, fragility_ratio, verdict, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, ticker) DO UPDATE SET
           strip_json = excluded.strip_json,
           realized_tlp_bps = excluded.realized_tlp_bps,
           discovery_share_pct = excluded.discovery_share_pct,
           peak_dispersion_bps = excluded.peak_dispersion_bps,
           total_volume_usd = excluded.total_volume_usd,
           fragility_ratio = excluded.fragility_ratio,
           verdict = excluded.verdict,
           updated_at = excluded.updated_at`
      )
      .run(
        row.sessionId,
        row.ticker,
        JSON.stringify(row),
        row.realizedTlpBps,
        row.discoverySharePct,
        row.peakDispersionBps,
        row.totalVolumeUsd,
        row.fragilityRatio,
        row.verdict,
        now
      );
  }

  public getSessionStripRows(sessionId: string): StripRow[] {
    const rows = this.db
      .prepare(`SELECT strip_json FROM session_metrics WHERE session_id = ? ORDER BY ticker ASC`)
      .all(sessionId) as unknown as Array<{ strip_json: string }>;
    return rows.map((r) => JSON.parse(r.strip_json) as StripRow);
  }

  public getSessionStripRow(sessionId: string, ticker: string): StripRow | null {
    const row = this.db
      .prepare(`SELECT strip_json FROM session_metrics WHERE session_id = ? AND ticker = ?`)
      .get(sessionId, ticker) as unknown as { strip_json: string } | undefined;
    return row ? (JSON.parse(row.strip_json) as StripRow) : null;
  }

  public recordTelemetry(source: 'rest' | 'ws', count = 1, credits = 1, errors = 0): void {
    const dateUtc = new Date().toISOString().slice(0, 10);
    this.db
      .prepare(
        `INSERT INTO api_telemetry (date_utc, source, calls_or_msgs, estimated_credits, errors)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(date_utc, source) DO UPDATE SET
           calls_or_msgs = api_telemetry.calls_or_msgs + excluded.calls_or_msgs,
           estimated_credits = api_telemetry.estimated_credits + excluded.estimated_credits,
           errors = api_telemetry.errors + excluded.errors`
      )
      .run(dateUtc, source, count, credits, errors);
  }

  public getTelemetryToday(): {
    restCalls: number;
    wsMessages: number;
    estimatedCredits: number;
    errors: number;
  } {
    const dateUtc = new Date().toISOString().slice(0, 10);
    const rows = this.db
      .prepare(
        `SELECT source, calls_or_msgs, estimated_credits, errors FROM api_telemetry WHERE date_utc = ?`
      )
      .all(dateUtc) as unknown as Array<{
      source: string;
      calls_or_msgs: number;
      estimated_credits: number;
      errors: number;
    }>;
    let restCalls = 0;
    let wsMessages = 0;
    let estimatedCredits = 0;
    let errors = 0;
    for (const r of rows) {
      if (r.source === 'rest') restCalls += r.calls_or_msgs;
      if (r.source === 'ws') wsMessages += r.calls_or_msgs;
      estimatedCredits += r.estimated_credits;
      errors += r.errors;
    }
    return {
      restCalls,
      wsMessages,
      estimatedCredits: Math.round(estimatedCredits * 10) / 10,
      errors,
    };
  }

  public getLatestDataFreshnessTs(): number | null {
    const snap = this.db.prepare(`SELECT MAX(ts) as m FROM pool_snapshots`).get() as unknown as {
      m: number | null;
    };
    const print = this.db.prepare(`SELECT MAX(ts) as m FROM swap_prints`).get() as unknown as {
      m: number | null;
    };
    const candle = this.db.prepare(`SELECT MAX(ts) as m FROM ohlcv_candles`).get() as unknown as {
      m: number | null;
    };
    const vals = [snap?.m, print?.m, candle?.m].filter(
      (v): v is number => typeof v === 'number' && v > 0
    );
    return vals.length > 0 ? Math.max(...vals) : null;
  }
}
