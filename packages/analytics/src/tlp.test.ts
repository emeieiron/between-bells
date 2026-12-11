import type { OhlcvCandle, StripRow } from '@between-bells/shared';
import { describe, expect, it } from 'vitest';
import {
  computeAnnualizedVolatility,
  computeConvergenceMinutes,
  computeCostToMove1PctUsd,
  computeDarkWindowPeak,
  computeDispersionBps,
  computeDriftBps,
  computeEmpiricalImpactBpsPer10k,
  computeFragilityRatio,
  computeMeanSessionPeakSplitBps,
  computeModelBandBps,
  computePreOpenPrice,
  computeSessionPeakSplitBps,
  decomposeOpeningSettlement,
  estimateConstantProductSlippageBps,
  filterMeaningfulCandles,
  getClosureTradingDayEquiv,
  isIssuerSpecificDepeg,
  matchG1TrackedPool,
  overlayLiveQuotesOnStripRow,
} from './tlp.js';

describe('Between Bells Analytics Engine (TLP)', () => {
  it('computes drift and multi-issuer dispersion accurately', () => {
    expect(computeDriftBps(404, 400)).toBeCloseTo(100, 4);
    expect(computeDriftBps(396, 400)).toBeCloseTo(-100, 4);
    expect(computeDriftBps(100, 0)).toBe(0);

    expect(computeDispersionBps([420, 416], 400)).toBeCloseTo(100, 4);
    expect(computeDispersionBps([420, 418, 415], 400)).toBeCloseTo(125, 4);
    expect(computeDispersionBps([420], 400)).toBeNull();
  });

  it('decomposes all five settlement regimes without false-overshoot bugs', () => {
    // 1. Price discovery: on-chain +150 bps, Wall Street opens +140 bps
    const disc = decomposeOpeningSettlement({
      refCloseUsd: 100,
      preOpenSolUsd: 101.5,
      officialOpenUsd: 101.4,
    });
    expect(disc.verdict).toBe('PRICE_DISCOVERY');
    expect(disc.realizedTlpBps).toBeCloseTo(10, 1);
    expect(disc.discoverySharePct).toBeGreaterThan(90);

    // 2. Partial overshoot: on-chain +200 bps, Wall Street opens +100 bps
    const partial = decomposeOpeningSettlement({
      refCloseUsd: 100,
      preOpenSolUsd: 102,
      officialOpenUsd: 101,
    });
    expect(partial.verdict).toBe('PARTIAL_OVERSHOOT');
    expect(partial.realizedTlpBps).toBeCloseTo(100, 1);
    expect(partial.discoverySharePct).toBeCloseTo(50, 1);

    // 3. Mirage / Reversal: on-chain +200 bps, Wall Street opens -40 bps
    const mirage = decomposeOpeningSettlement({
      refCloseUsd: 100,
      preOpenSolUsd: 102,
      officialOpenUsd: 99.6,
    });
    expect(mirage.verdict).toBe('MIRAGE_REVERSAL');
    expect(mirage.realizedTlpBps).toBeCloseTo(200, 1);
    expect(mirage.snapBackTotalBps).toBeCloseTo(240, 1);
    expect(mirage.discoverySharePct).toBe(0);

    // 4. Stale / Lagging tape: on-chain +5 bps, Wall Street gaps -300 bps (NOT a 305 bps overshoot!)
    const stale = decomposeOpeningSettlement({
      refCloseUsd: 100,
      preOpenSolUsd: 100.05,
      officialOpenUsd: 97.0,
    });
    expect(stale.verdict).toBe('STALE_TAPE');
    expect(stale.realizedTlpBps).toBe(0);
    expect(stale.discoverySharePct).toBe(0);

    // 5. Quiet tape: minimal movement in both venues
    const quiet = decomposeOpeningSettlement({
      refCloseUsd: 100,
      preOpenSolUsd: 100.05,
      officialOpenUsd: 99.95,
    });
    expect(quiet.verdict).toBe('QUIET_TAPE');
    expect(quiet.realizedTlpBps).toBe(0);
    expect(quiet.discoverySharePct).toBeNull();
  });

  it('expands ±1σ volatility corridor monotonically with elapsed time and closure type', () => {
    const closeTs = 1_700_000_000;
    const wkndOpenTs = closeTs + 65.5 * 3600;
    const ovnOpenTs = closeTs + 17.5 * 3600;
    const b0 = computeModelBandBps({
      ts: closeTs,
      closeTs,
      openTs: wkndOpenTs,
      sigmaAnn: 0.5,
      sessionType: 'weekend',
    });
    const bMid = computeModelBandBps({
      ts: closeTs + 32.75 * 3600,
      closeTs,
      openTs: wkndOpenTs,
      sigmaAnn: 0.5,
      sessionType: 'weekend',
    });
    const bEndWknd = computeModelBandBps({
      ts: wkndOpenTs,
      closeTs,
      openTs: wkndOpenTs,
      sigmaAnn: 0.5,
      sessionType: 'weekend',
    });
    const bEndOvn = computeModelBandBps({
      ts: ovnOpenTs,
      closeTs,
      openTs: ovnOpenTs,
      sigmaAnn: 0.5,
      sessionType: 'overnight',
    });

    expect(b0).toBe(0);
    expect(bMid).toBeGreaterThan(0);
    expect(bEndWknd).toBeGreaterThan(bMid);
    expect(bEndWknd).toBeGreaterThan(bEndOvn);
  });

  it('measures post-open convergence minutes accurately (rejecting single-wick false 0 min)', () => {
    const openTs = 1_700_000_000;
    // Bar 0 wicks down to 100.0 (touching open) but closes at 101.6 (+160 bps away!) -> MUST NOT return 0 min!
    const candles = [
      {
        poolAddress: 'p',
        timeframe: '5m' as const,
        ts: openTs,
        open: 102,
        high: 102.2,
        low: 100.0,
        close: 101.6,
        volumeUsd: 1000,
      },
      {
        poolAddress: 'p',
        timeframe: '5m' as const,
        ts: openTs + 300,
        open: 101.6,
        high: 101.6,
        low: 100.8,
        close: 100.9,
        volumeUsd: 1000,
      },
      {
        poolAddress: 'p',
        timeframe: '5m' as const,
        ts: openTs + 900,
        open: 100.9,
        high: 100.9,
        low: 100.1,
        close: 100.2,
        volumeUsd: 1000,
      },
    ];
    expect(
      computeConvergenceMinutes({ candles, officialOpenUsd: 100, openTs, toleranceBps: 25 })
    ).toBe(15);

    // Intraday spot override: if NYSE spot moved up to 101.5 at openTs + 300, close=100.9 is NOT converged,
    // whereas if NYSE spot is 100.8 at openTs + 300, close=100.9 IS converged at 5 min!
    expect(
      computeConvergenceMinutes({
        candles,
        officialOpenUsd: 100,
        openTs,
        toleranceBps: 25,
        spotCandles: [
          { ts: openTs, close: 100.0 },
          { ts: openTs + 300, close: 100.8 },
        ],
      })
    ).toBe(5);
  });

  it('computes reserve fragility, exact constant-product impact, and signed Kyle lambda', () => {
    expect(computeFragilityRatio(2_000_000, 800_000)).toBe(2.5);
    expect(computeFragilityRatio(null, 800_000)).toBeNull();
    // Exact 50/50 constant-product average execution price slippage: Q / (0.5 * R) = 0.01 => Q = 0.005 * R
    expect(computeCostToMove1PctUsd(1_000_000)).toBe(5000);
    expect(estimateConstantProductSlippageBps(5000, 1_000_000, 25)).toBeCloseTo(125, 0);

    // Known signed Kyle's lambda = 10 bps per $10k across >= 6 meaningful swaps (even with same-second ties present!)
    const prints = [
      { ts: 1180, side: 'buy' as const, priceUsd: 100.2, volumeUsd: 10000 },
      { ts: 1150, side: 'sell' as const, priceUsd: 100.1, volumeUsd: 5000 },
      { ts: 1120, side: 'buy' as const, priceUsd: 100.15, volumeUsd: 10000 },
      { ts: 1120, side: 'sell' as const, priceUsd: 100.15, volumeUsd: 8000 }, // dt=0 tie ignored safely
      { ts: 1090, side: 'sell' as const, priceUsd: 100.05, volumeUsd: 10000 },
      { ts: 1060, side: 'buy' as const, priceUsd: 100.15, volumeUsd: 10000 },
      { ts: 1030, side: 'buy' as const, priceUsd: 100.05, volumeUsd: 5000 },
      { ts: 1000, side: 'buy' as const, priceUsd: 100.0, volumeUsd: 2000 },
    ];
    const imp = computeEmpiricalImpactBpsPer10k(prints);
    expect(imp).not.toBeNull();
    expect(imp!).toBeGreaterThan(9);
    expect(imp!).toBeLessThan(11);
  });

  it('computes plausible annualized volatility from daily closes', () => {
    const closes = [100, 102, 101, 104, 103, 106, 105, 108, 107, 110, 109, 112];
    const vol = computeAnnualizedVolatility(closes);
    expect(vol).toBeGreaterThan(0.15);
    expect(vol).toBeLessThan(0.6);
  });

  // =========================================================================
  // Regression Tests for the 4 Microstructure / Data Integrity Bugs
  // =========================================================================

  it('Bug 1 regression: computePreOpenPrice strictly excludes the post-open 09:30 ET (ts === openTs) bar', () => {
    // Reproduces 2026-11-27 Black Friday META:
    // Close = $628.96, Open = $630.83 (+30 bps).
    // Real pre-open 14:25Z candle = $631.07 (vol $6,394).
    // Post-open 14:30Z candle (ts === openTs) spiked to $640.83 (vol $39,908).
    const openTs = 1_796_049_000; // 2026-11-30T14:30:00Z
    const candles: OhlcvCandle[] = [
      {
        poolAddress: 'meta',
        timeframe: '5m',
        ts: openTs - 600,
        open: 630.8,
        high: 631.2,
        low: 630.5,
        close: 630.9,
        volumeUsd: 2100,
      },
      {
        poolAddress: 'meta',
        timeframe: '5m',
        ts: openTs - 300,
        open: 630.9,
        high: 631.3,
        low: 630.8,
        close: 631.07,
        volumeUsd: 6394,
      },
      {
        poolAddress: 'meta',
        timeframe: '5m',
        ts: openTs,
        open: 631.07,
        high: 641.2,
        low: 630.83,
        close: 640.83,
        volumeUsd: 39908,
      },
    ];

    const preOpen = computePreOpenPrice(candles, openTs, 1800);
    expect(preOpen).not.toBeNull();
    expect(preOpen!).toBeCloseTo(631.03, 1);
    expect(preOpen!).toBeLessThan(632); // MUST NOT be pulled to $639.08 by the 14:30Z bar

    const dec = decomposeOpeningSettlement({
      refCloseUsd: 628.96,
      preOpenSolUsd: preOpen!,
      officialOpenUsd: 630.83,
    });
    expect(dec.verdict).toBe('PRICE_DISCOVERY');
    expect(dec.realizedTlpBps).toBeLessThan(10); // MUST NOT fabricate a 131 bps MIRAGE_REVERSAL
  });

  it('Bug 2 regression: small $250 retail spread bounces and multi-minute drift do not explode Observed Impact', () => {
    // Reproduces the NVDA/TSLA/GOOGL/META failure where $250 swaps 10 minutes apart with ±12 bps bounce
    // previously exploded into ~480 bps/$10k noise.
    const noisyRetailPrints = [
      { ts: 1000, side: 'buy' as const, priceUsd: 200.0, volumeUsd: 260 },
      { ts: 1600, side: 'sell' as const, priceUsd: 200.24, volumeUsd: 255 }, // +12 bps bounce, 10m gap
      { ts: 2200, side: 'buy' as const, priceUsd: 200.0, volumeUsd: 270 },
      { ts: 2800, side: 'sell' as const, priceUsd: 200.25, volumeUsd: 250 },
      { ts: 3400, side: 'buy' as const, priceUsd: 200.01, volumeUsd: 290 },
      { ts: 4000, side: 'sell' as const, priceUsd: 200.26, volumeUsd: 260 },
      { ts: 4600, side: 'buy' as const, priceUsd: 200.02, volumeUsd: 275 },
    ];
    expect(computeEmpiricalImpactBpsPer10k(noisyRetailPrints)).toBeNull();

    // Even with >= $1,000 prints, pure random/arb mean-reversion (buys on dips, sells on spikes) returns null
    const meanRevertingArbPrints = [
      { ts: 1000, side: 'buy' as const, priceUsd: 200.0, volumeUsd: 2000 },
      { ts: 1030, side: 'buy' as const, priceUsd: 199.8, volumeUsd: 2500 },
      { ts: 1060, side: 'sell' as const, priceUsd: 200.1, volumeUsd: 2500 },
      { ts: 1090, side: 'buy' as const, priceUsd: 199.85, volumeUsd: 2000 },
      { ts: 1120, side: 'sell' as const, priceUsd: 200.15, volumeUsd: 3000 },
      { ts: 1150, side: 'buy' as const, priceUsd: 199.9, volumeUsd: 2000 },
      { ts: 1180, side: 'sell' as const, priceUsd: 200.2, volumeUsd: 2500 },
    ];
    expect(computeEmpiricalImpactBpsPer10k(meanRevertingArbPrints)).toBeNull();
  });

  it('Bug 3 regression: G1 strictly matches tracked pool address and live overlay recomputes 1% Impact Floor', () => {
    // Part A: G1 message for a different SPYx pool ($1.96M TVL) must NOT match our tracked $213K pool
    const trackedPoolAddr = 'SPY_TRACKED_213K_POOL';
    const otherTopTvlPoolAddr = 'SPY_OTHER_1960K_POOL';
    const poolsByAddr = new Map([
      [trackedPoolAddr, { pool_address: trackedPoolAddr, ticker: 'SPY' }],
    ]);

    expect(matchG1TrackedPool(poolsByAddr, otherTopTvlPoolAddr)).toBeUndefined();
    expect(matchG1TrackedPool(poolsByAddr, undefined)).toBeUndefined();
    expect(matchG1TrackedPool(poolsByAddr, trackedPoolAddr)?.pool_address).toBe(trackedPoolAddr);

    // Part B: Overlaying a live reserve update on a StripRow MUST recompute both issuer & row costToMove1PctUsd
    const baseRow: StripRow = {
      sessionId: '2026-12-02',
      ticker: 'SPY',
      name: 'SPDR S&P 500 ETF',
      exchange: 'NYSE Arca',
      category: 'ETF',
      refCloseUsd: 600,
      officialOpenUsd: null,
      officialGapBps: null,
      volatility30dAnn: 0.16,
      expectedBandBps: 75,
      issuers: [
        {
          issuer: 'xstocks',
          tokenSymbol: 'SPYx',
          poolAddress: trackedPoolAddr,
          mintAddress: 'mint-spy',
          dexId: 'raydium-clmm',
          quoteSymbol: 'USDC',
          latestPriceUsd: 600.5,
          latestDriftBps: 8.33,
          darkPeakPriceUsd: null,
          darkPeakDriftBps: null,
          preOpenPriceUsd: null,
          preOpenDriftBps: null,
          reserveUsd: 213_225,
          weekdayMedianReserveUsd: null,
          offHoursMedianReserveUsd: 213_225,
          fragilityRatio: null,
          sessionVolumeUsd: 45_000,
          tradeCount: 12,
          empiricalImpactBpsPer10k: null,
          costToMove1PctUsd: computeCostToMove1PctUsd(213_225), // 1077
          top10HolderPct: null,
          holderCount: null,
        },
      ],
      isDualIssuer: false,
      primaryDriftBps: 8.33,
      darkPeakDriftBps: null,
      liveDispersionBps: null,
      peakDispersionBps: null,
      realizedTlpBps: null,
      snapBackTotalBps: null,
      discoverySharePct: null,
      convergenceMinutes: null,
      modelBandBreachPct: 0,
      totalVolumeUsd: 45_000,
      fragilityRatio: null,
      costToMove1PctUsd: computeCostToMove1PctUsd(213_225), // 1077
      empiricalImpactBpsPer10k: null,
      verdict: 'LIVE',
    };

    // Part B: Price-only WS quote (reserveUsd: null, as G1/G2 now emit so token-wide TVL never contaminates)
    // preserves tracked single-pool reserveUsd and costToMove1PctUsd.
    const priceOnly = overlayLiveQuotesOnStripRow(baseRow, (addr) =>
      addr === trackedPoolAddr ? { priceUsd: 601.2, reserveUsd: null } : undefined
    );
    expect(priceOnly.issuers[0].reserveUsd).toBe(213_225);
    expect(priceOnly.issuers[0].costToMove1PctUsd).toBe(computeCostToMove1PctUsd(213_225)); // 1077
    expect(priceOnly.costToMove1PctUsd).toBe(computeCostToMove1PctUsd(213_225)); // 1077
    expect(priceOnly.primaryDriftBps).toBeCloseTo(20, 1);

    // Part C: Overlaying a live single-pool reserve update on a StripRow MUST recompute both issuer & row costToMove1PctUsd
    const updated = overlayLiveQuotesOnStripRow(baseRow, (addr) =>
      addr === trackedPoolAddr ? { priceUsd: 601.2, reserveUsd: 420_000 } : undefined
    );

    expect(updated.issuers[0].reserveUsd).toBe(420_000);
    expect(updated.issuers[0].costToMove1PctUsd).toBe(computeCostToMove1PctUsd(420_000)); // 2121
    expect(updated.costToMove1PctUsd).toBe(computeCostToMove1PctUsd(420_000)); // MUST match issuer reserve!
    expect(updated.primaryDriftBps).toBeCloseTo(20, 1);
  });

  it('Bug 4 regression: zero-volume ghost candles and penny dust candles are excluded from peaks and filters', () => {
    // Reproduces 2026-11-27 Backpack META dust candle: $605.18 (-378 bps) on $0.01755 volume (and vol=0 ghost)
    const darkStart = 1_795_800_000;
    const darkEnd = 1_795_900_000;
    const candles: OhlcvCandle[] = [
      {
        poolAddress: 'bp-meta',
        timeframe: '5m',
        ts: darkStart + 300,
        open: 629,
        high: 629.5,
        low: 628.8,
        close: 629.2,
        volumeUsd: 1200,
      },
      {
        poolAddress: 'bp-meta',
        timeframe: '5m',
        ts: darkStart + 600,
        open: 605.18,
        high: 605.18,
        low: 605.18,
        close: 605.18,
        volumeUsd: 0.01755,
      },
      {
        poolAddress: 'bp-meta',
        timeframe: '5m',
        ts: darkStart + 900,
        open: 601.0,
        high: 601.0,
        low: 601.0,
        close: 601.0,
        volumeUsd: 0,
      },
      {
        poolAddress: 'bp-meta',
        timeframe: '5m',
        ts: darkStart + 1200,
        open: 629.2,
        high: 630.4,
        low: 629.1,
        close: 630.2,
        volumeUsd: 850,
      },
    ];

    const filtered = filterMeaningfulCandles(candles);
    expect(filtered).toHaveLength(2);
    expect(filtered.every((c) => c.volumeUsd >= 25)).toBe(true);

    // Pure zero-volume ghost candles must return empty (never treated as traded prices)
    expect(
      filterMeaningfulCandles([
        {
          poolAddress: 'ghost',
          timeframe: '5m',
          ts: darkStart,
          open: 500,
          high: 500,
          low: 500,
          close: 500,
          volumeUsd: 0,
        },
      ])
    ).toHaveLength(0);

    const peak = computeDarkWindowPeak(candles, 628.96, darkStart, darkEnd);
    expect(peak).not.toBeNull();
    expect(peak!.priceUsd).toBe(630.2); // Real $850 trade (+19.7 bps), NOT the $0.0175 dust spike at $605.18 (-378 bps)
    expect(Math.abs(peak!.driftBps)).toBeLessThan(30);
    // Zero-width dark window (weeknight overnight when CME futures remain open) returns null
    expect(computeDarkWindowPeak(candles, 628.96, darkStart, darkStart)).toBeNull();
  });

  it('distinguishes mid-week holiday trading-day equiv and symmetric single-issuer depegs', () => {
    expect(getClosureTradingDayEquiv('overnight', 17.5)).toBeLessThan(
      getClosureTradingDayEquiv('holiday', 41.5)
    );
    expect(getClosureTradingDayEquiv('holiday', 41.5)).toBeLessThan(
      getClosureTradingDayEquiv('weekend', 65.5)
    );

    const amznDepegRow = {
      isDualIssuer: true,
      officialOpenUsd: 256.69,
      issuers: [
        { preOpenPriceUsd: 241.28 }, // xStocks AMZNx: -600 bps vs open
        { preOpenPriceUsd: 255.76 }, // Backpack AMZN: -36 bps vs open (tracks NYSE parity)
      ],
    } as unknown as StripRow;
    expect(isIssuerSpecificDepeg(amznDepegRow)).toBe(true);

    // Symmetric: secondary issuer depeg also detected
    const secondaryDepegRow = {
      isDualIssuer: true,
      officialOpenUsd: 256.69,
      issuers: [{ preOpenPriceUsd: 255.76 }, { preOpenPriceUsd: 241.28 }],
    } as unknown as StripRow;
    expect(isIssuerSpecificDepeg(secondaryDepegRow)).toBe(true);

    const broadOvershootRow = {
      isDualIssuer: true,
      officialOpenUsd: 100.0,
      issuers: [
        { preOpenPriceUsd: 103.0 }, // +300 bps
        { preOpenPriceUsd: 102.6 }, // +260 bps (both issuers overshot together)
      ],
    } as unknown as StripRow;
    expect(isIssuerSpecificDepeg(broadOvershootRow)).toBe(false);
  });
});

describe('Session peak split', () => {
  it('takes the widest ticker split and ignores single-issuer rows', () => {
    const rows = [
      { peakDispersionBps: 120 },
      { peakDispersionBps: null },
      { peakDispersionBps: 970 },
      { peakDispersionBps: 34 },
    ];
    expect(computeSessionPeakSplitBps(rows)).toBe(970);
    expect(computeSessionPeakSplitBps([{ peakDispersionBps: null }])).toBeNull();
  });

  it('makes a one-session bucket match that edition card exactly', () => {
    const weekend = [
      { peakDispersionBps: 970 },
      { peakDispersionBps: 210 },
      { peakDispersionBps: 325 },
    ];
    expect(computeMeanSessionPeakSplitBps([weekend])).toBe(970);
  });

  it('averages the headline split of each session in a bucket', () => {
    const a = [{ peakDispersionBps: 100 }, { peakDispersionBps: 40 }];
    const b = [{ peakDispersionBps: 61 }];
    const c = [{ peakDispersionBps: null }];
    expect(computeMeanSessionPeakSplitBps([a, b, c])).toBe(80.5);
    expect(computeMeanSessionPeakSplitBps([c])).toBeNull();
  });
});
