import type {
  OhlcvCandle,
  SessionType,
  StripRow,
  SwapPrint,
  VerdictType,
} from '@between-bells/shared';

export const TRADING_DAYS_PER_YEAR = 252;
export const OVERNIGHT_TRADING_DAY_EQUIV = 0.55;
export const WEEKEND_TRADING_DAY_EQUIV = 1.5;
export const MIN_CANDLE_VOLUME_USD = 25;

/**
 * Filters out zero-volume ghost candles and sub-dust prints (< minVolumeUsd) that distort
 * drift peaks, cross-issuer dispersion, and chart scales.
 * Never returns volumeUsd <= 0 candles; falls back to volumeUsd > 0 only if no candle reaches minVolumeUsd.
 */
export function filterMeaningfulCandles(
  candles: OhlcvCandle[],
  minVolumeUsd = MIN_CANDLE_VOLUME_USD
): OhlcvCandle[] {
  const traded = candles.filter(
    (c) =>
      Number.isFinite(c.close) && c.close > 0 && Number.isFinite(c.volumeUsd) && c.volumeUsd > 0
  );
  if (traded.length === 0) return [];
  const meaningful = traded.filter((c) => c.volumeUsd >= minVolumeUsd);
  return meaningful.length > 0 ? meaningful : traded;
}

export function round(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function median(values: number[]): number | null {
  const clean = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (clean.length === 0) return null;
  const mid = Math.floor(clean.length / 2);
  return clean.length % 2 === 1 ? clean[mid] : (clean[mid - 1] + clean[mid]) / 2;
}

export function mean(values: number[]): number | null {
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length === 0) return null;
  return clean.reduce((acc, v) => acc + v, 0) / clean.length;
}

/**
 * 1. Off-Hours Drift (Delta_drift in bps):
 * ((P_sol(t) - S_c) / S_c) * 10,000
 */
export function computeDriftBps(priceUsd: number, refCloseUsd: number): number {
  if (!Number.isFinite(priceUsd) || !Number.isFinite(refCloseUsd) || refCloseUsd <= 0) {
    return 0;
  }
  return ((priceUsd - refCloseUsd) / refCloseUsd) * 10_000;
}

/**
 * 2. Cross-Issuer Dispersion (D_iss in bps):
 * Supports 2+ active Solana issuers: ((max(P) - min(P)) / S_c) * 10,000
 */
export function computeDispersionBps(
  issuerPricesUsd: number[],
  refCloseUsd: number
): number | null {
  const valid = issuerPricesUsd.filter((p) => Number.isFinite(p) && p > 0);
  if (valid.length < 2 || !Number.isFinite(refCloseUsd) || refCloseUsd <= 0) {
    return null;
  }
  const hi = Math.max(...valid);
  const lo = Math.min(...valid);
  return ((hi - lo) / refCloseUsd) * 10_000;
}

/**
 * 3. Annualized Realized Volatility (sigma_ann) from daily close-to-close log returns.
 */
export function computeAnnualizedVolatility(dailyCloses: number[]): number {
  const clean = dailyCloses.filter((p) => Number.isFinite(p) && p > 0);
  if (clean.length < 5) return 0.35; // conservative fallback if short history
  const logReturns: number[] = [];
  for (let i = 1; i < clean.length; i++) {
    logReturns.push(Math.log(clean[i] / clean[i - 1]));
  }
  const avg = logReturns.reduce((a, b) => a + b, 0) / logReturns.length;
  const variance =
    logReturns.reduce((acc, r) => acc + (r - avg) ** 2, 0) / Math.max(1, logReturns.length - 1);
  const dailyVol = Math.sqrt(variance);
  const ann = dailyVol * Math.sqrt(TRADING_DAYS_PER_YEAR);
  return Math.max(0.08, Math.min(2.5, ann));
}

/**
 * 4. Expanding ±1-sigma Expected Closure Variance Corridor (bps)
 * Scales with annualized realized volatility and elapsed closure duration sqrt(tau(t)).
 */
export function getClosureTradingDayEquiv(sessionType: SessionType, durationHours: number): number {
  if (sessionType === 'overnight') return OVERNIGHT_TRADING_DAY_EQUIV;
  if (sessionType === 'holiday') return 1.0;
  if (sessionType === 'holiday_weekend') {
    return WEEKEND_TRADING_DAY_EQUIV * (Math.max(durationHours, 65.5) / 65.5);
  }
  return WEEKEND_TRADING_DAY_EQUIV;
}

