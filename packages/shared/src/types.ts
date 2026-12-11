export type IssuerId = 'xstocks' | 'backpack' | 'ondo' | string;

export interface IssuerMeta {
  id: IssuerId;
  label: string;
  shortLabel: string;
  colorPaper: string;
  colorInk: string;
  markerShape: 'circle' | 'diamond' | 'square';
}

export const ISSUER_REGISTRY: Record<string, IssuerMeta> = {
  xstocks: {
    id: 'xstocks',
    label: 'xStocks (BackedFi)',
    shortLabel: 'xStocks',
    colorPaper: '#C83E2B',
    colorInk: '#F06449',
    markerShape: 'circle',
  },
  backpack: {
    id: 'backpack',
    label: 'Backpack Securities',
    shortLabel: 'Backpack',
    colorPaper: '#1F56B3',
    colorInk: '#4E8DF5',
    markerShape: 'diamond',
  },
  ondo: {
    id: 'ondo',
    label: 'Ondo Global Markets',
    shortLabel: 'Ondo',
    colorPaper: '#0F766E',
    colorInk: '#2DD4BF',
    markerShape: 'square',
  },
};

export function getIssuerMeta(id: string): IssuerMeta {
  return (
    ISSUER_REGISTRY[id] ?? {
      id,
      label: id,
      shortLabel: id,
      colorPaper: '#52525B',
      colorInk: '#A1A1AA',
      markerShape: 'square',
    }
  );
}

export type InstrumentCategory = 'Tech' | 'Crypto-Proxy' | 'ETF' | 'Commodity';
export type SessionType = 'weekend' | 'holiday_weekend' | 'holiday' | 'overnight';
export type SessionStatus = 'scheduled' | 'live' | 'settling' | 'settled';
export type MarketRegime =
  | 'REGULAR_HOURS'
  | 'AFTER_HOURS'
  | 'TRUE_DARK'
  | 'FUTURES_OPEN'
  | 'PRE_MARKET';

export type VerdictType =
  | 'LIVE'
  | 'PRICE_DISCOVERY'
  | 'PARTIAL_OVERSHOOT'
  | 'MIRAGE_REVERSAL'
  | 'STALE_TAPE'
  | 'QUIET_TAPE';

export interface InstrumentConfig {
  ticker: string;
  name: string;
  exchange: 'NASDAQ' | 'NYSE' | 'NYSE ARCA';
  category: InstrumentCategory;
}

export interface PoolConfig {
  poolAddress: string;
  ticker: string;
  name: string;
  exchange: 'NASDAQ' | 'NYSE' | 'NYSE ARCA';
  category: InstrumentCategory;
  issuer: IssuerId;
  tokenSymbol: string;
  coingeckoCoinId: string;
  mintAddress: string;
  quoteSymbol: string;
  dexId: string;
  isBaseTarget: boolean;
  poolFeeBps: number;
  initialReserveUsd: number;
  initialVolume24hUsd: number;
  initialTx24h: number;
  top10HolderPct: number | null;
  holderCount: number | null;
  enabled: boolean;
}

export interface PoolsConfigFile {
  generatedAt: string;
  network: 'solana';
  issuers: IssuerId[];
  instruments: InstrumentConfig[];
  pools: PoolConfig[];
}

export interface ClosureWindow {
  sessionId: string;
  sessionType: SessionType;
  label: string;
  closeDate: string; // YYYY-MM-DD (America/New_York)
  openDate: string; // YYYY-MM-DD (America/New_York)
  closeTs: number; // Unix seconds
  openTs: number; // Unix seconds
  darkStartTs: number;
  darkEndTs: number;
  durationHours: number;
}

export interface MarketClockState {
  nowTs: number;
  nyDate: string;
  nyTimeLabel: string;
  regime: MarketRegime;
  isClosed: boolean;
  isWeekend: boolean;
  nextBellTs: number;
  nextBellLabel: 'NYSE OPEN' | 'NYSE CLOSE';
  secondsToNextBell: number;
  activeClosure: ClosureWindow | null;
  lastCompletedClosure: ClosureWindow;
}

export interface OhlcvCandle {
  poolAddress: string;
  timeframe: '5m' | '15m' | '1h';
  ts: number; // Unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volumeUsd: number;
}

