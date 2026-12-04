import { describe, expect, it } from 'vitest';
import type { DossierResponse, SessionSummary, StripRow } from '@between-bells/shared';
import { renderDossierOgPng, renderSessionOgPng } from '../src/og-card.js';

const sampleSession: SessionSummary = {
  sessionId: '2026-11-27',
  sessionType: 'holiday_weekend',
  label: 'Thanksgiving 3.5d',
  status: 'settled',
  closeDate: '2026-11-26',
  openDate: '2026-12-01',
  closeTs: 1795726800,
  openTs: 1796135400,
  darkStartTs: 1795741200,
  darkEndTs: 1796079600,
  durationHours: 88.5,
  tickerCount: 14,
  aggregateVolumeUsd: 4_820_000,
  medianRealizedTlpBps: 18.4,
  meanRealizedTlpBps: 24.1,
  peakDispersionBps: 301,
  editorialHeadline: 'OFF-HOURS PRICE DISCOVERY HELD INTO THE TUESDAY OPEN',
  editorialSummary: 'Broad price discovery held across 14 tokenized U.S. equities.',
  verdictBreakdown: {
    LIVE: 0,
    PRICE_DISCOVERY: 9,
    PARTIAL_OVERSHOOT: 2,
    MIRAGE_REVERSAL: 1,
    STALE_TAPE: 0,
    QUIET_TAPE: 2,
  },
};

const sampleRow: StripRow = {
  sessionId: '2026-11-27',
  ticker: 'NVDA',
  name: 'NVIDIA Corporation',
  exchange: 'NASDAQ',
  category: 'Tech',
  refCloseUsd: 183.44,
  officialOpenUsd: 184.22,
  officialGapBps: 42.5,
  volatility30dAnn: 0.48,
  expectedBandBps: 115,
  isDualIssuer: true,
  primaryDriftBps: 54.2,
  darkPeakDriftBps: 68.0,
  liveDispersionBps: 14.0,
  peakDispersionBps: 42.0,
  realizedTlpBps: 11.7,
  snapBackTotalBps: 11.7,
  discoverySharePct: 78,
  convergenceMinutes: 15,
  modelBandBreachPct: 0,
  totalVolumeUsd: 1_420_000,
  fragilityRatio: 0.88,
  costToMove1PctUsd: 312_000,
  empiricalImpactBpsPer10k: 12.4,
  verdict: 'PRICE_DISCOVERY',
  issuers: [
    {
      issuer: 'xstocks',
      tokenSymbol: 'NVDAx',
      poolAddress: 'pool1',
      dexId: 'raydium_clmm',
      latestPriceUsd: 184.43,
      latestDriftBps: 54.2,
      preOpenPriceUsd: 184.43,
      preOpenDriftBps: 54.2,
      sessionVolumeUsd: 980_000,
      reserveUsd: 4_200_000,
      txCount: 410,
      jupiterDepth: {
        poolAddress: 'pool1',
        ts: 1796135000,
        roundTrip1kBps: 6,
        roundTrip10kBps: 14,
        roundTrip25kBps: 29,
      },
    },
    {
      issuer: 'backpack',
      tokenSymbol: 'NVDA',
      poolAddress: 'pool2',
      dexId: 'orca',
      latestPriceUsd: 184.18,
      latestDriftBps: 40.3,
      preOpenPriceUsd: 184.18,
      preOpenDriftBps: 40.3,
      sessionVolumeUsd: 440_000,
      reserveUsd: 1_900_000,
      txCount: 195,
      jupiterDepth: null,
    },
  ],
};

describe('Edge OG PNG cards with Option A brand mark', () => {
  it('renders valid 1200x630 PNGs for both session and dossier OG endpoints', async () => {
    const sessionPng = await renderSessionOgPng(sampleSession, [sampleRow]);
    const dossier: DossierResponse = {
      session: sampleSession,
      stripRow: sampleRow,
      series: [
        {
          ts: sampleSession.closeTs,
          bandBps: 10,
          asiaOpen: false,
          europeOpen: false,
          usOpen: false,
          phase: 'AFTER_HOURS',
          issuers: {
            xstocks: { priceUsd: 183.44, driftBps: 0, volumeUsd: 10_000 },
            backpack: { priceUsd: 183.44, driftBps: 0, volumeUsd: 8_000 },
          },
          dispersionBps: 0,
        },
        {
          ts: Math.round((sampleSession.closeTs + sampleSession.openTs) / 2),
          bandBps: 85,
          asiaOpen: true,
          europeOpen: false,
          usOpen: false,
          phase: 'TRUE_DARK',
          issuers: {
            xstocks: { priceUsd: 184.68, driftBps: 67.6, volumeUsd: 50_000 },
            backpack: { priceUsd: 184.15, driftBps: 38.7, volumeUsd: 22_000 },
          },
          dispersionBps: 28.9,
        },
        {
          ts: sampleSession.openTs,
          bandBps: 115,
          asiaOpen: false,
          europeOpen: true,
          usOpen: true,
          phase: 'REGULAR_HOURS',
          issuers: {
            xstocks: { priceUsd: 184.43, driftBps: 54.2, volumeUsd: 90_000 },
            backpack: { priceUsd: 184.18, driftBps: 40.3, volumeUsd: 40_000 },
          },
          dispersionBps: 13.9,
        },
      ],
      recentPrints: [],
      methodologyNote: '',
    };
    const dossierPng = await renderDossierOgPng(dossier);

    // Valid PNG magic header & non-trivial compressed payload
    const pngSig = [137, 80, 78, 71, 13, 10, 26, 10];
    expect(Array.from(sessionPng.subarray(0, 8))).toEqual(pngSig);
    expect(Array.from(dossierPng.subarray(0, 8))).toEqual(pngSig);
    expect(sessionPng.length).toBeGreaterThan(4_000);
    expect(dossierPng.length).toBeGreaterThan(4_000);
  });
});