export function computeModelBandBps(params: {
  ts: number;
  closeTs: number;
  openTs: number;
  sigmaAnn: number;
  sessionType: SessionType;
}): number {
  const { ts, closeTs, openTs, sigmaAnn, sessionType } = params;
  if (openTs <= closeTs || !Number.isFinite(sigmaAnn) || sigmaAnn <= 0) return 0;
  const durationHours = (openTs - closeTs) / 3600;
  const u = Math.max(0, Math.min(1, (ts - closeTs) / (openTs - closeTs)));
  const equivDays = getClosureTradingDayEquiv(sessionType, durationHours);
  const tau = u * (equivDays / TRADING_DAYS_PER_YEAR);
  return sigmaAnn * Math.sqrt(tau) * 10_000;
}

/**
 * Theoretical zero-rate Black-Scholes small-tau ATM put benchmark:
 * TLP_put ≈ (1 / sqrt(2 * pi)) * sigma_ann * sqrt(tau) ≈ 0.3989 * sigma_ann * sqrt(tau)
 * Included solely as an analytical reference in methodology notes/notebooks.
 */
export function computeTheoreticalPutTlpBps(
  sigmaAnn: number,
  sessionType: SessionType,
  durationHours: number
): number {
  const equivDays = getClosureTradingDayEquiv(sessionType, durationHours);
  const tau = equivDays / TRADING_DAYS_PER_YEAR;
  return (1 / Math.sqrt(2 * Math.PI)) * sigmaAnn * Math.sqrt(tau) * 10_000;
}

export interface SettlementDecomposition {
  offHoursMoveBps: number;
  officialGapBps: number;
  openingBasisBps: number;
  realizedTlpBps: number;
  snapBackTotalBps: number;
  discoverySharePct: number | null;
  verdict: VerdictType;
}

/**
 * 5. Opening Reversal & Discovery Decomposition (Realized TLP):
 * Cleanly separates:
 * - PRICE_DISCOVERY (on-chain predicted >=70% of official open in same direction)
 * - PARTIAL_OVERSHOOT (same direction, 30-70% confirmed, rest snapped back)
 * - MIRAGE_REVERSAL (wrong direction or <30% confirmed — high Realized TLP)
 * - STALE_TAPE (Wall Street gapped >= threshold while on-chain barely moved — NOT counted as overshoot!)
 * - QUIET_TAPE (neither venue moved meaningfully)
 */
export function decomposeOpeningSettlement(params: {
  refCloseUsd: number;
  preOpenSolUsd: number;
  officialOpenUsd: number;
  quietThresholdBps?: number;
}): SettlementDecomposition {
  const { refCloseUsd, preOpenSolUsd, officialOpenUsd, quietThresholdBps = 15 } = params;
  const offHoursMoveBps = computeDriftBps(preOpenSolUsd, refCloseUsd);
  const officialGapBps = computeDriftBps(officialOpenUsd, refCloseUsd);
  const openingBasisBps =
    officialOpenUsd > 0 ? ((preOpenSolUsd - officialOpenUsd) / officialOpenUsd) * 10_000 : 0;
  const snapBackTotalBps = Math.abs(offHoursMoveBps - officialGapBps);

  const absOff = Math.abs(offHoursMoveBps);
  const absOpen = Math.abs(officialGapBps);

  if (absOff < quietThresholdBps && absOpen < quietThresholdBps) {
    return {
      offHoursMoveBps: round(offHoursMoveBps, 2),
      officialGapBps: round(officialGapBps, 2),
      openingBasisBps: round(openingBasisBps, 2),
      realizedTlpBps: 0,
      snapBackTotalBps: round(snapBackTotalBps, 2),
      discoverySharePct: null,
      verdict: 'QUIET_TAPE',
    };
  }

  if (absOff < quietThresholdBps && absOpen >= quietThresholdBps) {
    return {
      offHoursMoveBps: round(offHoursMoveBps, 2),
      officialGapBps: round(officialGapBps, 2),
      openingBasisBps: round(openingBasisBps, 2),
      realizedTlpBps: 0,
      snapBackTotalBps: round(snapBackTotalBps, 2),
      discoverySharePct: 0,
      verdict: 'STALE_TAPE',
    };
  }

  const sameSign =
    (offHoursMoveBps > 0 && officialGapBps > 0) || (offHoursMoveBps < 0 && officialGapBps < 0);

  if (!sameSign) {
    // Entire off-hours move was wrong-way overshoot that reversed at open
    return {
      offHoursMoveBps: round(offHoursMoveBps, 2),
      officialGapBps: round(officialGapBps, 2),
      openingBasisBps: round(openingBasisBps, 2),
      realizedTlpBps: round(absOff, 2),
      snapBackTotalBps: round(snapBackTotalBps, 2),
      discoverySharePct: 0,
      verdict: 'MIRAGE_REVERSAL',
    };
  }

  // Same direction: either confirmed/under-reacted (realizedTlp = 0) or overshot (realizedTlp = absOff - absOpen)
  const realizedTlpBps = absOff > absOpen ? absOff - absOpen : 0;
  const discoverySharePct = Math.min(100, (absOpen / absOff) * 100);

  let verdict: VerdictType;
  if (discoverySharePct >= 70) {
    verdict = 'PRICE_DISCOVERY';
  } else if (discoverySharePct >= 30) {
    verdict = 'PARTIAL_OVERSHOOT';
  } else {
    verdict = 'MIRAGE_REVERSAL';
  }

  return {
    offHoursMoveBps: round(offHoursMoveBps, 2),
    officialGapBps: round(officialGapBps, 2),
    openingBasisBps: round(openingBasisBps, 2),
    realizedTlpBps: round(realizedTlpBps, 2),
    snapBackTotalBps: round(snapBackTotalBps, 2),
    discoverySharePct: round(discoverySharePct, 1),
    verdict,
  };
}