export interface SwapPrint {
  txHash: string;
  poolAddress: string;
  ticker?: string;
  issuer?: IssuerId;
  tokenSymbol?: string;
  ts: number; // Unix seconds
  side: 'buy' | 'sell';
  priceUsd: number;
  volumeUsd: number;
  tokenAmount: number | null;
  makerAddress: string | null;
  driftBps: number | null;
  source: 'ws' | 'rest_backfill';
}

export interface JupiterDepthQuote {
  ts: number;
  roundTrip1kBps: number;
  roundTrip10kBps: number;
  buyImpact10kBps: number | null;
  buyImpact25kBps: number | null;
}

export interface IssuerQuoteSummary {
  issuer: IssuerId;
  tokenSymbol: string;
  poolAddress: string;
  mintAddress: string;
  dexId: string;
  quoteSymbol: string;
  latestPriceUsd: number | null;
  latestDriftBps: number | null;
  darkPeakPriceUsd: number | null;
  darkPeakDriftBps: number | null;
  preOpenPriceUsd: number | null;
  preOpenDriftBps: number | null;
  reserveUsd: number | null;
  weekdayMedianReserveUsd: number | null;
  offHoursMedianReserveUsd: number | null;
  fragilityRatio: number | null;
  sessionVolumeUsd: number;
  tradeCount: number;
  empiricalImpactBpsPer10k: number | null;
  costToMove1PctUsd: number | null;
  jupiterDepth?: JupiterDepthQuote | null;
  jupiterFragilityRatio?: number | null;
  top10HolderPct: number | null;
  holderCount: number | null;
}

export interface SessionSummary {
  sessionId: string;
  sessionType: SessionType;
  label: string;
  closeDate: string;
  openDate: string;
  closeTs: number;
  openTs: number;
  darkStartTs: number;
  darkEndTs: number;
  durationHours: number;
  status: SessionStatus;
  editorialHeadline: string | null;
  editorialSummary: string | null;
  aggregateVolumeUsd: number;
  meanRealizedTlpBps: number | null;
  medianRealizedTlpBps: number | null;
  peakDispersionBps: number | null;
  medianFragilityRatio: number | null;
  tickerCount: number;
  dualIssuerCount: number;
  depegTickers?: string[];
  verdictBreakdown: Record<VerdictType, number>;
}

export interface StripRow {
  sessionId: string;
  ticker: string;
  name: string;
  exchange: string;
  category: InstrumentCategory;
  refCloseUsd: number;
  officialOpenUsd: number | null;
  officialGapBps: number | null;
  volatility30dAnn: number;
  expectedBandBps: number;
  issuers: IssuerQuoteSummary[];
  isDualIssuer: boolean;
  primaryDriftBps: number | null;
  darkPeakDriftBps: number | null;
  liveDispersionBps: number | null;
  peakDispersionBps: number | null;
  realizedTlpBps: number | null;
  snapBackTotalBps: number | null;
  discoverySharePct: number | null;
  convergenceMinutes: number | null;
  modelBandBreachPct: number | null;
  totalVolumeUsd: number;
  fragilityRatio: number | null;
  costToMove1PctUsd: number | null;
  empiricalImpactBpsPer10k: number | null;
  isIssuerDepeg?: boolean;
  verdict: VerdictType;
}

export interface AlignedSeriesPoint {
  ts: number;
  bandBps: number;
  asiaOpen: boolean;
  europeOpen: boolean;
  usOpen: boolean;
  phase: MarketRegime;
  issuers: Record<
    string,
    {
      priceUsd: number;
      driftBps: number;
      volumeUsd: number;
      isForwardFilled?: boolean;
    }
  >;
  dispersionBps: number | null;
}

export interface BenchmarkOverlaySeries {
  symbol: string;
  label: string;
  kind: 'crypto' | 'futures' | 'extended_hours';
  points: Array<{ ts: number; priceUsd: number; driftBps: number }>;
}

export interface DossierResponse {
  session: SessionSummary;
  stripRow: StripRow;
  series: AlignedSeriesPoint[];
  recentPrints: SwapPrint[];
  benchmarks?: BenchmarkOverlaySeries[];
  noArbFrictionBps?: number | null;
  methodologyNote: string;
}

