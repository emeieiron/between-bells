import {
  computeAnnualizedVolatility,
  computeDriftBps,
  median,
  round,
} from '@between-bells/analytics';
import {
  getClosureWindowForCloseDate,
  getMarketClockState,
  getMarketRegimeAt,
  getNyParts,
  type OhlcvCandle,
  type SwapPrint,
} from '@between-bells/shared';
import {
  D1Store,
  type DbBenchmarkCandle,
  type DbJupiterDepth,
  type DbPool,
  type DbPoolBaseline,
  type DbPoolSnapshot,
} from './d1-store.js';
import { WorkerMetricsService } from './metrics-service.js';
import {
  checkAndPostMicrostructureAlerts,
  postOpeningSettlementToTelegram,
  postSundayPreFuturesToTelegram,
} from './telegram.js';

const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const JUPITER_QUOTE_BASE = 'https://lite-api.jup.ag/swap/v1/quote';
const MACRO_BENCHMARK_SYMBOLS = ['BTC-USD', 'ES=F', 'NQ=F', 'GC=F'] as const;

type CronEnv = Env & {
  COINGECKO_PRO_API_KEY: string;
  ALPACA_API_KEY?: string;
  ALPACA_API_SECRET?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHANNEL_ID?: string;
};

interface CgMultiPool {
  attributes: {
    address: string;
    base_token_price_usd: string | null;
    quote_token_price_usd: string | null;
    reserve_in_usd: string | null;
    volume_usd?: { h24?: string | null };
    transactions?: { m5?: { buys?: number; sells?: number } };
  };
}