/**
 * 6. Post-Open Convergence Time (minutes):
 * Time elapsed after NYSE 09:30 ET open until the Solana pool CLOSES within ±toleranceBps
 * of live intraday NYSE spot S(t) (when provided) or officialOpenUsd.
 * Uses candle close (not intrabar wicks) so a single brief wick touch on a dislocated open
 * bar never reports a false 0 min convergence.
 */
export function computeConvergenceMinutes(params: {
  candles: OhlcvCandle[];
  officialOpenUsd: number;
  openTs: number;
  toleranceBps?: number;
  spotCandles?: Array<{ ts: number; close: number }>;
}): number | null {
  const { candles, officialOpenUsd, openTs, toleranceBps = 25, spotCandles } = params;
  if (!Number.isFinite(officialOpenUsd) || officialOpenUsd <= 0) return null;

  const postOpen = filterMeaningfulCandles(
    candles.filter((c) => c.ts >= openTs && c.ts <= openTs + 4 * 3600)
  ).sort((a, b) => a.ts - b.ts);

  if (postOpen.length === 0) return null;

  const spotByTs = new Map<number, number>();
  if (spotCandles) {
    for (const s of spotCandles) {
      if (Number.isFinite(s.close) && s.close > 0) {
        spotByTs.set(s.ts, s.close);
      }
    }
  }
  const sortedSpotTs = [...spotByTs.keys()].sort((a, b) => a - b);

  const getTargetAt = (ts: number): number => {
    if (sortedSpotTs.length === 0) return officialOpenUsd;
    const exact = spotByTs.get(ts);
    if (exact !== undefined) return exact;
    // Latest spot bar <= ts within 15 minutes
    let best: number | null = null;
    for (let i = sortedSpotTs.length - 1; i >= 0; i--) {
      const st = sortedSpotTs[i];
      if (st <= ts) {
        if (ts - st <= 900) best = spotByTs.get(st) ?? null;
        break;
      }
    }
    return best ?? officialOpenUsd;
  };

  for (const candle of postOpen) {
    const target = getTargetAt(candle.ts);
    const diffBps = Math.abs(((candle.close - target) / target) * 10_000);
    if (diffBps <= toleranceBps) {
      return Math.max(0, Math.round((candle.ts - openTs) / 60));
    }
  }
  return null;
}

/**
 * 7. Liquidity Fragility & Impact Metrics:
 * - Reserve Fragility Ratio = weekdayMedianReserveUsd / offHoursMedianReserveUsd
 * - Standardized 50/50 constant-product AMM slippage floor (transparent, no hidden fudge scalars):
 *   - 1% execution slippage trade size = 0.005 * R_USD (since Q / (0.5*R_USD + Q) ≈ 0.01)
 *   - 1% marginal price shift trade size = 0.002494 * R_USD
 * - Empirical observed trade impact (bps per $10k) measured directly from actual swap prints.
 */