export interface TickerIssuerScorecard {
  issuer: IssuerId;
  tokenSymbol: string;
  sessionsCount: number;
  medianAbsOpenErrorBps: number | null;
  meanAbsOpenErrorBps: number | null;
  depegCount: number;
  medianReserveUsd: number | null;
  medianRoundTrip10kBps: number | null;
}

export interface TickerHistoryPoint {
  sessionId: string;
  sessionType: SessionType;
  label: string;
  closeDate: string;
  openDate: string;
  durationHours: number;
  refCloseUsd: number;
  officialOpenUsd: number | null;
  officialGapBps: number | null;
  primaryDriftBps: number | null;
  realizedTlpBps: number | null;
  discoverySharePct: number | null;
  peakDispersionBps: number | null;
  convergenceMinutes: number | null;
  totalVolumeUsd: number;
  verdict: VerdictType;
  isIssuerDepeg: boolean;
}

export interface TickerHistoryResponse {
  ticker: string;
  name: string;
  exchange: string;
  category: InstrumentCategory;
  settledSessions: number;
  priceDiscoveryRatePct: number | null;
  mirageRatePct: number | null;
  medianRealizedTlpBps: number | null;
  medianPeakDispersionBps: number | null;
  medianConvergenceMinutes: number | null;
  issuerScorecard: TickerIssuerScorecard[];
  sessions: TickerHistoryPoint[];
}

export interface IntradayBasisRow {
  ticker: string;
  name: string;
  exchange: string;
  category: InstrumentCategory;
  wallStPriceUsd: number | null;
  wallStTs: number | null;
  issuers: Array<{
    issuer: IssuerId;
    tokenSymbol: string;
    poolAddress: string;
    dexId: string;
    priceUsd: number | null;
    basisBps: number | null;
    reserveUsd: number | null;
    roundTrip10kBps: number | null;
  }>;
  primaryBasisBps: number | null;
  liveDispersionBps: number | null;
  isDualIssuer: boolean;
}

export interface IntradayBasisResponse {
  asOfTs: number;
  regime: MarketRegime;
  isRegularHours: boolean;
  rows: IntradayBasisRow[];
}

export interface TermStructureBucket {
  sessionType: SessionType;
  label: string;
  sessionCount: number;
  avgDurationHours: number;
  meanAbsDriftBps: number | null;
  meanRealizedTlpBps: number | null;
  medianRealizedTlpBps: number | null;
  meanPeakDispersionBps: number | null;
  medianFragilityRatio: number | null;
  totalVolumeUsd: number;
}

export interface StatusResponse {
  clock: MarketClockState;
  activeSessionId: string | null;
  latestSettledSessionId: string | null;
  ws: {
    enabled: boolean;
    connected: boolean;
    lastMessageTs: number | null;
    subscribedPools: number;
    subscribedTokens: number;
    channels?: string[];
  };
  dataFreshnessTs: number | null;
  telemetryToday: {
    restCalls: number;
    wsMessages: number;
    estimatedCredits: number;
    errors: number;
  };
  trackedTickers: number;
  trackedPools: number;
  /** 'fixture' when the local server runs on generated sample data (DATA_MODE=fixture). */
  dataMode?: 'live' | 'fixture';
}

export interface PoolWindowStats {
  buys: number;
  sells: number;
  buyers: number;
  sellers: number;
  buyVolUsd: number;
  sellVolUsd: number;
}

export type SseEvent =
  | { type: 'heartbeat'; ts: number; clock: MarketClockState; wsConnected?: boolean }
  | { type: 'swap_print'; print: SwapPrint }
  | {
      type: 'price_tick';
      poolAddress: string;
      ticker: string;
      issuer: IssuerId;
      priceUsd: number;
      driftBps: number | null;
      reserveUsd: number | null;
      ts: number;
    }
  | {
      type: 'pool_stats';
      poolAddress: string;
      ticker: string;
      issuer: IssuerId;
      ts: number;
      m5: PoolWindowStats;
      h1: PoolWindowStats;
    }
  | {
      type: 'ohlcv_tick';
      poolAddress: string;
      ticker: string;
      issuer: IssuerId;
      interval: string;
      ts: number;
      open: number;
      high: number;
      low: number;
      close: number;
      volumeUsd: number;
    };

