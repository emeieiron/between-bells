import {
  getClosureWindowForCloseDate,
  getMarketClockState,
  getMarketRegimeAt,
  getNyParts,
  type OhlcvCandle,
  type SwapPrint,
} from '@between-bells/shared';
import { computeAnnualizedVolatility, computeDriftBps } from '@between-bells/analytics';
import { D1Store, type DbPool, type DbPoolSnapshot } from './d1-store.js';
import { WorkerMetricsService } from './metrics-service.js';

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
    });
    if (!res.ok) {
      counters.errors += 1;
      return null;
    }
    return (await res.json()) as T;
  } catch {
    counters.errors += 1;
    return null;
  }
}

async function fetchYahooAnchor(
  ticker: string,
  closeDate: string,
  openDate: string
): Promise<{
  closeUsd: number;
  openUsd: number | null;
  nextCloseUsd: number | null;
  volatility30dAnn: number;
} | null> {
  try {
    const res = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=3mo&interval=1d`,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; BetweenBells/1.0)',
          accept: 'application/json',
        },
      }
    );
    if (!res.ok) return null;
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

    const bars: Array<{ date: string; open: number; close: number }> = [];
    for (let i = 0; i < ts.length; i++) {
      const o = q.open?.[i];
      const c = q.close?.[i];
      if (typeof o === 'number' && typeof c === 'number' && Number.isFinite(c) && c > 0) {
        bars.push({ date: getNyParts(ts[i]).dateStr, open: o, close: c });
      }
    }
    const closeBar =
      bars.find((b) => b.date === closeDate) ?? [...bars].reverse().find((b) => b.date < closeDate);
    if (!closeBar) return null;

    const openBar = bars.find((b) => b.date === openDate) ?? null;
    const idx = bars.findIndex((b) => b.date === closeBar.date);
    const volSlice = bars.slice(Math.max(0, idx - 30), idx + 1).map((b) => b.close);

    return {
      closeUsd: closeBar.close,
      openUsd: openBar ? openBar.open : null,
      nextCloseUsd: openBar ? openBar.close : null,
      volatility30dAnn: computeAnnualizedVolatility(volSlice),
    };
  } catch {
    return null;
  }
}

/**
 * 1-minute Cron Ingestion Handler (Subrequest-Budgeted for Cloudflare Workers):
 * - 1 subrequest: /pools/multi for ALL 23 pools -> pool_snapshots (builds weekday baseline + live reserves)
 * - 12 subrequests: rotating slice of 6 pools -> 5m OHLCV (limit=24) + recent /trades
 * - Up to 4 subrequests: rotating Yahoo Finance equity anchor/settlement when sessions open/settle
 * Total <= 17 subrequests per invocation (comfortably inside Free plan 50-subrequest limit).
 */
export async function runCronIngestion(
  env: Env & { COINGECKO_PRO_API_KEY: string },
  scheduledTimeMs: number
): Promise<void> {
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

  const pools = await store.getActivePools();
  if (pools.length === 0) return;
  const cgCounters = { calls: 0, errors: 0 };

  // 1. Batch /pools/multi snapshot for ALL active pools (1 REST call)
  const addrs = pools.map((p) => p.pool_address).join(',');
  const multi = await cgFetch<{ data?: CgMultiPool[] }>(
    env.COINGECKO_REST_BASE,
    apiKey,
    `/onchain/networks/solana/pools/multi/${addrs}`,
    cgCounters
  );

  const byAddr = new Map<string, DbPool>(pools.map((p) => [p.pool_address, p]));
  const snaps: DbPoolSnapshot[] = [];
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
      volume_24h_usd: item.attributes.volume_usd?.h24 ? Number(item.attributes.volume_usd.h24) : null,
      tx_count_5m:
        (item.attributes.transactions?.m5?.buys ?? 0) +
        (item.attributes.transactions?.m5?.sells ?? 0),
      market_regime: regime,
    });
  }
  await store.insertSnapshotsBatch(snaps);

  // 2. Rotating slice of 4 pools for 5m OHLCV + recent /trades (all 23 pools updated every 6 min; <= 9 REST calls/min)
  const sliceSize = 4;
  const startIdx = (minuteBucket * sliceSize) % pools.length;
  const slicePools: DbPool[] = [];
  for (let i = 0; i < Math.min(sliceSize, pools.length); i++) {
    slicePools.push(pools[(startIdx + i) % pools.length]);
  }

  const activeSessionId = clock.activeClosure?.sessionId ?? clock.lastCompletedClosure.sessionId;
  const refMap = new Map(
    (await store.getReferencePrices(activeSessionId)).map((r) => [r.ticker, r.close_usd])
  );

  const candlesToUpsert: OhlcvCandle[] = [];
  const printsToInsert: SwapPrint[] = [];

  for (const pool of slicePools) {
    const ohlcv = await cgFetch<{
      data?: { attributes?: { ohlcv_list?: Array<[number, number, number, number, number, number]> } };
    }>(
      env.COINGECKO_REST_BASE,
      apiKey,
      `/onchain/networks/solana/pools/${pool.pool_address}/ohlcv/minute?aggregate=5&limit=24&currency=usd&token=${pool.mint_address}`,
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
      `/onchain/networks/solana/pools/${pool.pool_address}/trades?trade_volume_in_usd_greater_than=0`,
      cgCounters
    );
    const refClose = refMap.get(pool.ticker) ?? null;
    for (const t of (trades?.data ?? []).slice(0, 60)) {
      const a = t.attributes;
      if (a.is_anomalous) continue;
      const ts = Math.floor(Date.parse(a.block_timestamp) / 1000);
      const fromIsTarget = a.from_token_address === pool.mint_address;
      const toIsTarget = a.to_token_address === pool.mint_address;
      const priceUsd = Number(
        fromIsTarget ? a.price_from_in_usd : toIsTarget ? a.price_to_in_usd : a.price_from_in_usd
      );
      const volumeUsd = Number(a.volume_in_usd);
      if (!Number.isFinite(ts) || !Number.isFinite(priceUsd) || priceUsd <= 0 || !Number.isFinite(volumeUsd)) {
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
        tokenAmount: Number.isFinite(Number(fromIsTarget ? a.from_token_amount : a.to_token_amount))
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

  // 3. Session Lifecycle: anchor new active closures & settle completed ones (max 4 Yahoo fetches/min)
  const instruments = await store.getInstruments();
  let yahooBudget = 4;

  if (clock.activeClosure) {
    const win = clock.activeClosure;
    const existingSess = await store.getSession(win.sessionId);
    if (!existingSess) {
      await store.upsertSession(win, 'live');
    }
    const existingRefs = new Map(
      (await store.getReferencePrices(win.sessionId)).map((r) => [r.ticker, r])
    );
    for (const inst of instruments) {
      if (yahooBudget <= 0) break;
      if (existingRefs.has(inst.ticker)) continue;
      yahooBudget -= 1;
      const anchor = await fetchYahooAnchor(inst.ticker, win.closeDate, win.openDate);
      if (anchor) {
        await store.upsertReferencePrice({
          session_id: win.sessionId,
          ticker: inst.ticker,
          close_usd: anchor.closeUsd,
          open_usd: anchor.openUsd,
          next_close_usd: anchor.nextCloseUsd,
          volatility_30d_ann: anchor.volatility30dAnn,
          source_provider: 'yahoo',
          captured_at: nowTs,
        });
        await store.updateInstrumentVolatility(inst.ticker, anchor.volatility30dAnn);
      }
    }
  }

  // Settle any live sessions past open_ts + 300s
  const liveSessions = (await store.getSessions()).filter(
    (s) => s.status === 'live' && nowTs >= s.open_ts + 300
  );
  for (const s of liveSessions) {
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
      const anchor = await fetchYahooAnchor(inst.ticker, win.closeDate, win.openDate);
      if (anchor) {
        await store.upsertReferencePrice({
          session_id: win.sessionId,
          ticker: inst.ticker,
          close_usd: anchor.closeUsd,
          open_usd: anchor.openUsd,
          next_close_usd: anchor.nextCloseUsd,
          volatility_30d_ann: anchor.volatility30dAnn,
          source_provider: 'yahoo',
          captured_at: nowTs,
        });
        if (anchor.openUsd !== null) missingOpen -= 1;
      }
    }
    if (missingOpen === 0) {
      await store.upsertSession(win, 'settled');
      await metrics.recomputeSession(win.sessionId);
      console.log(JSON.stringify({ event: 'session_settled', sessionId: win.sessionId }));
    }
  }

  // 4. Refresh active session metrics every 2 minutes + record batched REST telemetry (1 D1 query)
  if (clock.activeClosure && minuteBucket % 2 === 0) {
    await metrics.recomputeSession(clock.activeClosure.sessionId);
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
      activeSession: clock.activeClosure?.sessionId ?? null,
    })
  );
}