export function computeFragilityRatio(
  weekdayMedianReserveUsd: number | null,
  offHoursMedianReserveUsd: number | null
): number | null {
  if (
    weekdayMedianReserveUsd === null ||
    offHoursMedianReserveUsd === null ||
    weekdayMedianReserveUsd <= 0 ||
    offHoursMedianReserveUsd <= 0
  ) {
    return null;
  }
  return round(weekdayMedianReserveUsd / offHoursMedianReserveUsd, 2);
}

/**
 * Trade size Q (USD) that produces 1.00% average execution price slippage on a standardized
 * 50/50 constant-product pool: buying with Q USDC on reserve Y = 0.5*R gives P_exec / P_0 = 1 + Q/Y,
 * so Q / (0.5 * R) = 0.01 => Q = 0.005 * R.
 */
export function computeCostToMove1PctUsd(reserveUsd: number | null): number | null {
  if (reserveUsd === null || !Number.isFinite(reserveUsd) || reserveUsd <= 0) return null;
  return round(0.005 * reserveUsd, 0);
}

/**
 * Average execution price slippage (bps) + pool fee for buying with tradeSizeUsd on a full-range
 * 50/50 constant-product pool: ((P_exec - P_0) / P_0) = Q / (0.5 * R).
 */
export function estimateConstantProductSlippageBps(
  tradeSizeUsd: number,
  reserveUsd: number,
  poolFeeBps = 25
): number {
  if (!Number.isFinite(tradeSizeUsd) || tradeSizeUsd <= 0) return poolFeeBps;
  if (!Number.isFinite(reserveUsd) || reserveUsd <= 0) return 10_000;
  const halfReserve = 0.5 * reserveUsd;
  const priceImpactBps = (tradeSizeUsd / halfReserve) * 10_000;
  return round(priceImpactBps + poolFeeBps, 2);
}

/**
 * Empirical Observed Trade Impact (signed volume-weighted Kyle's lambda in bps per $10k):
 * Regresses signed trade-to-trade price changes r_i (bps) on signed order flow
 * x_i = sign_i * (Q_i / $10,000) through the origin: lambda_hat = sum(x_i * r_i) / sum(x_i^2).
 *
 * Uses the immediately preceding non-dust print (volumeUsd >= $10) within maxGapSec (default 180s)
 * as the pre-trade reference price, evaluating only meaningful swaps (volumeUsd >= minTradeUsd,
 * default $1,000) so small retail spread-bounces cannot explode into hundreds of bps/$10k noise.
 * Returns null ("Calibrating") when fewer than minPairs observations exist or lambda <= 0.
 */
export function computeEmpiricalImpactBpsPer10k(
  prints: Pick<SwapPrint, 'ts' | 'side' | 'priceUsd' | 'volumeUsd'>[],
  opts?: {
    minTradeUsd?: number;
    minPrevUsd?: number;
    maxGapSec?: number;
    minPairs?: number;
    maxReturnBps?: number;
  }
): number | null {
  const minTradeUsd = opts?.minTradeUsd ?? 1_000;
  const minPrevUsd = opts?.minPrevUsd ?? 10;
  const maxGapSec = opts?.maxGapSec ?? 180;
  const minPairs = opts?.minPairs ?? 6;
  const maxReturnBps = opts?.maxReturnBps ?? 250;

  const sorted = [...prints]
    .filter(
      (p) =>
        Number.isFinite(p.priceUsd) &&
        p.priceUsd > 0 &&
        Number.isFinite(p.volumeUsd) &&
        p.volumeUsd >= minPrevUsd
    )
    .sort((a, b) => a.ts - b.ts);

  if (sorted.length < minPairs + 1) return null;

  let pairCount = 0;
  let sumXY = 0;
  let sumX2 = 0;

  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (curr.volumeUsd < minTradeUsd) continue;
    const dt = curr.ts - prev.ts;
    // Skip same-second bundles (dt === 0) whose intra-block ordering from DESC DB queries is ambiguous
    if (dt <= 0 || dt > maxGapSec) continue;

    const retBps = ((curr.priceUsd - prev.priceUsd) / prev.priceUsd) * 10_000;
    if (!Number.isFinite(retBps) || Math.abs(retBps) > maxReturnBps) continue;

    const sign = curr.side === 'sell' ? -1 : 1;
    const signedSize10k = sign * (curr.volumeUsd / 10_000);
    pairCount += 1;
    sumXY += signedSize10k * retBps;
    sumX2 += signedSize10k * signedSize10k;
  }

  if (pairCount < minPairs || sumX2 <= 0) return null;
  const lambda = sumXY / sumX2;
  if (!Number.isFinite(lambda) || lambda <= 0 || lambda > 5_000) return null;
  return round(lambda, 2);
}