// ============================================================================
// CoinGecko Pro Extended Intelligence (CEX/DEX, RWA Ecosystem, Traders, Perps)
// ============================================================================

export interface TickerVenueRow {
  issuer: IssuerId;
  tokenSymbol: string;
  marketName: string;
  marketId: string;
  marketType: 'cex' | 'dex';
  pair: string;
  priceUsd: number;
  basisVsRefBps: number | null;
  spreadBps: number | null;
  volume24hUsd: number;
  depthUp2PctUsd: number | null;
  depthDown2PctUsd: number | null;
  trustScore: string | null;
  tradeUrl: string | null;
}

export interface TickerMultiPoolRow {
  issuer: IssuerId;
  tokenSymbol: string;
  poolAddress: string;
  poolName: string;
  dexId: string;
  priceUsd: number | null;
  reserveUsd: number;
  volume24hUsd: number;
  txCount24h: number;
  isTrackedPrimary: boolean;
}

export interface TokenTopTrader {
  issuer: IssuerId;
  tokenSymbol: string;
  address: string;
  realizedPnlUsd: number;
  avgBuyPriceUsd: number | null;
  avgSellPriceUsd: number | null;
  buyCount: number;
  sellCount: number;
  buyVolumeUsd: number;
  sellVolumeUsd: number;
  explorerUrl: string;
}

export interface TokenTopHolder {
  rank: number;
  address: string;
  label: string | null;
  percentage: number;
  valueUsd: number;
}

export interface IssuerHolderAnalytics {
  issuer: IssuerId;
  tokenSymbol: string;
  holderCount: number | null;
  holderChange30dPct: number | null;
  top10Pct: number | null;
  history: Array<{ date: string; holders: number }>;
  topHolders: TokenTopHolder[];
}

export interface PerpUnderlyingSnapshot {
  id: string;
  symbol: string;
  name: string;
  underlyingType: 'rwa' | 'coin';
  priceUsd: number;
  priceChange24hPct: number | null;
  openInterestUsd: number;
  oiChange1hPct: number | null;
  oiChange24hPct: number | null;
  fundingRatePct: number | null;
  volume24hUsd: number;
}

export interface TickerIntelligenceResponse {
  ticker: string;
  asOfTs: number;
  refPriceUsd: number | null;
  cexVsDex: {
    cexCount: number;
    dexCount: number;
    bestCexPriceUsd: number | null;
    bestCexMarket: string | null;
    bestCexSpreadBps: number | null;
    bestDexPriceUsd: number | null;
    bestDexSpreadBps: number | null;
    totalCexDepth2PctUsd: number;
    totalDexDepth2PctUsd: number;
    cexVsSolanaDexBasisBps: number | null;
    venues: TickerVenueRow[];
  };
  solanaPools: {
    totalTvlUsd: number;
    totalVolume24hUsd: number;
    poolCount: number;
    pools: TickerMultiPoolRow[];
  };
  topTraders: TokenTopTrader[];
  holderAnalytics: IssuerHolderAnalytics[];
  derivatives: {
    equityPerp: PerpUnderlyingSnapshot | null;
    cryptoStress: PerpUnderlyingSnapshot[];
  };
}

export interface RwaIssuerOverview {
  id: string;
  name: string;
  marketCapUsd: number;
  volume24hUsd: number;
  change24hPct: number | null;
  volumeSharePct: number;
  trackedInBetweenBells: boolean;
}

export interface RwaTopStock {
  id: string;
  symbol: string;
  name: string;
  priceUsd: number;
  marketCapUsd: number;
  volume24hUsd: number;
  change24hPct: number | null;
  isTrackedHere: boolean;
}

export interface RwaEcosystemResponse {
  asOfTs: number;
  totalTokenizedStocksMcapUsd: number;
  totalTokenizedStocksVol24hUsd: number;
  totalTokenizedStocksChange24hPct: number | null;
  totalRwaAssetsTracked: number;
  totalRwaIssuersCount: number;
  issuers: RwaIssuerOverview[];
  topRwaStocks: RwaTopStock[];
  rwaPerpLeaders: PerpUnderlyingSnapshot[];
}
