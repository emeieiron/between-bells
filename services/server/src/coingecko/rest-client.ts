import type { ServerConfig } from '../config.js';
import type { BetweenBellsDb } from '../db/database.js';

export interface CgPoolData {
  id: string;
  attributes: {
    address: string;
    name: string;
    base_token_price_usd: string | null;
    quote_token_price_usd: string | null;
    reserve_in_usd: string | null;
    pool_fee_percentage: string | null;
    volume_usd?: {
      m5?: string | null;
      h1?: string | null;
      h6?: string | null;
      h24?: string | null;
    };
    transactions?: {
      m5?: { buys?: number; sells?: number };
      h1?: { buys?: number; sells?: number };
      h24?: { buys?: number; sells?: number };
    };
  };
  relationships?: {
    base_token?: { data?: { id: string } };
    quote_token?: { data?: { id: string } };
    dex?: { data?: { id: string } };
  };
}

export interface CgIncludedEntity {
  id: string;
  type: string;
  attributes: {
    address?: string;
    name?: string;
    symbol?: string;
    coingecko_coin_id?: string | null;
  };
}

export interface CgTradeItem {
  id: string;
  attributes: {
    block_timestamp: string;
    tx_hash: string;
    tx_from_address: string | null;
    kind: 'buy' | 'sell';
    from_token_address: string;
    to_token_address: string;
    from_token_amount: string;
    to_token_amount: string;
    price_from_in_usd: string | null;
    price_to_in_usd: string | null;
    volume_in_usd: string | null;
    is_anomalous?: boolean;
  };
}

export interface CgTokenInfo {
  address: string;
  name: string;
  symbol: string;
  holders?: {
    count?: number | null;
    distribution_percentage?: {
      top_10?: string | null;
      '11_20'?: string | null;
      '21_40'?: string | null;
      rest?: string | null;
    };
  };
}