/**
 * Picks volume-weighted average price strictly before openTs in [openTs - windowSec, openTs),
 * excluding the post-open bar at ts === openTs (which covers [09:30, 09:35) ET) and zero/dust bars.
 * Falls back to the last meaningful candle close strictly before openTs.
 */
export function computePreOpenPrice(
  candles: OhlcvCandle[],
  openTs: number,
  windowSec = 1800,
  minVolumeUsd = MIN_CANDLE_VOLUME_USD
): number | null {
  const beforeOpen = filterMeaningfulCandles(
    candles.filter((c) => c.ts < openTs),
    minVolumeUsd
  ).sort((a, b) => a.ts - b.ts);
  if (beforeOpen.length === 0) return null;

  const inWindow = beforeOpen.filter((c) => c.ts >= openTs - windowSec);
  if (inWindow.length > 0) {
    let sumPV = 0;
    let sumV = 0;
    for (const c of inWindow) {
      const w = Math.max(0, c.volumeUsd);
      sumPV += c.close * w;
      sumV += w;
    }
    if (sumV > 0) return sumPV / sumV;
    return inWindow[inWindow.length - 1].close;
  }
  return beforeOpen[beforeOpen.length - 1].close;
}

/**
 * Finds the meaningful candle with maximum absolute drift inside the True Dark Window [darkStartTs, darkEndTs).
 */
export function computeDarkWindowPeak(
  candles: OhlcvCandle[],
  refCloseUsd: number,
  darkStartTs: number,
  darkEndTs: number,
  minVolumeUsd = MIN_CANDLE_VOLUME_USD
): { priceUsd: number; driftBps: number; ts: number } | null {
  if (darkEndTs <= darkStartTs) return null;
  const inDark = filterMeaningfulCandles(
    candles.filter((c) => c.ts >= darkStartTs && c.ts < darkEndTs),
    minVolumeUsd
  );
  if (inDark.length === 0) return null;

  let best = inDark[0];
  let bestAbs = Math.abs(computeDriftBps(best.close, refCloseUsd));
  for (const c of inDark) {
    const abs = Math.abs(computeDriftBps(c.close, refCloseUsd));
    if (abs > bestAbs) {
      best = c;
      bestAbs = abs;
    }
  }
  return {
    priceUsd: best.close,
    driftBps: round(computeDriftBps(best.close, refCloseUsd), 2),
    ts: best.ts,
  };
}

export interface LivePoolQuote {
  priceUsd: number;
  reserveUsd: number | null;
}

/**
 * Strictly resolves a CoinGecko G1 (OnchainSimpleTokenPrice) message to a tracked pool ONLY when
 * the message's pool address (`pa`) matches an actively tracked pool. Never falls back by token
 * mint (`ta`), preventing another pool's TVL from overwriting our tracked pool's reserve.
 */
export function matchG1TrackedPool<T>(
  poolsByAddr: ReadonlyMap<string, T>,
  poolAddress: unknown
): T | undefined {
  if (typeof poolAddress !== 'string' || poolAddress.length === 0) return undefined;
  return poolsByAddr.get(poolAddress);
}

/**
 * Overlays live WebSocket quotes onto a StripRow while keeping derived fields
 * (latestDriftBps, costToMove1PctUsd, primaryDriftBps, liveDispersionBps) strictly in sync.
 */