interface CgTrade {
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

async function cgFetch<T>(
  baseUrl: string,
  apiKey: string,
  path: string,
  counters: { calls: number; errors: number }
): Promise<T | null> {
  counters.calls += 1;
  try {
    const res = await fetch(`${baseUrl}${path}`, {
      headers: {
        'x-cg-pro-api-key': apiKey,
        accept: 'application/json',
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      counters.errors += 1;
      console.warn(JSON.stringify({ event: 'cg_http_error', path, status: res.status }));
      return null;
    }
    return (await res.json()) as T;
  } catch (err) {
    counters.errors += 1;
    console.warn(
      JSON.stringify({
        event: 'cg_fetch_error',
        path,
        error: err instanceof Error ? err.message : String(err),
      })
    );
    return null;
  }
}

interface EquityAnchorResult {
  closeUsd: number;
  closeDateExact: boolean;
  openUsd: number | null;
  nextCloseUsd: number | null;
  volatility30dAnn: number;
  provider: 'yahoo' | 'alpaca';
}

async function fetchYahooAnchor(
  ticker: string,
  closeDate: string,
  openDate: string
): Promise<EquityAnchorResult | null> {
  try {
    const res = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=3mo&interval=1d`,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; BetweenBells/1.0)',
          accept: 'application/json',
        },
        signal: AbortSignal.timeout(8_000),
      }
    );
    if (!res.ok) {
      console.warn(
        JSON.stringify({ event: 'yahoo_anchor_http_error', ticker, status: res.status })
      );
      return null;
    }
    const json = (await res.json()) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: {
            quote?: Array<{
              open?: Array<number | null>;
              close?: Array<number | null>;
            }>;
          };
        }>;
      };
    };
    const r = json.chart?.result?.[0];
    const ts = r?.timestamp ?? [];
    const q = r?.indicators?.quote?.[0];
    if (!q || ts.length === 0) return null;

    // Deduplicate by ET trading date keeping the latest bar (Yahoo occasionally duplicates today's live bar)
    const byDate = new Map<string, { date: string; open: number; close: number }>();
    for (let i = 0; i < ts.length; i++) {
      const o = q.open?.[i];
      const c = q.close?.[i];
      if (typeof o === 'number' && typeof c === 'number' && Number.isFinite(c) && c > 0) {
        const d = getNyParts(ts[i]).dateStr;
        byDate.set(d, { date: d, open: o, close: c });
      }
    }
    const bars = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
    const exactCloseBar = bars.find((b) => b.date === closeDate) ?? null;
    const closeBar = exactCloseBar ?? [...bars].reverse().find((b) => b.date < closeDate);
    if (!closeBar) return null;

    const openBar = bars.find((b) => b.date === openDate) ?? null;
    const idx = bars.findIndex((b) => b.date === closeBar.date);
    const volSlice = bars.slice(Math.max(0, idx - 30), idx + 1).map((b) => b.close);

    return {
      closeUsd: closeBar.close,
      closeDateExact: exactCloseBar !== null,
      openUsd: openBar ? openBar.open : null,
      nextCloseUsd: openBar ? openBar.close : null,
      volatility30dAnn: computeAnnualizedVolatility(volSlice),
      provider: 'yahoo',
    };
  } catch (err) {
    console.warn(
      JSON.stringify({
        event: 'yahoo_anchor_error',
        ticker,
        error: err instanceof Error ? err.message : String(err),
      })
    );
    return null;
  }
}

async function fetchAlpacaAnchor(
  env: CronEnv,
  ticker: string,
  closeDate: string,
  openDate: string
): Promise<EquityAnchorResult | null> {
  if (!env.ALPACA_API_KEY || !env.ALPACA_API_SECRET) return null;
  try {
    const start = new Date(Date.now() - 75 * 86_400_000).toISOString().slice(0, 10);
    const url = `https://data.alpaca.markets/v2/stocks/${encodeURIComponent(ticker)}/bars?timeframe=1Day&start=${start}&adjustment=split&limit=100`;
    const res = await fetch(url, {
      headers: {
        'APCA-API-KEY-ID': env.ALPACA_API_KEY,
        'APCA-API-SECRET-KEY': env.ALPACA_API_SECRET,
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { bars?: Array<{ t: string; o: number; c: number }> };
    const bars = (json.bars ?? [])
      .map((b) => ({ date: b.t.slice(0, 10), open: b.o, close: b.c }))
      .filter((b) => Number.isFinite(b.close) && b.close > 0)
      .sort((a, b) => a.date.localeCompare(b.date));
    const exactCloseBar = bars.find((b) => b.date === closeDate) ?? null;
    const closeBar = exactCloseBar ?? [...bars].reverse().find((b) => b.date < closeDate);
    if (!closeBar) return null;
    const openBar = bars.find((b) => b.date === openDate) ?? null;
    const idx = bars.findIndex((b) => b.date === closeBar.date);
    const volSlice = bars.slice(Math.max(0, idx - 30), idx + 1).map((b) => b.close);
    return {
      closeUsd: closeBar.close,
      closeDateExact: exactCloseBar !== null,
      openUsd: openBar ? openBar.open : null,
      nextCloseUsd: openBar ? openBar.close : null,
      volatility30dAnn: computeAnnualizedVolatility(volSlice),
      provider: 'alpaca',
    };
  } catch {
    return null;
  }
}

async function fetchEquityAnchor(
  env: CronEnv,
  ticker: string,
  closeDate: string,
  openDate: string
): Promise<EquityAnchorResult | null> {
  const yahoo = await fetchYahooAnchor(ticker, closeDate, openDate);
  if (yahoo) return yahoo;
  return fetchAlpacaAnchor(env, ticker, closeDate, openDate);
}

/**
 * Fetches decimal-agnostic executable depth from Jupiter /quote for a Solana token mint:
 * - roundTrip1kBps: all-in $1K buy -> immediate sell-back cost (2 × half-spread + fee)
 * - roundTrip10kBps: all-in $10K buy -> immediate sell-back cost (No-Arb Friction Band)
 * - buyImpact10kBps & buyImpact25kBps: marginal buy slippage vs $1K ask quote
 */
async function probeJupiterDepth(
  pool: DbPool,
  nowTs: number,
  regime: string
): Promise<DbJupiterDepth | null> {
  const quote = async (inputMint: string, outputMint: string, amount: string) => {
    try {
      const res = await fetch(
        `${JUPITER_QUOTE_BASE}?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount}&slippageBps=500`,
        { signal: AbortSignal.timeout(5_000) }
      );
      if (!res.ok) return null;
      return (await res.json()) as { outAmount?: string; priceImpactPct?: string };
    } catch {
      return null;
    }
  };

  const b1k = await quote(USDC_MINT, pool.mint_address, '1000000000');
  if (!b1k?.outAmount || Number(b1k.outAmount) <= 0) return null;

  const [s1k, b10k, b25k] = await Promise.all([
    quote(pool.mint_address, USDC_MINT, b1k.outAmount),
    quote(USDC_MINT, pool.mint_address, '10000000000'),
    quote(USDC_MINT, pool.mint_address, '25000000000'),
  ]);
  if (!s1k?.outAmount || !b10k?.outAmount || Number(b10k.outAmount) <= 0) return null;

  const s10k = await quote(pool.mint_address, USDC_MINT, b10k.outAmount);
  if (!s10k?.outAmount) return null;

  const rt1k = ((1_000_000_000 - Number(s1k.outAmount)) / 1_000_000_000) * 10_000;
  const rt10k = ((10_000_000_000 - Number(s10k.outAmount)) / 10_000_000_000) * 10_000;
  const imp10k = ((Number(b1k.outAmount) * 10) / Number(b10k.outAmount) - 1) * 10_000;
  const imp25k =
    b25k?.outAmount && Number(b25k.outAmount) > 0
      ? ((Number(b1k.outAmount) * 25) / Number(b25k.outAmount) - 1) * 10_000
      : null;

  if (!Number.isFinite(rt1k) || !Number.isFinite(rt10k) || rt1k < 0 || rt10k < 0) return null;

  return {
    pool_address: pool.pool_address,
    ts: nowTs,
    round_trip_1k_bps: round(rt1k, 1),
    round_trip_10k_bps: round(rt10k, 1),
    buy_impact_10k_bps: Number.isFinite(imp10k) ? round(Math.max(0, imp10k), 1) : null,
    buy_impact_25k_bps:
      imp25k !== null && Number.isFinite(imp25k) ? round(Math.max(0, imp25k), 1) : null,
    market_regime: regime,
  };
}

/** Fetches 5-minute macro or extended-hours equity bars (includePrePost=true) from Yahoo Finance. */
async function fetchBenchmark5m(symbol: string): Promise<DbBenchmarkCandle[]> {
  try {
    const res = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=5d&interval=5m&includePrePost=true`,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; BetweenBells/1.0)',
          accept: 'application/json',
        },
        signal: AbortSignal.timeout(7_000),
      }
    );
    if (!res.ok) return [];
    const json = (await res.json()) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: { quote?: Array<{ close?: Array<number | null> }> };
        }>;
      };
    };
    const r = json.chart?.result?.[0];
    const ts = r?.timestamp ?? [];
    const closes = r?.indicators?.quote?.[0]?.close ?? [];
    const out: DbBenchmarkCandle[] = [];
    // Ingest full 5-day 5m window (conditional upsert skips unchanged bars while self-healing gaps)
    for (let i = 0; i < ts.length; i++) {
      const c = closes[i];
      if (typeof c === 'number' && Number.isFinite(c) && c > 0) {
        out.push({ symbol, ts: ts[i], close: c });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * 1-minute Elastic Cron Ingestion Handler (Paid D1 + CoinGecko-Efficient):
 * 1. Session anchoring FIRST (strict closeDate validation — up to 7 tickers/min so all 14 anchor in ~2 min)
 * 2. Chunked /pools/multi snapshot for ALL active pools every 5 minutes (aligns with 5m candles; 78 weekday baseline samples/day)
 * 3. Activity-aware rotating slice of 5 pools: 5m OHLCV (limit=12) + /trades (>= $1) every 1m off-hours/settling
 *    (every 3m during quiet REGULAR_HOURS afternoon); skips idle pools (tx_count_5m === 0) except on every 3rd visit (~14m safety sweep)
 * 4. Rotating slice of 2 pools every minute: live Jupiter /quote executable depth ($1K/$10K/$25K; full 23-pool sweep every ~12 min)
 * 5. Rotating slice of 2 symbols every minute: Yahoo 5m macro (BTC-USD, ES=F, NQ=F, GC=F) & extended-hours equity benchmarks
 * 6. Two-stage settlement: live -> settling (at 09:35 ET, refreshes every 5m) -> settled (at openTs + 4h)
 * 7. Active live session metrics refreshed every 2m + Sunday 18:00 ET Pre-Futures RSS/Telegram digest + daily pool_baselines & 180d/365d retention
 */
export async function runCronIngestion(env: CronEnv, scheduledTimeMs: number): Promise<void> {
  const apiKey = env.COINGECKO_PRO_API_KEY;
  if (!apiKey) {
    console.error(JSON.stringify({ event: 'cron_skip', reason: 'missing COINGECKO_PRO_API_KEY' }));
    return;
  }

  const store = new D1Store(env.DB);
  const metrics = new WorkerMetricsService(store);
  const nowTs = Math.floor(scheduledTimeMs / 1000);
  const minuteBucket = Math.floor(nowTs / 60);
  const clock = getMarketClockState(nowTs);
  const regime = getMarketRegimeAt(nowTs);
  const ny = getNyParts(nowTs);

  const [pools, instruments] = await Promise.all([store.getActivePools(), store.getInstruments()]);
  if (pools.length === 0) return;

  const cgCounters = { calls: 0, errors: 0 };
  let yahooBudget = 7;

  // 1. Anchor active closure BEFORE ingesting prints so early-session swaps always get accurate drift_bps
  if (clock.activeClosure) {
    const win = clock.activeClosure;
    const existingSess = await store.getSession(win.sessionId);
    if (!existingSess) {
      await store.upsertSession(win, 'live');
    }
    const existingRefs = new Map(
      (await store.getReferencePrices(win.sessionId)).map((r) => [r.ticker, r])
    );
    const secsSinceClose = nowTs - win.closeTs;
    for (const inst of instruments) {
      if (yahooBudget <= 0) break;
      const existing = existingRefs.get(inst.ticker);
      // Skip if already anchored with an exact closeDate bar (re-poll provisional anchors once close settles)
      if (existing && !existing.source_provider.endsWith('_provisional')) continue;
      yahooBudget -= 1;
      const anchor = await fetchEquityAnchor(env, inst.ticker, win.closeDate, win.openDate);
      if (anchor) {
        // Reject stale yesterday-close fallback during the first 60 minutes after close unless exact close arrived
        if (!anchor.closeDateExact && secsSinceClose < 3600) {
          continue;
        }
        await store.upsertReferencePrice({
          session_id: win.sessionId,
          ticker: inst.ticker,
          close_usd: anchor.closeUsd,
          open_usd: anchor.openUsd,
          next_close_usd: anchor.nextCloseUsd,
          volatility_30d_ann: anchor.volatility30dAnn,
          source_provider: anchor.closeDateExact
            ? anchor.provider
            : `${anchor.provider}_provisional`,
          captured_at: nowTs,
        });
        await store.updateInstrumentVolatility(inst.ticker, anchor.volatility30dAnn);
      }
    }
  }

  // 2. Chunked /pools/multi snapshot for ALL active pools every 5 minutes (aligns with 5m candle grid & avoids 5x weekend scan bloat)
  const byAddr = new Map<string, DbPool>(pools.map((p) => [p.pool_address, p]));
  const snaps: DbPoolSnapshot[] = [];
  if (minuteBucket % 5 === 0) {
    for (let i = 0; i < pools.length; i += 30) {
      const chunk = pools.slice(i, i + 30);
      const addrs = chunk.map((p) => p.pool_address).join(',');
      const multi = await cgFetch<{ data?: CgMultiPool[] }>(
        env.COINGECKO_REST_BASE,
        apiKey,
        `/onchain/networks/solana/pools/multi/${addrs}`,
        cgCounters
      );
      for (const item of multi?.data ?? []) {
        const pool = byAddr.get(item.attributes.address);
        if (!pool) continue;
        const priceUsd = Number(
          pool.is_base_target === 1
            ? item.attributes.base_token_price_usd
            : item.attributes.quote_token_price_usd
        );
        const reserveUsd = Number(item.attributes.reserve_in_usd ?? 0);
        if (!Number.isFinite(priceUsd) || priceUsd <= 0) continue;
        snaps.push({
          pool_address: pool.pool_address,
          ts: nowTs,
          price_usd: priceUsd,
          reserve_usd: Number.isFinite(reserveUsd) ? reserveUsd : 0,
          volume_24h_usd: item.attributes.volume_usd?.h24
            ? Number(item.attributes.volume_usd.h24)
            : null,
          tx_count_5m:
            (item.attributes.transactions?.m5?.buys ?? 0) +
            (item.attributes.transactions?.m5?.sells ?? 0),
          market_regime: regime,
        });
      }
    }
    await store.insertSnapshotsBatch(snaps);
  }

  // Load sessions once (used for priority cadence check + settlement lifecycle below)
  const allSessions = await store.getSessions();
  const hasSettlingSession = allSessions.some((s) => s.status === 'settling');
  const isHighPriorityWindow = Boolean(clock.activeClosure) || hasSettlingSession;
  const ohlcvCadence = isHighPriorityWindow ? 1 : 3;

  // 3. Activity-aware rotating slice of 5 pools: every 1m off-hours/settling (every 3m quiet afternoon);
  //    skips idle pools (tx_count_5m === 0) except on every 3rd pool visit (~14m safety sweep; limit=12 covers 60m)
  const candlesToUpsert: OhlcvCandle[] = [];
  const printsToInsert: SwapPrint[] = [];
  let skippedIdlePools = 0;
  if (minuteBucket % ohlcvCadence === 0) {
    const sliceSize = 5;
    const tickIndex = Math.floor(minuteBucket / ohlcvCadence);
    const baseSlot = tickIndex * sliceSize;

    const latestSnaps =
      snaps.length > 0
        ? new Map(snaps.map((s) => [s.pool_address, s]))
        : await store.getLatestSnapshotsAllPools();

    const activeSessionId = clock.activeClosure?.sessionId ?? clock.lastCompletedClosure.sessionId;
    const refMap = new Map(
      (await store.getReferencePrices(activeSessionId)).map((r) => [r.ticker, r.close_usd])
    );

    for (let i = 0; i < Math.min(sliceSize, pools.length); i++) {
      const slot = baseSlot + i;
      const pool = pools[slot % pools.length];
      const visitNumber = Math.floor(slot / pools.length);
      const lastSnap = latestSnaps.get(pool.pool_address);
      const isSnapFresh = lastSnap !== undefined && nowTs - lastSnap.ts <= 600;
      const hasRecentTx = !isSnapFresh || (lastSnap.tx_count_5m ?? 0) > 0;
      const isSafetySweep = visitNumber % 3 === 0;

      if (!hasRecentTx && !isSafetySweep) {
        skippedIdlePools += 1;
        continue;
      }

      const ohlcv = await cgFetch<{
        data?: {
          attributes?: { ohlcv_list?: Array<[number, number, number, number, number, number]> };
        };
      }>(
        env.COINGECKO_REST_BASE,
        apiKey,
        `/onchain/networks/solana/pools/${pool.pool_address}/ohlcv/minute?aggregate=5&limit=12&currency=usd&token=${pool.mint_address}`,
        cgCounters
      );
      for (const row of ohlcv?.data?.attributes?.ohlcv_list ?? []) {
        const [ts, open, high, low, close, volumeUsd] = row;
        if (Number.isFinite(close) && close > 0) {
          candlesToUpsert.push({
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
      }

      const trades = await cgFetch<{ data?: CgTrade[] }>(
        env.COINGECKO_REST_BASE,
        apiKey,
        `/onchain/networks/solana/pools/${pool.pool_address}/trades?trade_volume_in_usd_greater_than=1`,
        cgCounters
      );
      const refClose = refMap.get(pool.ticker) ?? null;
      for (const t of (trades?.data ?? []).slice(0, 100)) {
        const a = t.attributes;
        if (a.is_anomalous) continue;
        const ts = Math.floor(Date.parse(a.block_timestamp) / 1000);
        const fromIsTarget = a.from_token_address === pool.mint_address;
        const toIsTarget = a.to_token_address === pool.mint_address;
        const priceUsd = Number(
          fromIsTarget ? a.price_from_in_usd : toIsTarget ? a.price_to_in_usd : a.price_from_in_usd
        );
        const volumeUsd = Number(a.volume_in_usd);
        if (
          !Number.isFinite(ts) ||
          !Number.isFinite(priceUsd) ||
          priceUsd <= 0 ||
          !Number.isFinite(volumeUsd) ||
          volumeUsd < 1
        ) {
          continue;
        }
        printsToInsert.push({
          txHash: a.tx_hash,
          poolAddress: pool.pool_address,
          ticker: pool.ticker,
          issuer: pool.issuer,
          tokenSymbol: pool.token_symbol,
          ts,
          side: a.kind === 'sell' ? 'sell' : 'buy',
          priceUsd,
          volumeUsd,
          tokenAmount: Number.isFinite(
            Number(fromIsTarget ? a.from_token_amount : a.to_token_amount)
          )
            ? Number(fromIsTarget ? a.from_token_amount : a.to_token_amount)
            : null,
          makerAddress: a.tx_from_address,
          driftBps: refClose ? Math.round(computeDriftBps(priceUsd, refClose) * 100) / 100 : null,
          source: 'rest_backfill',
        });
      }
    }

    await store.upsertOhlcvBatch(candlesToUpsert);
    await store.insertSwapPrintsBatch(printsToInsert);
  }

  // 4. Rotating slice of 2 pools every minute: Live Jupiter /quote executable depth (all 23 pools every ~12 min)
  const jupStart = (minuteBucket * 2) % pools.length;
  const jupSlice = [pools[jupStart], pools[(jupStart + 1) % pools.length]];
  const jupResults = await Promise.all(jupSlice.map((p) => probeJupiterDepth(p, nowTs, regime)));
  const validJup = jupResults.filter((j): j is DbJupiterDepth => j !== null);
  await store.insertJupiterDepthBatch(validJup);

  // 5. Rotating slice of 2 macro/equity 5m benchmarks every minute (full sweep every 7m regular / 9m off-hours)
  const benchUniverse =
    regime === 'REGULAR_HOURS'
      ? instruments.map((i) => i.ticker)
      : [...MACRO_BENCHMARK_SYMBOLS, ...instruments.map((i) => i.ticker)];
  if (benchUniverse.length > 0) {
    const bStart = (minuteBucket * 2) % benchUniverse.length;
    const bSyms = [benchUniverse[bStart], benchUniverse[(bStart + 1) % benchUniverse.length]];
    const bBatches = await Promise.all(bSyms.map((sym) => fetchBenchmark5m(sym)));
    await store.upsertBenchmarkCandlesBatch(bBatches.flat());
  }

  // 6. Two-stage settlement: live -> settling (at open_ts + 300s, grace cap open_ts + 3600s) -> settled (at open_ts + 4h + 600s)
  const readyToSettle = allSessions.filter((s) => s.status === 'live' && nowTs >= s.open_ts + 300);
  for (const s of readyToSettle) {
    const win = getClosureWindowForCloseDate(s.close_date);
    const existingRefs = new Map(
      (await store.getReferencePrices(win.sessionId)).map((r) => [r.ticker, r])
    );
    let missingOpen = 0;
    for (const inst of instruments) {
      const ref = existingRefs.get(inst.ticker);
      if (ref && ref.open_usd !== null) continue;
      missingOpen += 1;
      if (yahooBudget <= 0) continue;
      yahooBudget -= 1;
      const anchor = await fetchEquityAnchor(env, inst.ticker, win.closeDate, win.openDate);
      if (anchor) {
        await store.upsertReferencePrice({
          session_id: win.sessionId,
          ticker: inst.ticker,
          close_usd: anchor.closeUsd,
          open_usd: anchor.openUsd,
          next_close_usd: anchor.nextCloseUsd,
          volatility_30d_ann: anchor.volatility30dAnn,
          source_provider: anchor.provider,
          captured_at: nowTs,
        });
        if (anchor.openUsd !== null) missingOpen -= 1;
      }
    }
    const pastGrace = nowTs >= s.open_ts + 3600;
    if (missingOpen === 0 || pastGrace) {
      // Transition to 'settling' first so post-open 4h convergence keeps updating as OHLCV & spot flow in
      await store.upsertSession(win, 'settling');
      await metrics.recomputeSession(win.sessionId);
      try {
        await postOpeningSettlementToTelegram(env, store, metrics, win.sessionId);
      } catch (err) {
        console.warn(JSON.stringify({ event: 'tg_settlement_error', error: String(err) }));
      }
      console.log(
        JSON.stringify({ event: 'session_settling', sessionId: win.sessionId, missingOpen })
      );
    }
  }

  // Periodically refresh 'settling' sessions and finalize to 'settled' after 4h post-open window closes
  const settlingSessions = allSessions.filter((s) => s.status === 'settling');
  for (const s of settlingSessions) {
    const win = getClosureWindowForCloseDate(s.close_date);
    if (nowTs >= s.open_ts + 4 * 3600 + 600) {
      await store.upsertSession(win, 'settled');
      await metrics.recomputeSession(win.sessionId);
      console.log(JSON.stringify({ event: 'session_settled', sessionId: win.sessionId }));
    } else if (minuteBucket % 5 === 0) {
      await metrics.recomputeSession(win.sessionId);
    }
  }

  // 7. Refresh active live session metrics every 2 minutes + Sunday 18:00 ET Pre-Futures RSS & Telegram digest + anomaly alerts
  if (clock.activeClosure) {
    if (minuteBucket % 2 === 0) {
      await metrics.recomputeSession(clock.activeClosure.sessionId);
      try {
        await checkAndPostMicrostructureAlerts(env, store, metrics, clock.activeClosure.sessionId);
      } catch (err) {
        console.warn(JSON.stringify({ event: 'tg_alert_error', error: String(err) }));
      }
    }
    const { darkStartTs, darkEndTs, sessionId } = clock.activeClosure;
    if (darkEndTs > darkStartTs && nowTs >= darkEndTs - 300 && nowTs <= darkEndTs + 900) {
      await metrics.publishSundayPreFuturesDigest(sessionId);
      try {
        await postSundayPreFuturesToTelegram(env, store, metrics, sessionId);
      } catch (err) {
        console.warn(JSON.stringify({ event: 'tg_prefutures_error', error: String(err) }));
      }
    }
  }

  // 8. Daily maintenance at 16:05 ET: precompute pool_baselines + prune old snapshots/prints
  if (ny.hour === 16 && ny.minute === 5) {
    const [wkReserves, wkJup] = await Promise.all([
      store.getAllWeekdayBaselineReserves(nowTs - 14 * 86_400, nowTs),
      store.getAllWeekdayJupiterRt10k(nowTs - 14 * 86_400, nowTs),
    ]);
    const baselines: DbPoolBaseline[] = pools.map((p) => {
      const rVals = wkReserves.get(p.pool_address) ?? [];
      const jVals = wkJup.get(p.pool_address) ?? [];
      return {
        pool_address: p.pool_address,
        as_of_date: ny.dateStr,
        weekday_median_reserve_usd: rVals.length ? Math.round(median(rVals)!) : null,
        weekday_median_rt10k_bps: jVals.length ? round(median(jVals)!, 1) : null,
        sample_count: rVals.length,
        updated_at: nowTs,
      };
    });
    await store.upsertPoolBaselinesBatch(baselines);
    await store.pruneOldRows(nowTs);
    console.log(
      JSON.stringify({
        event: 'daily_baselines_and_prune',
        date: ny.dateStr,
        pools: baselines.length,
      })
    );
  }

  if (cgCounters.calls > 0) {
    await store.recordTelemetry('rest', cgCounters.calls, cgCounters.calls, cgCounters.errors);
  }

  console.log(
    JSON.stringify({
      event: 'cron_tick',
      regime,
      snapshots: snaps.length,
      candles: candlesToUpsert.length,
      prints: printsToInsert.length,
      skippedIdlePools,
      jupiterProbes: validJup.length,
      cgCalls: cgCounters.calls,
      activeSession: clock.activeClosure?.sessionId ?? null,
    })
  );
}
