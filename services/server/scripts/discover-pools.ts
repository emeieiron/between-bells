import fs from 'node:fs';
import path from 'node:path';
import type {
  InstrumentConfig,
  IssuerId,
  PoolConfig,
  PoolsConfigFile,
} from '@between-bells/shared';
import { CoinGeckoRestClient } from '../src/coingecko/rest-client.js';
import { loadConfig } from '../src/config.js';
import { BetweenBellsDb } from '../src/db/database.js';

const TARGET_UNIVERSE: InstrumentConfig[] = [
  { ticker: 'NVDA', name: 'NVIDIA Corp.', exchange: 'NASDAQ', category: 'Tech' },
  { ticker: 'TSLA', name: 'Tesla, Inc.', exchange: 'NASDAQ', category: 'Tech' },
  { ticker: 'META', name: 'Meta Platforms, Inc.', exchange: 'NASDAQ', category: 'Tech' },
  { ticker: 'AMZN', name: 'Amazon.com, Inc.', exchange: 'NASDAQ', category: 'Tech' },
  { ticker: 'GOOGL', name: 'Alphabet Inc.', exchange: 'NASDAQ', category: 'Tech' },
  { ticker: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', category: 'Tech' },
  { ticker: 'INTC', name: 'Intel Corp.', exchange: 'NASDAQ', category: 'Tech' },
  {
    ticker: 'MSTR',
    name: 'Strategy (MicroStrategy)',
    exchange: 'NASDAQ',
    category: 'Crypto-Proxy',
  },
  { ticker: 'CRCL', name: 'Circle Internet Group', exchange: 'NYSE', category: 'Crypto-Proxy' },
  { ticker: 'COIN', name: 'Coinbase Global, Inc.', exchange: 'NASDAQ', category: 'Crypto-Proxy' },
  { ticker: 'HOOD', name: 'Robinhood Markets, Inc.', exchange: 'NASDAQ', category: 'Crypto-Proxy' },
  { ticker: 'SPY', name: 'SPDR S&P 500 ETF Trust', exchange: 'NYSE ARCA', category: 'ETF' },
  { ticker: 'QQQ', name: 'Invesco QQQ Trust', exchange: 'NASDAQ', category: 'ETF' },
  { ticker: 'GLD', name: 'SPDR Gold Shares', exchange: 'NYSE ARCA', category: 'Commodity' },
];

// Explicit known CoinGecko IDs where symbol naming differs (e.g., SP500 -> spyx, Nasdaq -> qqqx)
const EXPLICIT_TICKER_OVERRIDES: Record<string, string[]> = {
  SPY: [
    'sp500-xstock',
    'state-street-spdr-s-p-500-etf-trust-backpack-securities',
    'spdr-s-p-500-etf-ondo-tokenized-etf',
  ],
  QQQ: [
    'nasdaq-xstock',
    'invesco-qqq-trust-backpack-securities',
    'invesco-qqq-etf-ondo-tokenized-etf',
  ],
  GLD: ['gold-xstock', 'spdr-gold-shares-ondo-tokenized'],
  MSTR: [
    'microstrategy-xstock',
    'strategy-backpack-securities',
    'microstrategy-ondo-tokenized-stock',
  ],
  GOOGL: [
    'alphabet-xstock',
    'alphabet-backpack-securities',
    'alphabet-class-a-ondo-tokenized-stock',
  ],
  CRCL: ['circle-xstock', 'circle-internet-group-ondo-tokenized-stock'],
};

const STABLE_QUOTES = new Set(['USDC', 'USDT', 'USDG', 'USDS', 'PYUSD']);
const MIN_RESERVE_USD = 25_000;
const MIN_VOL_24H_USD = 5_000;

function detectIssuer(coinId: string, name: string, solanaMint: string): IssuerId | null {
  if (/xstock/i.test(coinId) || /xstock/i.test(name)) return 'xstocks';
  if (/backpack/i.test(coinId) || /backpack/i.test(name)) return 'backpack';
  if (/ondo/i.test(coinId) || /ondo/i.test(name) || solanaMint.endsWith('ondo')) return 'ondo';
  return null;
}

async function run(): Promise<void> {
  const config = loadConfig();
  if (!config.coingeckoApiKey) {
    throw new Error('COINGECKO_PRO_API_KEY is required in .env');
  }

  const db = new BetweenBellsDb(config.databasePath);
  const cg = new CoinGeckoRestClient(config, db);

  console.log('[discover] Fetching CoinGecko coin platforms and tokenized equity categories...');
  const [platformList, stocks1, stocks2, etfs1] = await Promise.all([
    cg.getCoinsListWithPlatforms(),
    cg.getCategoryMarkets('tokenized-stock', 1, 250),
    cg.getCategoryMarkets('tokenized-stock', 2, 250),
    cg.getCategoryMarkets('tokenized-exchange-traded-funds-etfs', 1, 250),
  ]);

  const solanaById = new Map<string, string>();
  for (const c of platformList) {
    const sol = c.platforms?.solana;
    if (sol) solanaById.set(c.id, sol);
  }

  const candidateCoins = new Map<
    string,
    { id: string; symbol: string; name: string; mint: string; issuer: IssuerId; vol24h: number }
  >();

  for (const c of [...stocks1, ...stocks2, ...etfs1]) {
    const mint = solanaById.get(c.id);
    if (!mint) continue;
    const issuer = detectIssuer(c.id, c.name, mint);
    if (!issuer) continue;
    candidateCoins.set(c.id, {
      id: c.id,
      symbol: c.symbol,
      name: c.name,
      mint,
      issuer,
      vol24h: c.total_volume ?? 0,
    });
  }

  console.log(`[discover] Indexed ${candidateCoins.size} Solana-deployed tokenized equities/ETFs.`);

  const verifiedPools: PoolConfig[] = [];

  for (const inst of TARGET_UNIVERSE) {
    const tLow = inst.ticker.toLowerCase();
    const overrideIds = EXPLICIT_TICKER_OVERRIDES[inst.ticker] ?? [];

    const matched = [...candidateCoins.values()].filter((c) => {
      if (overrideIds.includes(c.id)) return true;
      const sym = c.symbol.toLowerCase();
      return sym === `${tLow}x` || sym === `${tLow}on` || sym === tLow;
    });

    // Keep best candidate per issuer
    const byIssuer = new Map<IssuerId, (typeof matched)[number]>();
    for (const c of matched) {
      const existing = byIssuer.get(c.issuer);
      if (!existing || c.vol24h > existing.vol24h) {
        byIssuer.set(c.issuer, c);
      }
    }

    const tickerCandidates: Array<{ pool: PoolConfig; spotPriceUsd: number }> = [];

    for (const coin of byIssuer.values()) {
      const poolResp = await cg.getTokenPools(coin.mint, 1);
      const incMap = new Map((poolResp.included ?? []).map((item) => [item.id, item.attributes]));

      const evaluated = (poolResp.data ?? [])
        .map((p) => {
          const baseAttr = incMap.get(p.relationships?.base_token?.data?.id ?? '');
          const quoteAttr = incMap.get(p.relationships?.quote_token?.data?.id ?? '');
          const isBaseTarget = baseAttr?.address === coin.mint;
          const isQuoteTarget = quoteAttr?.address === coin.mint;
          if (!isBaseTarget && !isQuoteTarget) return null;

          const counterAttr = isBaseTarget ? quoteAttr : baseAttr;
          const quoteSymbol = (counterAttr?.symbol ?? '').toUpperCase();
          if (!STABLE_QUOTES.has(quoteSymbol)) return null;

          const reserveUsd = Number(p.attributes.reserve_in_usd ?? 0);
          const vol24h = Number(p.attributes.volume_usd?.h24 ?? 0);
          const tx24h =
            (p.attributes.transactions?.h24?.buys ?? 0) +
            (p.attributes.transactions?.h24?.sells ?? 0);
          const spotPriceUsd = Number(
            isBaseTarget ? p.attributes.base_token_price_usd : p.attributes.quote_token_price_usd
          );
          if (!Number.isFinite(spotPriceUsd) || spotPriceUsd <= 0) return null;

          const feePct = p.attributes.pool_fee_percentage
            ? Number(p.attributes.pool_fee_percentage)
            : null;
          const poolFeeBps =
            feePct !== null && Number.isFinite(feePct) ? Math.round(feePct * 100) : 25;

          return {
            poolAddress: p.attributes.address,
            dexId: p.relationships?.dex?.data?.id ?? 'unknown',
            quoteSymbol,
            isBaseTarget,
            reserveUsd,
            vol24h,
            tx24h,
            spotPriceUsd,
            poolFeeBps,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        // Must clear both reserve floor and active volume floor (eliminates stale/dead high-TVL pools & Ondo $0 pools)
        .filter((x) => x.reserveUsd >= MIN_RESERVE_USD && x.vol24h >= MIN_VOL_24H_USD);

      if (evaluated.length === 0) continue;

      // Pick highest 24h volume among stablecoin pools meeting the liquidity floor
      evaluated.sort((a, b) => b.vol24h - a.vol24h);
      const best = evaluated[0];

      // Fetch holder concentration metadata once
      let top10HolderPct: number | null = null;
      let holderCount: number | null = null;
      try {
        const info = await cg.getTokenInfo(coin.mint);
        const h = info.data?.attributes?.holders;
        if (h?.distribution_percentage?.top_10) {
          top10HolderPct = Number(h.distribution_percentage.top_10);
        }
        if (typeof h?.count === 'number') {
          holderCount = h.count;
        }
      } catch {
        // Optional metadata
      }

      tickerCandidates.push({
        spotPriceUsd: best.spotPriceUsd,
        pool: {
          poolAddress: best.poolAddress,
          ticker: inst.ticker,
          name: inst.name,
          exchange: inst.exchange,
          category: inst.category,
          issuer: coin.issuer,
          tokenSymbol: coin.symbol.toUpperCase() === 'TSLAX' ? 'TSLAx' : coin.symbol,
          coingeckoCoinId: coin.id,
          mintAddress: coin.mint,
          quoteSymbol: best.quoteSymbol,
          dexId: best.dexId,
          isBaseTarget: best.isBaseTarget,
          poolFeeBps: best.poolFeeBps,
          initialReserveUsd: Math.round(best.reserveUsd),
          initialVolume24hUsd: Math.round(best.vol24h),
          initialTx24h: best.tx24h,
          top10HolderPct,
          holderCount,
          enabled: true,
        },
      });
    }

    // Price sanity check across issuers (guards against stock-split or stale mispriced pools >12% away)
    if (tickerCandidates.length >= 2) {
      const sortedPx = [...tickerCandidates].sort(
        (a, b) => b.pool.initialVolume24hUsd - a.pool.initialVolume24hUsd
      );
      const anchorPx = sortedPx[0].spotPriceUsd;
      for (const item of tickerCandidates) {
        const dev = Math.abs(item.spotPriceUsd - anchorPx) / anchorPx;
        if (dev <= 0.12) {
          verifiedPools.push(item.pool);
        } else {
          console.warn(
            `[discover] Skipping ${inst.ticker}/${item.pool.issuer} (${item.pool.tokenSymbol}) due to ${(dev * 100).toFixed(1)}% price mismatch ($${item.spotPriceUsd} vs anchor $${anchorPx})`
          );
        }
      }
    } else if (tickerCandidates.length === 1) {
      verifiedPools.push(tickerCandidates[0].pool);
    }
  }

  // Format clean token symbols (e.g. nvdax -> NVDAx, tsla -> TSLA)
  for (const p of verifiedPools) {
    if (p.issuer === 'xstocks' && p.tokenSymbol.toLowerCase().endsWith('x')) {
      p.tokenSymbol = `${p.tokenSymbol.slice(0, -1).toUpperCase()}x`;
    } else if (p.issuer === 'ondo' && p.tokenSymbol.toLowerCase().endsWith('on')) {
      p.tokenSymbol = `${p.tokenSymbol.slice(0, -2).toUpperCase()}on`;
    } else {
      p.tokenSymbol = p.tokenSymbol.toUpperCase();
    }
  }

  const activeTickers = new Set(verifiedPools.map((p) => p.ticker));
  const instruments = TARGET_UNIVERSE.filter((i) => activeTickers.has(i.ticker));
  const issuers = [...new Set(verifiedPools.map((p) => p.issuer))];

  const output: PoolsConfigFile = {
    generatedAt: new Date().toISOString(),
    network: 'solana',
    issuers,
    instruments,
    pools: verifiedPools,
  };

  const configDir = path.dirname(config.poolsConfigPath);
  if (!fs.existsSync(configDir)) fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(config.poolsConfigPath, `${JSON.stringify(output, null, 2)}\n`, 'utf8');

  // Persist into SQLite
  for (const inst of instruments) {
    db.upsertInstrument(inst);
  }
  for (const pool of verifiedPools) {
    db.upsertPool(pool);
  }
  db.deactivatePoolsNotIn(verifiedPools.map((p) => p.poolAddress));

  console.log(`\n[discover] Wrote ${config.poolsConfigPath}`);
  console.log(
    `[discover] Verified ${verifiedPools.length} active Solana pools across ${instruments.length} tickers (${issuers.join(', ')})`
  );
  for (const inst of instruments) {
    const ps = verifiedPools.filter((p) => p.ticker === inst.ticker);
    const summary = ps
      .map(
        (p) =>
          `${p.issuer}:${p.tokenSymbol} (${p.dexId}, res=$${p.initialReserveUsd.toLocaleString()}, vol24h=$${p.initialVolume24hUsd.toLocaleString()}, top10=${p.top10HolderPct?.toFixed(1) ?? 'n/a'}%)`
      )
      .join(' | ');
    console.log(`  ${inst.ticker.padEnd(5)} -> ${summary}`);
  }

  db.close();
}

run().catch((err) => {
  console.error('[discover] Fatal error:', err);
  process.exit(1);
});
