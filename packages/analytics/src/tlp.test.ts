import { describe, expect, it } from 'vitest';
import {
  computeAnnualizedVolatility,
  computeConvergenceMinutes,
  computeCostToMove1PctUsd,
  computeDispersionBps,
  computeDriftBps,
  computeEmpiricalImpactBpsPer10k,
  computeFragilityRatio,
  computeModelBandBps,
  decomposeOpeningSettlement,
  estimateConstantProductSlippageBps,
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
    const b0 = computeModelBandBps({ ts: closeTs, closeTs, openTs: wkndOpenTs, sigmaAnn: 0.5, sessionType: 'weekend' });
    const bMid = computeModelBandBps({ ts: closeTs + 32.75 * 3600, closeTs, openTs: wkndOpenTs, sigmaAnn: 0.5, sessionType: 'weekend' });
    const bEndWknd = computeModelBandBps({ ts: wkndOpenTs, closeTs, openTs: wkndOpenTs, sigmaAnn: 0.5, sessionType: 'weekend' });
    const bEndOvn = computeModelBandBps({ ts: ovnOpenTs, closeTs, openTs: ovnOpenTs, sigmaAnn: 0.5, sessionType: 'overnight' });

    expect(b0).toBe(0);
    expect(bMid).toBeGreaterThan(0);
    expect(bEndWknd).toBeGreaterThan(bMid);
    expect(bEndWknd).toBeGreaterThan(bEndOvn);
  });

  it('measures post-open convergence minutes accurately', () => {
    const openTs = 1_700_000_000;
    const candles = [
      { poolAddress: 'p', timeframe: '5m' as const, ts: openTs, open: 102, high: 102.2, low: 101.5, close: 101.6, volumeUsd: 1000 },
      { poolAddress: 'p', timeframe: '5m' as const, ts: openTs + 300, open: 101.6, high: 101.6, low: 100.8, close: 100.9, volumeUsd: 1000 },
      { poolAddress: 'p', timeframe: '5m' as const, ts: openTs + 900, open: 100.9, high: 100.9, low: 100.1, close: 100.2, volumeUsd: 1000 },
    ];
    expect(computeConvergenceMinutes({ candles, officialOpenUsd: 100, openTs, toleranceBps: 25 })).toBe(15);
  });

  it('computes reserve fragility, standardized AMM impact, and empirical swap impact', () => {
    expect(computeFragilityRatio(2_000_000, 800_000)).toBe(2.5);
    expect(computeFragilityRatio(null, 800_000)).toBeNull();
    expect(computeCostToMove1PctUsd(1_000_000)).toBe(5051);
    expect(estimateConstantProductSlippageBps(5050.5, 1_000_000, 25)).toBeCloseTo(125, 0);

    const prints = [
      { ts: 1000, priceUsd: 100.0, volumeUsd: 5000 },
      { ts: 1060, priceUsd: 100.05, volumeUsd: 5000 }, // 5 bps on $5k -> 10 bps/$10k
      { ts: 1120, priceUsd: 100.15, volumeUsd: 10000 }, // ~10 bps on $10k -> 10 bps/$10k
      { ts: 1180, priceUsd: 100.05, volumeUsd: 10000 }, // ~10 bps on $10k -> 10 bps/$10k
      { ts: 1240, priceUsd: 100.15, volumeUsd: 10000 }, // ~10 bps on $10k -> 10 bps/$10k
    ];
    const imp = computeEmpiricalImpactBpsPer10k(prints);
    expect(imp).not.toBeNull();
    expect(imp!).toBeGreaterThan(8);
    expect(imp!).toBeLessThan(12);
  });

  it('computes plausible annualized volatility from daily closes', () => {
    const closes = [100, 102, 101, 104, 103, 106, 105, 108, 107, 110, 109, 112];
    const vol = computeAnnualizedVolatility(closes);
    expect(vol).toBeGreaterThan(0.15);
    expect(vol).toBeLessThan(0.6);
  });
});
