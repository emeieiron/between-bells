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
export type SessionStatus = 'scheduled' | 'live' | 'settled';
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
  openDate: string;  // YYYY-MM-DD (America/New_York)
  closeTs: number;   // Unix seconds
  openTs: number;    // Unix seconds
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

export interface DossierResponse {
  session: SessionSummary;
  stripRow: StripRow;
  series: AlignedSeriesPoint[];
  recentPrints: SwapPrint[];
  methodologyNote: string;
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
}

export type SseEvent =
  | { type: 'heartbeat'; ts: number; clock: MarketClockState }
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
    };
