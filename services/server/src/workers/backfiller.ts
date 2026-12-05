import { computeDriftBps } from '@between-bells/analytics';
import type { OhlcvCandle, SwapPrint } from '@between-bells/shared';
import type { CoinGeckoRestClient } from '../coingecko/rest-client.js';
import type { BetweenBellsDb, DbPool } from '../db/database.js';

export class GapBackfiller {
  private readonly db: BetweenBellsDb;
  private readonly cg: CoinGeckoRestClient;

  constructor(db: BetweenBellsDb, cg: CoinGeckoRestClient) {
    this.db = db;
    this.cg = cg;
  }

  public async backfillPoolOhlcv(
    pool: DbPool,
    startTs: number,
    endTs: number,
    maxPages = 6
  ): Promise<number> {
    const collected = new Map<number, OhlcvCandle>();
    let cursor = endTs + 600;

    for (let page = 0; page < maxPages; page++) {
      const list = await this.cg.getPoolOhlcvMinute({
        poolAddress: pool.pool_address,
        mintAddress: pool.mint_address,
        aggregate: 5,
        limit: 1000,
        beforeTimestamp: cursor,
      });
      if (list.length === 0) break;

      let oldestTs = Infinity;
      for (const row of list) {
        const [ts, open, high, low, close, volumeUsd] = row;
        if (ts < oldestTs) oldestTs = ts;
        if (ts < startTs || ts > endTs + 300) continue;
        if (!Number.isFinite(close) || close <= 0) continue;
        collected.set(ts, {
          poolAddress: pool.pool_address,
          timeframe: '5m',
          ts,
          open,
          high,
          low,
          close,
          volumeUsd: Number.isFinite(volumeUsd) ? volumeUsd : 0,
        });
      }

      if (oldestTs <= startTs || !Number.isFinite(oldestTs)) break;
      cursor = oldestTs - 1;
    }

    const candles = [...collected.values()].sort((a, b) => a.ts - b.ts);
    this.db.upsertOhlcvBatch(candles);
    return candles.length;
  }

  public async backfillPoolTrades(pool: DbPool, refCloseUsd: number | null): Promise<number> {
    const items = await this.cg.getPoolTrades(pool.pool_address, 0);
    const prints: SwapPrint[] = [];

    for (const item of items) {
      const a = item.attributes;
      if (a.is_anomalous) continue;

      const ts = Math.floor(Date.parse(a.block_timestamp) / 1000);
      if (!Number.isFinite(ts) || ts <= 0) continue;

      const fromIsTarget = a.from_token_address === pool.mint_address;
      const toIsTarget = a.to_token_address === pool.mint_address;
      const rawPrice = fromIsTarget
        ? a.price_from_in_usd
        : toIsTarget
          ? a.price_to_in_usd
          : a.price_from_in_usd;
      const priceUsd = Number(rawPrice);
      const volumeUsd = Number(a.volume_in_usd);
      if (
        !Number.isFinite(priceUsd) ||
        priceUsd <= 0 ||
        !Number.isFinite(volumeUsd) ||
        volumeUsd <= 0
      ) {
        continue;
      }

      const tokenAmountRaw = fromIsTarget ? a.from_token_amount : a.to_token_amount;
      const tokenAmount = Number(tokenAmountRaw);
      const driftBps = refCloseUsd
        ? Math.round(computeDriftBps(priceUsd, refCloseUsd) * 100) / 100
        : null;

      prints.push({
        txHash: a.tx_hash,
        poolAddress: pool.pool_address,
        ticker: pool.ticker,
        issuer: pool.issuer,
        tokenSymbol: pool.token_symbol,
        ts,
        side: a.kind === 'sell' ? 'sell' : 'buy',
        priceUsd,
        volumeUsd,
        tokenAmount: Number.isFinite(tokenAmount) ? tokenAmount : null,
        makerAddress: a.tx_from_address,
        driftBps,
        source: 'rest_backfill',
      });
    }

    return this.db.insertSwapPrintsBatch(prints);
  }
}