export function overlayLiveQuotesOnStripRow(
  row: StripRow,
  getQuote: (poolAddress: string) => LivePoolQuote | undefined
): StripRow {
  let updated = false;
  const issuers = row.issuers.map((iss) => {
    const live = getQuote(iss.poolAddress);
    if (!live || !Number.isFinite(live.priceUsd) || live.priceUsd <= 0) return iss;
    updated = true;
    const nextReserveUsd =
      live.reserveUsd !== null && Number.isFinite(live.reserveUsd) && live.reserveUsd > 0
        ? Math.round(live.reserveUsd)
        : iss.reserveUsd;
    return {
      ...iss,
      latestPriceUsd: round(live.priceUsd, 4),
      latestDriftBps: round(computeDriftBps(live.priceUsd, row.refCloseUsd), 2),
      reserveUsd: nextReserveUsd,
      costToMove1PctUsd: computeCostToMove1PctUsd(nextReserveUsd),
    };
  });

  if (!updated) return row;

  const prices = issuers
    .map((i) => i.latestPriceUsd)
    .filter((p): p is number => p !== null && p > 0);
  const liveDispersionBps =
    prices.length >= 2 ? round(computeDispersionBps(prices, row.refCloseUsd) ?? 0, 2) : null;

  return {
    ...row,
    issuers,
    primaryDriftBps: issuers[0]?.latestDriftBps ?? row.primaryDriftBps,
    costToMove1PctUsd: issuers[0]?.costToMove1PctUsd ?? row.costToMove1PctUsd,
    liveDispersionBps,
  };
}

/**
 * Symmetric single-issuer depeg detector on a settled dual-issuer row:
 * returns true if ANY issuer deviated >= 200 bps from officialOpenUsd while ANOTHER issuer
 * on the same ticker tracked officialOpenUsd within <= 100 bps (and >= 200 bps closer).
 */
export function isIssuerSpecificDepeg(row: StripRow): boolean {
  if (!row.isDualIssuer || row.officialOpenUsd === null || row.officialOpenUsd <= 0) return false;
  const gaps: number[] = [];
  for (const iss of row.issuers) {
    const px = iss.preOpenPriceUsd;
    if (px === null || px === undefined || px <= 0) continue;
    gaps.push(Math.abs(((px - row.officialOpenUsd) / row.officialOpenUsd) * 10_000));
  }
  if (gaps.length < 2) return false;
  const minGap = Math.min(...gaps);
  const maxGap = Math.max(...gaps);
  return maxGap >= 200 && minGap <= 100 && maxGap - minGap >= 200;
}

/**
 * Checks specifically whether the primary issuer (issuers[0]) is the depegged outlier
 * while a secondary issuer tracked officialOpenUsd closely.
 */
export function isPrimaryIssuerDepeg(row: StripRow): boolean {
  if (!row.isDualIssuer || row.officialOpenUsd === null || row.officialOpenUsd <= 0) return false;
  const primaryPx = row.issuers[0]?.preOpenPriceUsd;
  if (primaryPx === null || primaryPx === undefined || primaryPx <= 0) return false;
  const primaryGapBps = Math.abs(
    ((primaryPx - row.officialOpenUsd) / row.officialOpenUsd) * 10_000
  );
  if (primaryGapBps < 200) return false;

  for (let i = 1; i < row.issuers.length; i++) {
    const altPx = row.issuers[i]?.preOpenPriceUsd;
    if (altPx === null || altPx === undefined || altPx <= 0) continue;
    const altGapBps = Math.abs(((altPx - row.officialOpenUsd) / row.officialOpenUsd) * 10_000);
    if (altGapBps <= 100 && primaryGapBps - altGapBps >= 200) {
      return true;
    }
  }
  return false;
}

/**
 * A session's headline "Peak Split": the widest xStocks vs. Backpack divergence any single
 * ticker reached during the closure. Single-issuer tickers carry no split and are ignored.
 */
export function computeSessionPeakSplitBps(
  rows: ReadonlyArray<Pick<StripRow, 'peakDispersionBps'>>
): number | null {
  const splits = rows
    .map((r) => r.peakDispersionBps)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  return splits.length > 0 ? Math.max(...splits) : null;
}

/**
 * Term-structure "Avg Peak Split" for a closure bucket: the mean of each session's headline
 * Peak Split, so a bucket holding one session shows exactly that session's edition-card figure.
 */
export function computeMeanSessionPeakSplitBps(
  rowsBySession: ReadonlyArray<ReadonlyArray<Pick<StripRow, 'peakDispersionBps'>>>
): number | null {
  const peaks = rowsBySession
    .map((rows) => computeSessionPeakSplitBps(rows))
    .filter((v): v is number => v !== null);
  if (peaks.length === 0) return null;
  return Math.round((peaks.reduce((a, b) => a + b, 0) / peaks.length) * 10) / 10;
}
