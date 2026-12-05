import { computeDriftBps } from '@between-bells/analytics';
import { getMarketRegimeAt, type SseEvent } from '@between-bells/shared';
import type { CoinGeckoRestClient } from '../coingecko/rest-client.js';
import type { BetweenBellsDb, DbPool } from '../db/database.js';

export class SnapshotPoller {
  private readonly db: BetweenBellsDb;
  private readonly cg: CoinGeckoRestClient;
  private readonly intervalMs: number;
  private readonly onEvent?: (ev: SseEvent) => void;
  private readonly getRefCloseUsd?: (ticker: string) => number | null;

  private timer: NodeJS.Timeout | null = null;
  private inFlight = false;

  constructor(params: {
    db: BetweenBellsDb;
    cg: CoinGeckoRestClient;
    intervalMs: number;
    onEvent?: (ev: SseEvent) => void;
    getRefCloseUsd?: (ticker: string) => number | null;
  }) {
    this.db = params.db;
    this.cg = params.cg;
    this.intervalMs = params.intervalMs;
    this.onEvent = params.onEvent;
    this.getRefCloseUsd = params.getRefCloseUsd;
  }

  public start(): void {
    void this.pollOnce();
    this.timer = setInterval(() => {
      void this.pollOnce();
    }, this.intervalMs);
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async pollOnce(): Promise<number> {
    if (this.inFlight) return 0;
    this.inFlight = true;
    try {
      const pools = this.db.getActivePools();
      if (pools.length === 0) return 0;

      const byAddr = new Map<string, DbPool>(pools.map((p) => [p.pool_address, p]));
      const res = await this.cg.getPoolsMulti(pools.map((p) => p.pool_address));
      const ts = Math.floor(Date.now() / 1000);
      const regime = getMarketRegimeAt(ts);
      let count = 0;

      for (const item of res.data) {
        const addr = item.attributes.address;
        const pool = byAddr.get(addr);
        if (!pool) continue;

        const priceUsd = Number(
          pool.is_base_target === 1
            ? item.attributes.base_token_price_usd
            : item.attributes.quote_token_price_usd
        );
        const reserveUsd = Number(item.attributes.reserve_in_usd ?? 0);
        if (!Number.isFinite(priceUsd) || priceUsd <= 0) continue;

        const vol24h = item.attributes.volume_usd?.h24
          ? Number(item.attributes.volume_usd.h24)
          : null;
        const tx5m =
          (item.attributes.transactions?.m5?.buys ?? 0) +
          (item.attributes.transactions?.m5?.sells ?? 0);

        this.db.insertSnapshot({
          pool_address: addr,
          ts,
          price_usd: priceUsd,
          reserve_usd: Number.isFinite(reserveUsd) ? reserveUsd : 0,
          volume_24h_usd: vol24h !== null && Number.isFinite(vol24h) ? vol24h : null,
          tx_count_5m: tx5m,
          market_regime: regime,
        });
        count += 1;

        if (this.onEvent) {
          const refClose = this.getRefCloseUsd ? this.getRefCloseUsd(pool.ticker) : null;
          const driftBps = refClose
            ? Math.round(computeDriftBps(priceUsd, refClose) * 100) / 100
            : null;
          this.onEvent({
            type: 'price_tick',
            poolAddress: addr,
            ticker: pool.ticker,
            issuer: pool.issuer,
            priceUsd,
            driftBps,
            reserveUsd: Number.isFinite(reserveUsd) ? reserveUsd : null,
            ts,
          });
        }
      }
      return count;
    } catch (err) {
      console.error('[poller] Batch snapshot error:', err instanceof Error ? err.message : err);
      return 0;
    } finally {
      this.inFlight = false;
    }
  }
}