export class CoinGeckoRestClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly headerName: string;
  private readonly db?: BetweenBellsDb;
  private readonly warnThreshold: number;
  private lastCallMs = 0;
  private warnedToday = false;

  constructor(config: ServerConfig, db?: BetweenBellsDb) {
    this.baseUrl = config.coingeckoRestBase;
    this.apiKey = config.coingeckoApiKey;
    this.headerName = config.coingeckoTier === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key';
    this.db = db;
    this.warnThreshold = config.dailyCreditWarnThreshold;
  }

  private async rateLimit(): Promise<void> {
    // 500 RPM = 8.3 req/s; space out >= 135ms between calls to stay comfortably under burst caps
    const minIntervalMs = 135;
    const now = Date.now();
    const wait = this.lastCallMs + minIntervalMs - now;
    if (wait > 0) {
      await new Promise((r) => setTimeout(r, wait));
    }
    this.lastCallMs = Date.now();
  }

  public async get<T>(endpoint: string, maxRetries = 3): Promise<T> {
    let lastErr: Error | null = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      await this.rateLimit();
      try {
        const res = await fetch(`${this.baseUrl}${endpoint}`, {
          headers: {
            [this.headerName]: this.apiKey,
            accept: 'application/json',
          },
        });

        if (res.status === 429 || res.status >= 500) {
          this.db?.recordTelemetry('rest', 1, 1, 1);
          const backoffMs = Math.min(8000, 750 * 2 ** attempt);
          await new Promise((r) => setTimeout(r, backoffMs));
          lastErr = new Error(`CoinGecko HTTP ${res.status} on ${endpoint}`);
          continue;
        }

        if (!res.ok) {
          this.db?.recordTelemetry('rest', 1, 1, 1);
          const body = await res.text().catch(() => '');
          throw new Error(`CoinGecko HTTP ${res.status} on ${endpoint}: ${body.slice(0, 200)}`);
        }

        this.db?.recordTelemetry('rest', 1, 1, 0);
        if (this.db && !this.warnedToday) {
          const t = this.db.getTelemetryToday();
          if (t.estimatedCredits > this.warnThreshold) {
            this.warnedToday = true;
            console.warn(
              `[telemetry] Daily estimated CoinGecko credits (${t.estimatedCredits}) exceeded threshold (${this.warnThreshold})`
            );
          }
        }
        return (await res.json()) as T;
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
        if (attempt < maxRetries) {
          await new Promise((r) => setTimeout(r, 600 * 2 ** attempt));
        }
      }
    }
    throw lastErr ?? new Error(`CoinGecko request failed for ${endpoint}`);
  }

  public async ping(): Promise<{ gecko_says: string }> {
    return this.get('/ping');
  }

  public async getCoinsListWithPlatforms(): Promise<
    Array<{ id: string; symbol: string; name: string; platforms?: Record<string, string> }>
  > {
    return this.get('/coins/list?include_platform=true');
  }

  public async getCategoryMarkets(
    category: string,
    page = 1,
    perPage = 250
  ): Promise<
    Array<{
      id: string;
      symbol: string;
      name: string;
      current_price: number | null;
      total_volume: number | null;
      market_cap: number | null;
    }>
  > {
    return this.get(
      `/coins/markets?vs_currency=usd&category=${encodeURIComponent(category)}&order=volume_desc&per_page=${perPage}&page=${page}`
    );
  }

  public async getTokenPools(
    mintAddress: string,
    page = 1
  ): Promise<{ data: CgPoolData[]; included?: CgIncludedEntity[] }> {
    return this.get(
      `/onchain/networks/solana/tokens/${mintAddress}/pools?include=base_token,quote_token,dex&page=${page}`
    );
  }

  public async getTokenInfo(mintAddress: string): Promise<{ data?: { attributes?: CgTokenInfo } }> {
    return this.get(`/onchain/networks/solana/tokens/${mintAddress}/info`);
  }

  public async getPoolsMulti(
    poolAddresses: string[]
  ): Promise<{ data: CgPoolData[]; included?: CgIncludedEntity[] }> {
    const outData: CgPoolData[] = [];
    const outIncluded: CgIncludedEntity[] = [];
    // CoinGecko supports up to 30 addresses per /pools/multi call
    for (let i = 0; i < poolAddresses.length; i += 30) {
      const chunk = poolAddresses.slice(i, i + 30);
      const res = await this.get<{ data?: CgPoolData[]; included?: CgIncludedEntity[] }>(
        `/onchain/networks/solana/pools/multi/${chunk.join(',')}?include=base_token,quote_token,dex`
      );
      if (res.data) outData.push(...res.data);
      if (res.included) outIncluded.push(...res.included);
    }
    return { data: outData, included: outIncluded };
  }

  public async getPoolOhlcvMinute(params: {
    poolAddress: string;
    mintAddress: string;
    aggregate?: 1 | 5 | 15;
    limit?: number;
    beforeTimestamp?: number;
  }): Promise<Array<[number, number, number, number, number, number]>> {
    const qs = new URLSearchParams({
      aggregate: String(params.aggregate ?? 5),
      limit: String(params.limit ?? 1000),
      currency: 'usd',
      token: params.mintAddress,
    });
    if (params.beforeTimestamp !== undefined) {
      qs.set('before_timestamp', String(params.beforeTimestamp));
    }
    const res = await this.get<{
      data?: {
        attributes?: { ohlcv_list?: Array<[number, number, number, number, number, number]> };
      };
    }>(`/onchain/networks/solana/pools/${params.poolAddress}/ohlcv/minute?${qs.toString()}`);
    return res.data?.attributes?.ohlcv_list ?? [];
  }

  public async getPoolTrades(poolAddress: string, minVolumeUsd = 0): Promise<CgTradeItem[]> {
    const qs = new URLSearchParams({
      trade_volume_in_usd_greater_than: String(minVolumeUsd),
    });
    const res = await this.get<{ data?: CgTradeItem[] }>(
      `/onchain/networks/solana/pools/${poolAddress}/trades?${qs.toString()}`
    );
    return res.data ?? [];
  }
}
