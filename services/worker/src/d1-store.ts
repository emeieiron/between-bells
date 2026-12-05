import type {
  ClosureWindow,
  JupiterDepthQuote,
  OhlcvCandle,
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

export interface DbPoolBaseline {
  pool_address: string;
  as_of_date: string;
  weekday_median_reserve_usd: number | null;
  weekday_median_rt10k_bps: number | null;
  sample_count: number;
  updated_at: number;
}

export interface DbJupiterDepth {
  pool_address: string;
  ts: number;
  round_trip_1k_bps: number;
  round_trip_10k_bps: number;
  buy_impact_10k_bps: number | null;
  buy_impact_25k_bps: number | null;
  market_regime: string;
}

export interface DbBenchmarkCandle {
  symbol: string;
  ts: number;
  close: number;
}

export interface DbEditorialDigest {
  digest_id: string;
  kind: 'opening_settlement' | 'sunday_pre_futures';
  session_id: string;
  title: string;
  summary: string;
  link_path: string;
  pub_ts: number;
}

export class D1Store {
  constructor(private readonly db: D1Database) {}

  public async getInstruments(): Promise<DbInstrument[]> {
    const res = await this.db
      .prepare(`SELECT * FROM instruments ORDER BY ticker ASC`)
      .all<DbInstrument>();
    return res.results ?? [];
  }

  public async getInstrument(ticker: string): Promise<DbInstrument | null> {
    return await this.db
      .prepare(`SELECT * FROM instruments WHERE ticker = ?`)
      .bind(ticker.toUpperCase())
      .first<DbInstrument>();
  }

  public async updateInstrumentVolatility(ticker: string, vol: number): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    await this.db
      .prepare(`UPDATE instruments SET volatility_30d_ann = ?, updated_at = ? WHERE ticker = ?`)
      .bind(vol, now, ticker)
      .run();
  }

  public async getActivePools(): Promise<DbPool[]> {
    const res = await this.db
      .prepare(`SELECT * FROM pools WHERE is_active = 1 ORDER BY ticker ASC, issuer ASC`)
      .all<DbPool>();
    return res.results ?? [];
  }

  public async getPoolsByTicker(ticker: string): Promise<DbPool[]> {
    const res = await this.db
      .prepare(`SELECT * FROM pools WHERE ticker = ? AND is_active = 1 ORDER BY issuer ASC`)
      .bind(ticker)
      .all<DbPool>();
    return res.results ?? [];
  }

  public async getSessions(): Promise<DbSession[]> {
    const res = await this.db
      .prepare(`SELECT * FROM sessions ORDER BY close_ts DESC`)
      .all<DbSession>();
    return res.results ?? [];
  }

  public async getSession(sessionId: string): Promise<DbSession | null> {
    return await this.db
      .prepare(`SELECT * FROM sessions WHERE session_id = ?`)
      .bind(sessionId)
      .first<DbSession>();
  }

  public async upsertSession(
    win: ClosureWindow,
    status: SessionStatus,
    headline?: string | null,
    summary?: string | null
  ): Promise<void> {
    await this.db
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
      .bind(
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
        headline ?? null,
        summary ?? null
      )
      .run();
  }

  public async updateSessionEditorial(
    sessionId: string,
    headline: string,
    summary: string
  ): Promise<void> {
    await this.db
      .prepare(
        `UPDATE sessions SET editorial_headline = ?, editorial_summary = ? WHERE session_id = ?`
      )
      .bind(headline, summary, sessionId)
      .run();
  }

  public async upsertReferencePrice(ref: DbReferencePrice): Promise<void> {
    await this.db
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
      .bind(
        ref.session_id,
        ref.ticker,
        ref.close_usd,
        ref.open_usd,
        ref.next_close_usd,
        ref.volatility_30d_ann,
        ref.source_provider,
        ref.captured_at
      )
      .run();
  }

  public async getReferencePrices(sessionId: string): Promise<DbReferencePrice[]> {
    const res = await this.db
      .prepare(`SELECT * FROM reference_prices WHERE session_id = ?`)
      .bind(sessionId)
      .all<DbReferencePrice>();
    return res.results ?? [];
  }

  public async insertSnapshotsBatch(snaps: DbPoolSnapshot[]): Promise<void> {
    if (snaps.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT INTO pool_snapshots (
         pool_address, ts, price_usd, reserve_usd, volume_24h_usd, tx_count_5m, market_regime
       ) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(pool_address, ts) DO UPDATE SET
         price_usd = excluded.price_usd,
         reserve_usd = excluded.reserve_usd,
         volume_24h_usd = excluded.volume_24h_usd,
         tx_count_5m = excluded.tx_count_5m,
         market_regime = excluded.market_regime`
    );
    for (let i = 0; i < snaps.length; i += 80) {
      const chunk = snaps.slice(i, i + 80);
      await this.db.batch(
        chunk.map((s) =>
          stmt.bind(
            s.pool_address,
            s.ts,
            s.price_usd,
            s.reserve_usd,
            s.volume_24h_usd,
            s.tx_count_5m,
            s.market_regime
          )
        )
      );
    }
  }

  public async getLatestSnapshotsAllPools(): Promise<Map<string, DbPoolSnapshot>> {
    const res = await this.db
      .prepare(
        `SELECT s.pool_address, s.ts, s.price_usd, s.reserve_usd, s.volume_24h_usd, s.tx_count_5m, s.market_regime
         FROM pool_snapshots s
         INNER JOIN (
           SELECT pool_address, MAX(ts) AS max_ts FROM pool_snapshots GROUP BY pool_address
         ) m ON s.pool_address = m.pool_address AND s.ts = m.max_ts`
      )
      .all<DbPoolSnapshot>();
    const map = new Map<string, DbPoolSnapshot>();
    for (const r of res.results ?? []) map.set(r.pool_address, r);
    return map;
  }

  public async getSnapshotsInRange(
    poolAddress: string,
    startTs: number,
    endTs: number
  ): Promise<DbPoolSnapshot[]> {
    const res = await this.db
      .prepare(
        `SELECT pool_address, ts, price_usd, reserve_usd, volume_24h_usd, tx_count_5m, market_regime
         FROM pool_snapshots
         WHERE pool_address = ? AND ts >= ? AND ts <= ?
         ORDER BY ts ASC`
      )
      .bind(poolAddress, startTs, endTs)
      .all<DbPoolSnapshot>();
    return res.results ?? [];
  }

  public async getWeekdayBaselineReserves(poolAddress: string, sinceTs: number): Promise<number[]> {
    const res = await this.db
      .prepare(
        `SELECT reserve_usd FROM pool_snapshots
         WHERE pool_address = ? AND market_regime = 'REGULAR_HOURS' AND ts >= ? AND reserve_usd > 0`
      )
      .bind(poolAddress, sinceTs)
      .all<{ reserve_usd: number }>();
    return (res.results ?? []).map((r) => r.reserve_usd);
  }

  public async getAllOhlcvInRange(
    timeframe: '5m' | '15m' | '1h',
    startTs: number,
    endTs: number
  ): Promise<OhlcvCandle[]> {
    const res = await this.db
      .prepare(
        `SELECT pool_address, timeframe, ts, open, high, low, close, volume_usd
         FROM ohlcv_candles
         WHERE timeframe = ? AND ts >= ? AND ts <= ?
         ORDER BY ts ASC`
      )
      .bind(timeframe, startTs, endTs)
      .all<{
        pool_address: string;
        timeframe: '5m' | '15m' | '1h';
        ts: number;
        open: number;
        high: number;
        low: number;
        close: number;
        volume_usd: number;
      }>();
    return (res.results ?? []).map((r) => ({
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

  public async getAllSnapshotsInRange(startTs: number, endTs: number): Promise<DbPoolSnapshot[]> {
    const res = await this.db
      .prepare(
        `SELECT pool_address, ts, price_usd, reserve_usd, volume_24h_usd, tx_count_5m, market_regime
         FROM pool_snapshots
         WHERE ts >= ? AND ts <= ?
         ORDER BY ts ASC`
      )
      .bind(startTs, endTs)
      .all<DbPoolSnapshot>();
    return res.results ?? [];
  }

  public async getAllWeekdayBaselineReserves(
    sinceTs: number,
    beforeTs: number
  ): Promise<Map<string, number[]>> {
    // Strictly bounded [sinceTs, beforeTs) so historical recomputes never suffer future lookahead bias
    const res = await this.db
      .prepare(
        `SELECT pool_address, reserve_usd FROM pool_snapshots
         WHERE market_regime = 'REGULAR_HOURS' AND ts >= ? AND ts < ? AND reserve_usd > 0`
      )
      .bind(sinceTs, beforeTs)
      .all<{ pool_address: string; reserve_usd: number }>();
    const map = new Map<string, number[]>();
    for (const r of res.results ?? []) {
      const list = map.get(r.pool_address) ?? [];
      list.push(r.reserve_usd);
      map.set(r.pool_address, list);
    }
    return map;
  }

  public async getLatestPoolBaselinesBefore(
    asOfDate: string
  ): Promise<Map<string, DbPoolBaseline>> {
    try {
      const res = await this.db
        .prepare(
          `SELECT b.pool_address, b.as_of_date, b.weekday_median_reserve_usd,
                  b.weekday_median_rt10k_bps, b.sample_count, b.updated_at
           FROM pool_baselines b
           INNER JOIN (
             SELECT pool_address, MAX(as_of_date) AS max_d
             FROM pool_baselines
             WHERE as_of_date <= ?
             GROUP BY pool_address
           ) m ON b.pool_address = m.pool_address AND b.as_of_date = m.max_d`
        )
        .bind(asOfDate)
        .all<DbPoolBaseline>();
      const map = new Map<string, DbPoolBaseline>();
      for (const r of res.results ?? []) map.set(r.pool_address, r);
      return map;
    } catch {
      return new Map();
    }
  }

  public async upsertPoolBaselinesBatch(rows: DbPoolBaseline[]): Promise<void> {
    if (rows.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT INTO pool_baselines (
         pool_address, as_of_date, weekday_median_reserve_usd,
         weekday_median_rt10k_bps, sample_count, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(pool_address, as_of_date) DO UPDATE SET
         weekday_median_reserve_usd = excluded.weekday_median_reserve_usd,
         weekday_median_rt10k_bps = excluded.weekday_median_rt10k_bps,
         sample_count = excluded.sample_count,
         updated_at = excluded.updated_at`
    );
    for (let i = 0; i < rows.length; i += 80) {
      const chunk = rows.slice(i, i + 80);
      await this.db.batch(
        chunk.map((r) =>
          stmt.bind(
            r.pool_address,
            r.as_of_date,
            r.weekday_median_reserve_usd,
            r.weekday_median_rt10k_bps,
            r.sample_count,
            r.updated_at
          )
        )
      );
    }
  }

  public async getAllSwapPrintCountsInRange(
    startTs: number,
    endTs: number
  ): Promise<Map<string, number>> {
    const res = await this.db
      .prepare(
        `SELECT pool_address, COUNT(*) AS cnt
         FROM swap_prints
         WHERE ts >= ? AND ts < ?
         GROUP BY pool_address`
      )
      .bind(startTs, endTs)
      .all<{ pool_address: string; cnt: number }>();
    const map = new Map<string, number>();
    for (const r of res.results ?? []) map.set(r.pool_address, r.cnt);
    return map;
  }

  public async getAllSwapPrintsInRange(
    startTs: number,
    endTs: number,
    perPoolLimit = 2000
  ): Promise<SwapPrint[]> {
    // Filter >= $10 prints so busy dust swaps don't crowd out Kyle's lambda sample per pool
    const res = await this.db
      .prepare(
        `SELECT tx_hash, pool_address, ts, side, price_usd, volume_usd,
                token_amount, maker_address, drift_bps, source
         FROM (
           SELECT tx_hash, pool_address, ts, side, price_usd, volume_usd,
                  token_amount, maker_address, drift_bps, source,
                  ROW_NUMBER() OVER (PARTITION BY pool_address ORDER BY ts DESC) AS rn
           FROM swap_prints
           WHERE ts >= ? AND ts < ? AND volume_usd >= 10
         )
         WHERE rn <= ?
         ORDER BY ts ASC`
      )
      .bind(startTs, endTs, perPoolLimit)
      .all<{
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
      }>();
    return (res.results ?? []).map((r) => ({
      txHash: r.tx_hash,
      poolAddress: r.pool_address,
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

  public async upsertOhlcvBatch(candles: OhlcvCandle[]): Promise<void> {
    if (candles.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT INTO ohlcv_candles (pool_address, timeframe, ts, open, high, low, close, volume_usd)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(pool_address, timeframe, ts) DO UPDATE SET
         open = excluded.open,
         high = excluded.high,
         low = excluded.low,
         close = excluded.close,
         volume_usd = excluded.volume_usd
       WHERE excluded.close != ohlcv_candles.close
          OR excluded.volume_usd != ohlcv_candles.volume_usd
          OR excluded.high != ohlcv_candles.high
          OR excluded.low != ohlcv_candles.low`
    );
    // Chunk D1 batches cleanly at 80 statements per batch
    for (let i = 0; i < candles.length; i += 80) {
      const chunk = candles.slice(i, i + 80);
      await this.db.batch(
        chunk.map((c) =>
          stmt.bind(c.poolAddress, c.timeframe, c.ts, c.open, c.high, c.low, c.close, c.volumeUsd)
        )
      );
    }
  }

  public async getOhlcv(
    poolAddress: string,
    timeframe: '5m' | '15m' | '1h',
    startTs: number,
    endTs: number
  ): Promise<OhlcvCandle[]> {
    const res = await this.db
      .prepare(
        `SELECT pool_address, timeframe, ts, open, high, low, close, volume_usd
         FROM ohlcv_candles
         WHERE pool_address = ? AND timeframe = ? AND ts >= ? AND ts <= ?
         ORDER BY ts ASC`
      )
      .bind(poolAddress, timeframe, startTs, endTs)
      .all<{
        pool_address: string;
        timeframe: '5m' | '15m' | '1h';
        ts: number;
        open: number;
        high: number;
        low: number;
        close: number;
        volume_usd: number;
      }>();
    return (res.results ?? []).map((r) => ({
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

  public async insertSwapPrintsBatch(prints: SwapPrint[]): Promise<void> {
    if (prints.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO swap_prints (
         tx_hash, pool_address, ts, side, price_usd, volume_usd,
         token_amount, maker_address, drift_bps, source
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (let i = 0; i < prints.length; i += 80) {
      const chunk = prints.slice(i, i + 80);
      await this.db.batch(
        chunk.map((p) =>
          stmt.bind(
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
          )
        )
      );
    }
  }

  public async getSwapPrints(params: {
    poolAddresses: string[];
    startTs?: number;
    endTs?: number;
    minUsd?: number;
    limit?: number;
  }): Promise<SwapPrint[]> {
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
    args.push(params.limit ?? 120);

    const res = await this.db
      .prepare(sql)
      .bind(...args)
      .all<{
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
      }>();

    return (res.results ?? []).map((r) => ({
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

  public async upsertSessionMetricsBatch(rows: StripRow[]): Promise<void> {
    if (rows.length === 0) return;
    const now = Math.floor(Date.now() / 1000);
    const stmt = this.db.prepare(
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
    );
    await this.db.batch(
      rows.map((row) =>
        stmt.bind(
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
        )
      )
    );
  }

  public async getSessionStripRows(sessionId: string): Promise<StripRow[]> {
    const res = await this.db
      .prepare(`SELECT strip_json FROM session_metrics WHERE session_id = ? ORDER BY ticker ASC`)
      .bind(sessionId)
      .all<{ strip_json: string }>();
    return (res.results ?? []).map((r) => JSON.parse(r.strip_json) as StripRow);
  }

  public async getSessionStripRow(sessionId: string, ticker: string): Promise<StripRow | null> {
    const row = await this.db
      .prepare(`SELECT strip_json FROM session_metrics WHERE session_id = ? AND ticker = ?`)
      .bind(sessionId, ticker)
      .first<{ strip_json: string }>();
    return row ? (JSON.parse(row.strip_json) as StripRow) : null;
  }

  /** Bulk-loads all session_metrics in 1 D1 query to eliminate N+1 loops on /sessions and /term-structure. */
  public async getAllSessionMetricsGrouped(): Promise<Map<string, StripRow[]>> {
    const res = await this.db
      .prepare(
        `SELECT session_id, strip_json FROM session_metrics ORDER BY session_id DESC, ticker ASC`
      )
      .all<{ session_id: string; strip_json: string }>();
    const map = new Map<string, StripRow[]>();
    for (const r of res.results ?? []) {
      const list = map.get(r.session_id) ?? [];
      list.push(JSON.parse(r.strip_json) as StripRow);
      map.set(r.session_id, list);
    }
    return map;
  }

  public async getTickerMetricsHistory(
    ticker: string
  ): Promise<Array<{ sessionId: string; row: StripRow }>> {
    const res = await this.db
      .prepare(
        `SELECT session_id, strip_json FROM session_metrics WHERE ticker = ? ORDER BY session_id DESC`
      )
      .bind(ticker.toUpperCase())
      .all<{ session_id: string; strip_json: string }>();
    return (res.results ?? []).map((r) => ({
      sessionId: r.session_id,
      row: JSON.parse(r.strip_json) as StripRow,
    }));
  }

  public async insertJupiterDepthBatch(rows: DbJupiterDepth[]): Promise<void> {
    if (rows.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT OR REPLACE INTO jupiter_depth_snapshots (
         pool_address, ts, round_trip_1k_bps, round_trip_10k_bps,
         buy_impact_10k_bps, buy_impact_25k_bps, market_regime
       ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (let i = 0; i < rows.length; i += 80) {
      const chunk = rows.slice(i, i + 80);
      await this.db.batch(
        chunk.map((r) =>
          stmt.bind(
            r.pool_address,
            r.ts,
            r.round_trip_1k_bps,
            r.round_trip_10k_bps,
            r.buy_impact_10k_bps,
            r.buy_impact_25k_bps,
            r.market_regime
          )
        )
      );
    }
  }

  public async getLatestJupiterDepthAllPools(): Promise<Map<string, JupiterDepthQuote>> {
    try {
      const res = await this.db
        .prepare(
          `SELECT j.pool_address, j.ts, j.round_trip_1k_bps, j.round_trip_10k_bps,
                  j.buy_impact_10k_bps, j.buy_impact_25k_bps
           FROM jupiter_depth_snapshots j
           INNER JOIN (
             SELECT pool_address, MAX(ts) AS max_ts FROM jupiter_depth_snapshots GROUP BY pool_address
           ) m ON j.pool_address = m.pool_address AND j.ts = m.max_ts`
        )
        .all<DbJupiterDepth>();
      const map = new Map<string, JupiterDepthQuote>();
      for (const r of res.results ?? []) {
        map.set(r.pool_address, {
          ts: r.ts,
          roundTrip1kBps: r.round_trip_1k_bps,
          roundTrip10kBps: r.round_trip_10k_bps,
          buyImpact10kBps: r.buy_impact_10k_bps,
          buyImpact25kBps: r.buy_impact_25k_bps,
        });
      }
      return map;
    } catch {
      return new Map();
    }
  }

  public async getAllJupiterDepthInRange(
    startTs: number,
    endTs: number
  ): Promise<Map<string, DbJupiterDepth[]>> {
    try {
      const res = await this.db
        .prepare(
          `SELECT pool_address, ts, round_trip_1k_bps, round_trip_10k_bps,
                  buy_impact_10k_bps, buy_impact_25k_bps, market_regime
           FROM jupiter_depth_snapshots
           WHERE ts >= ? AND ts < ?
           ORDER BY ts ASC`
        )
        .bind(startTs, endTs)
        .all<DbJupiterDepth>();
      const map = new Map<string, DbJupiterDepth[]>();
      for (const r of res.results ?? []) {
        const list = map.get(r.pool_address) ?? [];
        list.push(r);
        map.set(r.pool_address, list);
      }
      return map;
    } catch {
      return new Map();
    }
  }

  public async getAllWeekdayJupiterRt10k(
    sinceTs: number,
    beforeTs: number
  ): Promise<Map<string, number[]>> {
    try {
      const res = await this.db
        .prepare(
          `SELECT pool_address, round_trip_10k_bps
           FROM jupiter_depth_snapshots
           WHERE market_regime = 'REGULAR_HOURS' AND ts >= ? AND ts < ? AND round_trip_10k_bps > 0`
        )
        .bind(sinceTs, beforeTs)
        .all<{ pool_address: string; round_trip_10k_bps: number }>();
      const map = new Map<string, number[]>();
      for (const r of res.results ?? []) {
        const list = map.get(r.pool_address) ?? [];
        list.push(r.round_trip_10k_bps);
        map.set(r.pool_address, list);
      }
      return map;
    } catch {
      return new Map();
    }
  }

  public async upsertBenchmarkCandlesBatch(rows: DbBenchmarkCandle[]): Promise<void> {
    if (rows.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT INTO benchmark_candles (symbol, ts, close)
       VALUES (?, ?, ?)
       ON CONFLICT(symbol, ts) DO UPDATE SET close = excluded.close
       WHERE excluded.close != benchmark_candles.close`
    );
    for (let i = 0; i < rows.length; i += 80) {
      const chunk = rows.slice(i, i + 80);
      await this.db.batch(chunk.map((r) => stmt.bind(r.symbol, r.ts, r.close)));
    }
  }

  public async getBenchmarkCandles(
    symbol: string,
    startTs: number,
    endTs: number
  ): Promise<Array<{ ts: number; close: number }>> {
    try {
      const res = await this.db
        .prepare(
          `SELECT ts, close FROM benchmark_candles
           WHERE symbol = ? AND ts >= ? AND ts <= ?
           ORDER BY ts ASC`
        )
        .bind(symbol, startTs, endTs)
        .all<{ ts: number; close: number }>();
      return res.results ?? [];
    } catch {
      return [];
    }
  }

  public async getAllBenchmarkCandlesInRange(
    startTs: number,
    endTs: number
  ): Promise<Map<string, Array<{ ts: number; close: number }>>> {
    try {
      const res = await this.db
        .prepare(
          `SELECT symbol, ts, close FROM benchmark_candles
           WHERE ts >= ? AND ts <= ?
           ORDER BY ts ASC`
        )
        .bind(startTs, endTs)
        .all<DbBenchmarkCandle>();
      const map = new Map<string, Array<{ ts: number; close: number }>>();
      for (const r of res.results ?? []) {
        const list = map.get(r.symbol) ?? [];
        list.push({ ts: r.ts, close: r.close });
        map.set(r.symbol, list);
      }
      return map;
    } catch {
      return new Map();
    }
  }

  public async getLatestBenchmarkAllSymbols(): Promise<Map<string, { ts: number; close: number }>> {
    try {
      const res = await this.db
        .prepare(
          `SELECT b.symbol, b.ts, b.close
           FROM benchmark_candles b
           INNER JOIN (
             SELECT symbol, MAX(ts) AS max_ts FROM benchmark_candles GROUP BY symbol
           ) m ON b.symbol = m.symbol AND b.ts = m.max_ts`
        )
        .all<DbBenchmarkCandle>();
      const map = new Map<string, { ts: number; close: number }>();
      for (const r of res.results ?? []) map.set(r.symbol, { ts: r.ts, close: r.close });
      return map;
    } catch {
      return new Map();
    }
  }

  public async hasEditorialDigest(digestId: string): Promise<boolean> {
    try {
      const row = await this.db
        .prepare(`SELECT 1 AS ok FROM editorial_digests WHERE digest_id = ? LIMIT 1`)
        .bind(digestId)
        .first<{ ok: number }>();
      return row !== null;
    } catch {
      return false;
    }
  }

  public async upsertEditorialDigest(digest: DbEditorialDigest): Promise<void> {
    try {
      await this.db
        .prepare(
          `INSERT INTO editorial_digests (digest_id, kind, session_id, title, summary, link_path, pub_ts)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(digest_id) DO UPDATE SET
             title = excluded.title,
             summary = excluded.summary,
             link_path = excluded.link_path,
             pub_ts = excluded.pub_ts`
        )
        .bind(
          digest.digest_id,
          digest.kind,
          digest.session_id,
          digest.title,
          digest.summary,
          digest.link_path,
          digest.pub_ts
        )
        .run();
    } catch {}
  }

  public async getEditorialDigests(limit = 30): Promise<DbEditorialDigest[]> {
    try {
      const res = await this.db
        .prepare(
          `SELECT digest_id, kind, session_id, title, summary, link_path, pub_ts
           FROM editorial_digests
           ORDER BY pub_ts DESC LIMIT ?`
        )
        .bind(limit)
        .all<DbEditorialDigest>();
      return res.results ?? [];
    } catch {
      return [];
    }
  }

  public async pruneOldRows(nowTs: number): Promise<void> {
    try {
      await this.db.batch([
        this.db.prepare(`DELETE FROM pool_snapshots WHERE ts < ?`).bind(nowTs - 180 * 86_400),
        this.db.prepare(`DELETE FROM swap_prints WHERE ts < ?`).bind(nowTs - 365 * 86_400),
        this.db
          .prepare(`DELETE FROM jupiter_depth_snapshots WHERE ts < ?`)
          .bind(nowTs - 365 * 86_400),
        this.db.prepare(`DELETE FROM benchmark_candles WHERE ts < ?`).bind(nowTs - 365 * 86_400),
      ]);
    } catch {}
  }

  public async recordTelemetry(
    source: 'rest' | 'ws',
    count = 1,
    credits = 1,
    errors = 0
  ): Promise<void> {
    const dateUtc = new Date().toISOString().slice(0, 10);
    await this.db
      .prepare(
        `INSERT INTO api_telemetry (date_utc, source, calls_or_msgs, estimated_credits, errors)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(date_utc, source) DO UPDATE SET
           calls_or_msgs = api_telemetry.calls_or_msgs + excluded.calls_or_msgs,
           estimated_credits = api_telemetry.estimated_credits + excluded.estimated_credits,
           errors = api_telemetry.errors + excluded.errors`
      )
      .bind(dateUtc, source, count, credits, errors)
      .run();
  }

  public async getTelemetryToday(): Promise<{
    restCalls: number;
    wsMessages: number;
    estimatedCredits: number;
    errors: number;
  }> {
    const dateUtc = new Date().toISOString().slice(0, 10);
    const res = await this.db
      .prepare(
        `SELECT source, calls_or_msgs, estimated_credits, errors FROM api_telemetry WHERE date_utc = ?`
      )
      .bind(dateUtc)
      .all<{ source: string; calls_or_msgs: number; estimated_credits: number; errors: number }>();

    let restCalls = 0;
    let wsMessages = 0;
    let estimatedCredits = 0;
    let errors = 0;
    for (const r of res.results ?? []) {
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

  public async getLatestDataFreshnessTs(): Promise<number | null> {
    const [snap, print, candle] = await this.db.batch<{ m: number | null }>([
      this.db.prepare(`SELECT MAX(ts) AS m FROM pool_snapshots`),
      this.db.prepare(`SELECT MAX(ts) AS m FROM swap_prints`),
      this.db.prepare(`SELECT MAX(ts) AS m FROM ohlcv_candles`),
    ]);
    const vals = [snap.results?.[0]?.m, print.results?.[0]?.m, candle.results?.[0]?.m].filter(
      (v): v is number => typeof v === 'number' && v > 0
    );
    return vals.length > 0 ? Math.max(...vals) : null;
  }
}
