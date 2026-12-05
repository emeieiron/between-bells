import { computeDriftBps, round } from '@between-bells/analytics';
import type {
  IssuerHolderAnalytics,
  PerpUnderlyingSnapshot,
  RwaEcosystemResponse,
  RwaIssuerOverview,
  RwaTopStock,
  TickerIntelligenceResponse,
  TickerMultiPoolRow,
  TickerVenueRow,
  TokenTopHolder,
  TokenTopTrader,
} from '@between-bells/shared';
import type { D1Store } from './d1-store.js';

interface CgIntelEnv {
  COINGECKO_REST_BASE: string;
  COINGECKO_PRO_API_KEY: string;
}

const DEX_ID_PATTERN =
  /(raydium|orca|meteora|jupiter|uniswap|pancake|byreal|lifinity|phoenix|sanctum|zerofi|aerodrome|sushi|curve|balancer|camelot|velodrome|traderjoe|pump|raydium_clmm|manifest)/i;

function num(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

async function cgGet<T>(env: CgIntelEnv, path: string, timeoutMs = 8_000): Promise<T | null> {
  if (!env.COINGECKO_PRO_API_KEY) return null;
  try {
    const res = await fetch(`${env.COINGECKO_REST_BASE}${path}`, {
      headers: {
        'x-cg-pro-api-key': env.COINGECKO_PRO_API_KEY,
        accept: 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

interface RawDerivativeUnderlying {
  id?: string;
  symbol?: string;
  name?: string;
  underlying_type?: string;
  current_price?: number;
  price_change_percentage_24h?: number;
  open_interest?: number;
  open_interest_change_percentage_1h?: number;
  open_interest_change_percentage_24h?: number;
  funding_rate?: number;
  total_volume?: number;
}

function mapUnderlying(u: RawDerivativeUnderlying): PerpUnderlyingSnapshot | null {
  const price = num(u.current_price);
  const oi = num(u.open_interest);
  const vol = num(u.total_volume);
  if (!u.id || !u.symbol || price === null || price <= 0 || oi === null) return null;
  const funding = num(u.funding_rate);
  return {
    id: u.id,
    symbol: u.symbol.toUpperCase(),
    name: u.name ?? u.symbol.toUpperCase(),
    underlyingType: u.underlying_type === 'rwa' ? 'rwa' : 'coin',
    priceUsd: round(price, price >= 100 ? 2 : 4),
    priceChange24hPct:
      num(u.price_change_percentage_24h) !== null
        ? round(num(u.price_change_percentage_24h)!, 2)
        : null,
    openInterestUsd: Math.round(oi),
    oiChange1hPct:
      num(u.open_interest_change_percentage_1h) !== null
        ? round(num(u.open_interest_change_percentage_1h)!, 2)
        : null,
    oiChange24hPct:
      num(u.open_interest_change_percentage_24h) !== null
        ? round(num(u.open_interest_change_percentage_24h)!, 2)
        : null,
    // CoinGecko /derivatives/underlyings already reports funding_rate in percentage points (e.g. 0.0026 = 0.0026%)
    fundingRatePct: funding !== null ? round(funding, 4) : null,
    volume24hUsd: Math.round(vol ?? 0),
  };
}

/**
 * Unified edge-cached CoinGecko Pro intelligence bundle for a single Ticker Dossier:
 * 1. CEX vs. DEX 24/7 prices, spreads, and ±2% orderbook depth (/coins/{id}/tickers?depth=true)
 * 2. Full Solana multi-pool liquidity breakdown (/onchain/networks/solana/tokens/{mint}/pools)
 * 3. Top Traders & arb PnL attribution (/onchain/networks/solana/tokens/{mint}/top_traders)
 * 4. Live 30d Holder Adoption & Top-10 concentration (/holders_chart + /top_holders)
 * 5. 24/7 RWA Equity Perpetuals & Crypto Perp OI/Funding (/derivatives/underlyings)
 */
export async function fetchTickerIntelligence(
  env: CgIntelEnv,
  store: D1Store,
  ticker: string,
  refPriceUsd: number | null
): Promise<TickerIntelligenceResponse | null> {
  const upper = ticker.toUpperCase();
  const pools = await store.getPoolsByTicker(upper);
  if (pools.length === 0) return null;

  const ordered = [...pools].sort((a, b) => {
    if (a.issuer === 'xstocks' && b.issuer !== 'xstocks') return -1;
    if (b.issuer === 'xstocks' && a.issuer !== 'xstocks') return 1;
    return a.issuer.localeCompare(b.issuer);
  });

  const primary = ordered[0];
  const trackedSet = new Set(ordered.map((p) => p.pool_address));

  // Fire all CoinGecko Pro API calls in parallel (~8-10 subrequests total, well under 50 cap)
  const [tickerBatches, multiPoolBatches, topTradersRaw, holderBatches, underlyingsRaw] =
    await Promise.all([
      Promise.all(
        ordered.map(async (p) => {
          if (!p.coingecko_coin_id) return { pool: p, tickers: [] as RawCoinTicker[] };
          const res = await cgGet<{ tickers?: RawCoinTicker[] }>(
            env,
            `/coins/${encodeURIComponent(p.coingecko_coin_id)}/tickers?depth=true&include_exchange_logo=false`
          );
          return { pool: p, tickers: res?.tickers ?? [] };
        })
      ),
      Promise.all(
        ordered.map(async (p) => {
          const res = await cgGet<{ data?: RawSolanaPool[] }>(
            env,
            `/onchain/networks/solana/tokens/${p.mint_address}/pools?page=1`
          );
          return { pool: p, pools: res?.data ?? [] };
        })
      ),
      cgGet<{ data?: { attributes?: { traders?: RawTopTrader[] } } }>(
        env,
        `/onchain/networks/solana/tokens/${primary.mint_address}/top_traders?traders=10`
      ),
      Promise.all(
        ordered.map(async (p) => {
          const [topH, chartH] = await Promise.all([
            cgGet<{ data?: { attributes?: { holders?: RawTopHolder[] } } }>(
              env,
              `/onchain/networks/solana/tokens/${p.mint_address}/top_holders?holders=10`
            ),
            cgGet<{ data?: { attributes?: { token_holders_list?: Array<[string, number]> } } }>(
              env,
              `/onchain/networks/solana/tokens/${p.mint_address}/holders_chart?days=30`
            ),
          ]);
          return {
            pool: p,
            holders: topH?.data?.attributes?.holders ?? [],
            chart: chartH?.data?.attributes?.token_holders_list ?? [],
          };
        })
      ),
      cgGet<RawDerivativeUnderlying[]>(env, `/derivatives/underlyings`),
    ]);

  // 1. Assemble CEX vs. DEX Venues & ±2% Depth
  const allVenues: TickerVenueRow[] = [];
  for (const { pool, tickers } of tickerBatches) {
    for (const t of tickers) {
      if (t.is_anomaly || t.is_stale) continue;
      const lastUsd = num(t.converted_last?.usd);
      const volUsd = num(t.converted_volume?.usd) ?? 0;
      if (lastUsd === null || lastUsd <= 0 || volUsd < 1_000) continue;

      const marketName = t.market?.name ?? 'Unknown';
      const marketId = t.market?.identifier ?? '';
      const base = String(t.base ?? '');
      const target = String(t.target ?? '');
      const isDex =
        DEX_ID_PATTERN.test(marketId) ||
        DEX_ID_PATTERN.test(marketName) ||
        base.length >= 20 ||
        target.length >= 20;

      const pair = isDex
        ? `${pool.token_symbol}/${target.length >= 20 ? 'USDC/SOL' : target}`
        : `${base}/${target}`;
      const spreadPct = num(t.bid_ask_spread_percentage);
      const up2 = num(t.cost_to_move_up_usd);
      const dn2 = num(t.cost_to_move_down_usd);

      allVenues.push({
        issuer: pool.issuer,
        tokenSymbol: pool.token_symbol,
        marketName,
        marketId,
        marketType: isDex ? 'dex' : 'cex',
        pair,
        priceUsd: round(lastUsd, 4),
        basisVsRefBps:
          refPriceUsd && refPriceUsd > 0 ? round(computeDriftBps(lastUsd, refPriceUsd), 1) : null,
        spreadBps: spreadPct !== null ? round(spreadPct * 100, 1) : null,
        volume24hUsd: Math.round(volUsd),
        depthUp2PctUsd: up2 !== null && up2 > 0 ? Math.round(up2) : null,
        depthDown2PctUsd: dn2 !== null && dn2 > 0 ? Math.round(dn2) : null,
        trustScore: t.trust_score ?? null,
        tradeUrl: t.trade_url ?? null,
      });
    }
  }

  allVenues.sort((a, b) => b.volume24hUsd - a.volume24hUsd);
  const cexVenues = allVenues.filter((v) => v.marketType === 'cex');
  const dexVenues = allVenues.filter((v) => v.marketType === 'dex');

  // Prefer tightest-spread deep CEX orderbook (e.g., Kraken 2 bps / Bybit 3 bps) over wide-spread venues
  const deepCex = cexVenues.filter(
    (v) =>
      (v.depthUp2PctUsd ?? 0) >= 50_000 &&
      v.spreadBps !== null &&
      v.spreadBps > 0 &&
      v.trustScore !== 'red'
  );
  const bestCex =
    (deepCex.length > 0
      ? [...deepCex].sort((a, b) => (a.spreadBps ?? 9999) - (b.spreadBps ?? 9999))[0]
      : [...cexVenues].sort((a, b) => (b.depthUp2PctUsd ?? 0) - (a.depthUp2PctUsd ?? 0))[0]) ??
    null;

  const bestDex = dexVenues.find((v) => v.issuer === primary.issuer) ?? dexVenues[0] ?? null;

  const totalCexDepth2PctUsd = cexVenues.reduce(
    (acc, v) => acc + ((v.depthUp2PctUsd ?? 0) + (v.depthDown2PctUsd ?? 0)) / 2,
    0
  );
  const totalDexDepth2PctUsd = dexVenues.reduce(
    (acc, v) => acc + ((v.depthUp2PctUsd ?? 0) + (v.depthDown2PctUsd ?? 0)) / 2,
    0
  );
  const cexVsSolanaDexBasisBps =
    bestCex && bestDex && bestCex.priceUsd > 0
      ? round(computeDriftBps(bestDex.priceUsd, bestCex.priceUsd), 1)
      : null;

  // Pick top 6 CEX + top 6 DEX venues for crisp display
  const displayVenues = [...cexVenues.slice(0, 6), ...dexVenues.slice(0, 6)].sort(
    (a, b) => b.volume24hUsd - a.volume24hUsd
  );

  // 2. Full Solana Multi-Pool Ecosystem Breakdown
  const multiPools: TickerMultiPoolRow[] = [];
  const seenPools = new Set<string>();
  for (const { pool, pools: rawList } of multiPoolBatches) {
    for (const item of rawList) {
      const addr = item.attributes?.address;
      if (!addr || seenPools.has(addr)) continue;
      seenPools.add(addr);
      const tvl = num(item.attributes?.reserve_in_usd) ?? 0;
      const vol = num(item.attributes?.volume_usd?.h24) ?? 0;
      if (tvl < 1_000 && vol < 500) continue;
      const tx24 =
        (item.attributes?.transactions?.h24?.buys ?? 0) +
        (item.attributes?.transactions?.h24?.sells ?? 0);
      const px = num(item.attributes?.base_token_price_usd);
      multiPools.push({
        issuer: pool.issuer,
        tokenSymbol: pool.token_symbol,
        poolAddress: addr,
        poolName: item.attributes?.name ?? `${pool.token_symbol} Pool`,
        dexId: item.relationships?.dex?.data?.id ?? 'solana-dex',
        priceUsd: px !== null && px > 0 ? round(px, 4) : null,
        reserveUsd: Math.round(tvl),
        volume24hUsd: Math.round(vol),
        txCount24h: tx24,
        isTrackedPrimary: trackedSet.has(addr),
      });
    }
  }
  multiPools.sort((a, b) => b.reserveUsd - a.reserveUsd);

  // 3. Top Traders & Arb Attribution
  const topTraders: TokenTopTrader[] = [];
  for (const t of topTradersRaw?.data?.attributes?.traders ?? []) {
    if (!t.address) continue;
    const pnl = num(t.realized_pnl_usd);
    if (pnl === null) continue;
    const buyVol = num(t.total_buy_usd) ?? 0;
    const sellVol = num(t.total_sell_usd) ?? 0;
    const avgBuy = num(t.average_buy_price_usd);
    const avgSell = num(t.average_sell_price_usd);
    topTraders.push({
      issuer: primary.issuer,
      tokenSymbol: primary.token_symbol,
      address: t.address,
      realizedPnlUsd: Math.round(pnl),
      avgBuyPriceUsd: avgBuy !== null && avgBuy > 0 ? round(avgBuy, 2) : null,
      avgSellPriceUsd: avgSell !== null && avgSell > 0 ? round(avgSell, 2) : null,
      buyCount: Number(t.total_buy_count ?? 0),
      sellCount: Number(t.total_sell_count ?? 0),
      buyVolumeUsd: Math.round(buyVol),
      sellVolumeUsd: Math.round(sellVol),
      explorerUrl: t.explorer_url ?? `https://solscan.io/account/${t.address}`,
    });
  }

  // 4. Live Holder Analytics (30d Sparkline + Top-10 Concentration)
  const holderAnalytics: IssuerHolderAnalytics[] = holderBatches.map(({ pool, holders, chart }) => {
    const parsedHolders: TokenTopHolder[] = holders
      .map((h, idx) => ({
        rank: h.rank ?? idx + 1,
        address: h.address ?? '',
        label: h.label ?? null,
        percentage: round(num(h.percentage) ?? 0, 2),
        valueUsd: Math.round(num(h.value) ?? 0),
      }))
      .filter((h) => h.address.length > 0);

    const top10Pct =
      parsedHolders.length > 0
        ? round(
            parsedHolders.reduce((acc, h) => acc + h.percentage, 0),
            1
          )
        : pool.top10_holder_pct !== null
          ? round(pool.top10_holder_pct, 1)
          : null;

    const history = chart
      .map(([iso, count]) => ({
        date: String(iso).slice(0, 10),
        holders: Math.round(Number(count)),
      }))
      .filter((pt) => Number.isFinite(pt.holders) && pt.holders > 0)
      .sort((a, b) => a.date.localeCompare(b.date));

    const latestHolders =
      history.length > 0 ? history[history.length - 1].holders : pool.holder_count;
    const firstHolders = history.length >= 2 ? history[0].holders : null;
    const holderChange30dPct =
      latestHolders && firstHolders && firstHolders > 0
        ? round(((latestHolders - firstHolders) / firstHolders) * 100, 1)
        : null;

    return {
      issuer: pool.issuer,
      tokenSymbol: pool.token_symbol,
      holderCount: latestHolders ?? null,
      holderChange30dPct,
      top10Pct,
      history,
      topHolders: parsedHolders.slice(0, 5),
    };
  });

  // 5. 24/7 RWA Equity Perpetuals & Crypto Perp Stress (/derivatives/underlyings)
  const mappedUnderlyings = (underlyingsRaw ?? [])
    .map(mapUnderlying)
    .filter((x): x is PerpUnderlyingSnapshot => x !== null);

  const rwaLookupSymbol = upper === 'GLD' ? 'XAU' : upper;
  const equityPerp =
    mappedUnderlyings.find((u) => u.underlyingType === 'rwa' && u.symbol === rwaLookupSymbol) ??
    null;

  const cryptoOrder = ['BTC', 'ETH', 'SOL'];
  const cryptoStress = cryptoOrder
    .map((sym) => mappedUnderlyings.find((u) => u.underlyingType === 'coin' && u.symbol === sym))
    .filter((x): x is PerpUnderlyingSnapshot => x !== undefined);

  return {
    ticker: upper,
    asOfTs: Math.floor(Date.now() / 1000),
    refPriceUsd,
    cexVsDex: {
      cexCount: cexVenues.length,
      dexCount: dexVenues.length,
      bestCexPriceUsd: bestCex?.priceUsd ?? null,
      bestCexMarket: bestCex?.marketName ?? null,
      bestCexSpreadBps: bestCex?.spreadBps ?? null,
      bestDexPriceUsd: bestDex?.priceUsd ?? null,
      bestDexSpreadBps: bestDex?.spreadBps ?? null,
      totalCexDepth2PctUsd: Math.round(totalCexDepth2PctUsd),
      totalDexDepth2PctUsd: Math.round(totalDexDepth2PctUsd),
      cexVsSolanaDexBasisBps,
      venues: displayVenues,
    },
    solanaPools: {
      totalTvlUsd: multiPools.reduce((acc, p) => acc + p.reserveUsd, 0),
      totalVolume24hUsd: multiPools.reduce((acc, p) => acc + p.volume24hUsd, 0),
      poolCount: multiPools.length,
      pools: multiPools.slice(0, 12),
    },
    topTraders: topTraders.slice(0, 8),
    holderAnalytics,
    derivatives: {
      equityPerp,
      cryptoStress,
    },
  };
}

/**
 * Edge-cached global CoinGecko RWA & Tokenized Equities Macro Overview:
 * Uses /rwas/list, /rwas/issuers/list, /rwas/markets?asset_type=stock, /rwas/issuers/{id},
 * /coins/categories, and /derivatives/underlyings (RWA perpetual leaders).
 */
export async function fetchRwaEcosystem(
  env: CgIntelEnv,
  trackedTickers: Set<string>
): Promise<RwaEcosystemResponse> {
  const [
    rwaList,
    rwaIssuersList,
    rwaStockMarkets,
    categories,
    xstocksIssuer,
    backpackIssuer,
    underlyingsRaw,
  ] = await Promise.all([
    cgGet<Array<{ id: string }>>(env, '/rwas/list'),
    cgGet<Array<{ id: string; name: string }>>(env, '/rwas/issuers/list'),
    cgGet<RawRwaMarket[]>(env, '/rwas/markets?asset_type=stock&per_page=12'),
    cgGet<RawCategory[]>(env, '/coins/categories'),
    cgGet<RawRwaIssuerDetail>(env, '/rwas/issuers/xstocks-ecosystem'),
    cgGet<RawRwaIssuerDetail>(env, '/rwas/issuers/backpack-securities-ecosystem'),
    cgGet<RawDerivativeUnderlying[]>(env, '/derivatives/underlyings'),
  ]);

  const catById = new Map((categories ?? []).map((c) => [c.id, c]));
  const tokStocksCat = catById.get('tokenized-stock');

  // Build issuer leaderboard blending /rwas/issuers/* and /coins/categories
  const issuerDefs: Array<{
    id: string;
    name: string;
    tracked: boolean;
    detail?: RawRwaIssuerDetail | null;
  }> = [
    { id: 'bstocks-ecosystem', name: 'bStocks', tracked: false },
    { id: 'xstocks-ecosystem', name: 'xStocks (BackedFi)', tracked: true, detail: xstocksIssuer },
    { id: 'ondo-tokenized-assets', name: 'Ondo Global Markets', tracked: false },
    { id: 'remora-markets-tokenized-rstocks', name: 'Remora rStocks', tracked: false },
    {
      id: 'backpack-securities-ecosystem',
      name: 'Backpack Securities',
      tracked: true,
      detail: backpackIssuer,
    },
  ];

  const rawIssuers = issuerDefs
    .map((def) => {
      const cat = catById.get(def.id);
      const mcap = num(def.detail?.market_cap) ?? num(cat?.market_cap) ?? 0;
      const vol = num(def.detail?.volume_24h) ?? num(cat?.volume_24h) ?? 0;
      const chg = num(cat?.market_cap_change_24h);
      return {
        id: def.id,
        name: def.name,
        marketCapUsd: Math.round(mcap),
        volume24hUsd: Math.round(vol),
        change24hPct: chg !== null ? round(chg, 2) : null,
        trackedInBetweenBells: def.tracked,
      };
    })
    .filter((i) => i.marketCapUsd > 0 || i.volume24hUsd > 0 || i.trackedInBetweenBells);

  const totalIssVol = Math.max(
    1,
    rawIssuers.reduce((acc, i) => acc + i.volume24hUsd, 0)
  );
  const issuers: RwaIssuerOverview[] = rawIssuers
    .map((i) => ({
      ...i,
      volumeSharePct: round((i.volume24hUsd / totalIssVol) * 100, 1),
    }))
    .sort((a, b) => b.volume24hUsd - a.volume24hUsd);

  const topRwaStocks: RwaTopStock[] = (rwaStockMarkets ?? [])
    .map((m) => {
      const md = m.tokenized_market_data;
      const px = num(md?.current_price);
      const mcap = num(md?.market_cap) ?? 0;
      const vol = num(md?.total_volume) ?? 0;
      const chg = num(md?.price_change_percentage_24h);
      const sym = (m.symbol ?? '').toUpperCase();
      if (!m.id || !sym || px === null || px <= 0) return null;
      return {
        id: m.id,
        symbol: sym,
        name: m.name ?? sym,
        priceUsd: round(px, 2),
        marketCapUsd: Math.round(mcap),
        volume24hUsd: Math.round(vol),
        change24hPct: chg !== null ? round(chg, 2) : null,
        isTrackedHere: trackedTickers.has(sym),
      };
    })
    .filter((x): x is RwaTopStock => x !== null)
    .slice(0, 8);

  const rwaPerpLeaders = (underlyingsRaw ?? [])
    .map(mapUnderlying)
    .filter((u): u is PerpUnderlyingSnapshot => u !== null && u.underlyingType === 'rwa')
    .sort((a, b) => b.openInterestUsd - a.openInterestUsd)
    .slice(0, 6);

  return {
    asOfTs: Math.floor(Date.now() / 1000),
    totalTokenizedStocksMcapUsd: Math.round(num(tokStocksCat?.market_cap) ?? 0),
    totalTokenizedStocksVol24hUsd: Math.round(num(tokStocksCat?.volume_24h) ?? 0),
    totalTokenizedStocksChange24hPct:
      num(tokStocksCat?.market_cap_change_24h) !== null
        ? round(num(tokStocksCat?.market_cap_change_24h)!, 2)
        : null,
    totalRwaAssetsTracked: rwaList?.length ?? 0,
    totalRwaIssuersCount: rwaIssuersList?.length ?? 0,
    issuers,
    topRwaStocks,
    rwaPerpLeaders,
  };
}

interface RawCoinTicker {
  base?: string;
  target?: string;
  market?: { name?: string; identifier?: string };
  converted_last?: { usd?: number };
  converted_volume?: { usd?: number };
  bid_ask_spread_percentage?: number | null;
  cost_to_move_up_usd?: number | null;
  cost_to_move_down_usd?: number | null;
  trust_score?: string | null;
  trade_url?: string | null;
  is_anomaly?: boolean;
  is_stale?: boolean;
}

interface RawSolanaPool {
  attributes?: {
    address?: string;
    name?: string;
    base_token_price_usd?: string | null;
    reserve_in_usd?: string | null;
    volume_usd?: { h24?: string | null };
    transactions?: { h24?: { buys?: number; sells?: number } };
  };
  relationships?: {
    dex?: { data?: { id?: string } };
  };
}

interface RawTopTrader {
  address?: string;
  realized_pnl_usd?: string | number | null;
  average_buy_price_usd?: string | number | null;
  average_sell_price_usd?: string | number | null;
  total_buy_count?: number;
  total_sell_count?: number;
  total_buy_usd?: string | number | null;
  total_sell_usd?: string | number | null;
  explorer_url?: string | null;
}

interface RawTopHolder {
  rank?: number;
  address?: string;
  label?: string | null;
  percentage?: string | number;
  value?: string | number;
}

interface RawCategory {
  id: string;
  name: string;
  market_cap?: number;
  volume_24h?: number;
  market_cap_change_24h?: number;
}

interface RawRwaIssuerDetail {
  id?: string;
  name?: string;
  market_cap?: number;
  volume_24h?: number;
}

interface RawRwaMarket {
  id?: string;
  symbol?: string;
  name?: string;
  tokenized_market_data?: {
    current_price?: number;
    market_cap?: number;
    total_volume?: number;
    price_change_percentage_24h?: number;
  };
}
