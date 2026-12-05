import { computeAnnualizedVolatility } from '@between-bells/analytics';
import { getNyParts } from '@between-bells/shared';
import type { ServerConfig } from '../config.js';

export interface DailyEquityBar {
  date: string; // YYYY-MM-DD in America/New_York
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface EquityAnchorResult {
  ticker: string;
  closeUsd: number;
  openUsd: number | null;
  nextCloseUsd: number | null;
  volatility30dAnn: number;
  sourceProvider: string;
}

export interface EquityDataProvider {
  readonly name: string;
  getDailyHistory(ticker: string, range?: string): Promise<DailyEquityBar[]>;
}

export class YahooFinanceProvider implements EquityDataProvider {
  public readonly name = 'yahoo';

  public async getDailyHistory(ticker: string, range = '3mo'): Promise<DailyEquityBar[]> {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=${encodeURIComponent(range)}&interval=1d`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        accept: 'application/json',
      },
    });
    if (!res.ok) {
      throw new Error(`Yahoo Finance HTTP ${res.status} for ${ticker}`);
    }
    const json = (await res.json()) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: {
            quote?: Array<{
              open?: Array<number | null>;
              high?: Array<number | null>;
              low?: Array<number | null>;
              close?: Array<number | null>;
              volume?: Array<number | null>;
            }>;
          };
        }>;
      };
    };

    const result = json.chart?.result?.[0];
    const timestamps = result?.timestamp ?? [];
    const quote = result?.indicators?.quote?.[0];
    if (!quote || timestamps.length === 0) {
      throw new Error(`Yahoo Finance returned empty bars for ${ticker}`);
    }

    const byDate = new Map<string, DailyEquityBar>();
    for (let i = 0; i < timestamps.length; i++) {
      const ts = timestamps[i];
      const open = quote.open?.[i];
      const high = quote.high?.[i];
      const low = quote.low?.[i];
      const close = quote.close?.[i];
      const volume = quote.volume?.[i] ?? 0;
      if (
        typeof open !== 'number' ||
        typeof close !== 'number' ||
        !Number.isFinite(open) ||
        !Number.isFinite(close) ||
        close <= 0
      ) {
        continue;
      }
      const ny = getNyParts(ts);
      byDate.set(ny.dateStr, {
        date: ny.dateStr,
        open,
        high: typeof high === 'number' && Number.isFinite(high) ? high : Math.max(open, close),
        low: typeof low === 'number' && Number.isFinite(low) ? low : Math.min(open, close),
        close,
        volume: typeof volume === 'number' && Number.isFinite(volume) ? volume : 0,
      });
    }

    return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  }
}

export class AlpacaEquityProvider implements EquityDataProvider {
  public readonly name = 'alpaca';
  private readonly apiKey: string;
  private readonly apiSecret: string;

  constructor(apiKey: string, apiSecret: string) {
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
  }

  public async getDailyHistory(ticker: string): Promise<DailyEquityBar[]> {
    const end = new Date().toISOString().slice(0, 10);
    const startDt = new Date(Date.now() - 95 * 86_400 * 1000).toISOString().slice(0, 10);
    const url = `https://data.alpaca.markets/v2/stocks/${encodeURIComponent(ticker)}/bars?timeframe=1Day&start=${startDt}&end=${end}&adjustment=split&feed=iex&limit=100`;
    const res = await fetch(url, {
      headers: {
        'APCA-API-KEY-ID': this.apiKey,
        'APCA-API-SECRET-KEY': this.apiSecret,
        accept: 'application/json',
      },
    });
    if (!res.ok) {
      throw new Error(`Alpaca HTTP ${res.status} for ${ticker}`);
    }
    const json = (await res.json()) as {
      bars?: Array<{ t: string; o: number; h: number; l: number; c: number; v: number }>;
    };
    return (json.bars ?? [])
      .map((b) => ({
        date: b.t.slice(0, 10),
        open: b.o,
        high: b.h,
        low: b.l,
        close: b.c,
        volume: b.v,
      }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }
}

export class EquityAnchorService {
  private readonly providers: EquityDataProvider[];
  private readonly cache = new Map<
    string,
    { fetchedAt: number; bars: DailyEquityBar[]; provider: string }
  >();

  constructor(config: ServerConfig) {
    const yahoo = new YahooFinanceProvider();
    const list: EquityDataProvider[] = [];
    if (config.alpacaApiKey && config.alpacaApiSecret) {
      const alpaca = new AlpacaEquityProvider(config.alpacaApiKey, config.alpacaApiSecret);
      if (config.equityProvider === 'alpaca') {
        list.push(alpaca, yahoo);
      } else {
        list.push(yahoo, alpaca);
      }
    } else {
      list.push(yahoo);
    }
    this.providers = list;
  }

  public async fetchDailyBars(
    ticker: string,
    forceRefresh = false
  ): Promise<{ bars: DailyEquityBar[]; provider: string }> {
    const cached = this.cache.get(ticker);
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < 5 * 60_000) {
      return { bars: cached.bars, provider: cached.provider };
    }

    let lastErr: Error | null = null;
    for (const provider of this.providers) {
      try {
        const bars = await provider.getDailyHistory(ticker, '3mo');
        if (bars.length > 0) {
          this.cache.set(ticker, { fetchedAt: Date.now(), bars, provider: provider.name });
          return { bars, provider: provider.name };
        }
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
    }
    throw lastErr ?? new Error(`All equity providers failed for ${ticker}`);
  }

  public async getAnchorForSession(
    ticker: string,
    closeDate: string,
    openDate: string,
    forceRefresh = false
  ): Promise<EquityAnchorResult | null> {
    const { bars, provider } = await this.fetchDailyBars(ticker, forceRefresh);
    const closeBar =
      bars.find((b) => b.date === closeDate) ?? [...bars].reverse().find((b) => b.date < closeDate);
    if (!closeBar) return null;

    const openBar = bars.find((b) => b.date === openDate) ?? null;

    // 30 trading days ending on closeBar.date
    const closeIdx = bars.findIndex((b) => b.date === closeBar.date);
    const volSlice = bars.slice(Math.max(0, closeIdx - 30), closeIdx + 1).map((b) => b.close);
    const volatility30dAnn = computeAnnualizedVolatility(volSlice);

    return {
      ticker,
      closeUsd: closeBar.close,
      openUsd: openBar ? openBar.open : null,
      nextCloseUsd: openBar ? openBar.close : null,
      volatility30dAnn,
      sourceProvider: provider,
    };
  }
}
