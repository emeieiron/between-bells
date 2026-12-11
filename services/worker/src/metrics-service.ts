import {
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
  decomposeOpeningSettlement,
  filterMeaningfulCandles,
  isIssuerSpecificDepeg,
  mean,
  median,
  round,
} from '@between-bells/analytics';
import {
  type AlignedSeriesPoint,
  type BenchmarkOverlaySeries,
  type DossierResponse,
  getGlobalSessionWindows,
  getIssuerMeta,
  getMarketClockState,
  getMarketRegimeAt,
  type InstrumentCategory,
  type IntradayBasisResponse,
  type IntradayBasisRow,
  type IssuerQuoteSummary,
  type JupiterDepthQuote,
  type OhlcvCandle,
  type SessionStatus,
  type SessionSummary,
  type SessionType,
  type StripRow,
  type TermStructureBucket,
  type TickerHistoryPoint,
  type TickerHistoryResponse,
  type TickerIssuerScorecard,
  type VerdictType,
} from '@between-bells/shared';
import type { D1Store, DbSession } from './d1-store.js';

export interface LiveQuoteSnapshot {
  poolAddress: string;
  ticker: string;
  issuer: string;
  priceUsd: number;
  reserveUsd: number | null;
  ts: number;
}

export function getMacroBenchmarkForTicker(
  ticker: string,
  category: InstrumentCategory
): { symbol: string; label: string; kind: 'crypto' | 'futures' } {
  if (category === 'Crypto-Proxy') {
    return { symbol: 'BTC-USD', label: 'BTC Spot', kind: 'crypto' };
  }
  if (category === 'Commodity' || ticker === 'GLD') {
    return { symbol: 'GC=F', label: 'COMEX Gold (GC)', kind: 'futures' };
  }
  if (ticker === 'SPY') {
    return { symbol: 'ES=F', label: 'CME S&P 500 (ES)', kind: 'futures' };
  }
  return { symbol: 'NQ=F', label: 'CME Nasdaq-100 (NQ)', kind: 'futures' };
}

export class WorkerMetricsService {
  constructor(private readonly store: D1Store) {}

  public async recomputeSession(
    sessionId: string,
    liveQuotes?: Record<string, LiveQuoteSnapshot>
  ): Promise<StripRow[]> {
    const session = await this.store.getSession(sessionId);
    if (!session) return [];

    const [instruments, poolsAll, refsList, latestSnaps, baselinesMap, latestJup] =
      await Promise.all([
        this.store.getInstruments(),
        this.store.getActivePools(),
        this.store.getReferencePrices(sessionId),
        this.store.getLatestSnapshotsAllPools(),
        this.store.getLatestPoolBaselinesBefore(session.close_date),
        this.store.getLatestJupiterDepthAllPools(),
      ]);

    const refs = new Map(refsList.map((r) => [r.ticker, r]));
    const poolsByTicker = new Map<string, typeof poolsAll>();
    for (const p of poolsAll) {
      const list = poolsByTicker.get(p.ticker) ?? [];
      list.push(p);
      poolsByTicker.set(p.ticker, list);
    }

    const nowTs = Math.floor(Date.now() / 1000);
    const isSettled = session.status === 'settled' || session.status === 'settling';
    const seriesEndTs = isSettled ? session.open_ts + 4 * 3600 : Math.min(nowTs, session.open_ts);

    // Only scan raw 14-day REGULAR_HOURS snapshots if daily pool_baselines table isn't populated yet
    const needsRawBaseline = baselinesMap.size === 0;
    const [
      allCandles,
      allSessionSnaps,
      allWeekdayReserves,
      allSessionPrints,
      allPrintCounts,
      allSessionJup,
      allSpotBenchmarks,
    ] = await Promise.all([
      this.store.getAllOhlcvInRange('5m', session.close_ts - 3600, seriesEndTs),
      this.store.getAllSnapshotsInRange(session.close_ts, session.open_ts),
      needsRawBaseline
        ? this.store.getAllWeekdayBaselineReserves(session.close_ts - 14 * 86_400, session.close_ts)
        : Promise.resolve(new Map<string, number[]>()),
      this.store.getAllSwapPrintsInRange(session.close_ts, session.open_ts, 2000),
      this.store.getAllSwapPrintCountsInRange(session.close_ts, session.open_ts),
      this.store.getAllJupiterDepthInRange(session.close_ts, session.open_ts),
      isSettled
        ? this.store.getAllBenchmarkCandlesInRange(session.open_ts, session.open_ts + 4 * 3600)
        : Promise.resolve(new Map<string, Array<{ ts: number; close: number }>>()),
    ]);

    const candlesByPool = new Map<string, OhlcvCandle[]>();
    for (const c of allCandles) {
      const list = candlesByPool.get(c.poolAddress) ?? [];
      list.push(c);
      candlesByPool.set(c.poolAddress, list);
    }
    const snapsByPool = new Map<string, typeof allSessionSnaps>();
    for (const s of allSessionSnaps) {
      const list = snapsByPool.get(s.pool_address) ?? [];
      list.push(s);
      snapsByPool.set(s.pool_address, list);
    }
    const printsByPool = new Map<string, typeof allSessionPrints>();
    for (const p of allSessionPrints) {
      const list = printsByPool.get(p.poolAddress) ?? [];
      list.push(p);
      printsByPool.set(p.poolAddress, list);
    }

    const rows: StripRow[] = [];

    for (const inst of instruments) {
      const ref = refs.get(inst.ticker);
      const pools = poolsByTicker.get(inst.ticker) ?? [];
      if (!ref || pools.length === 0) continue;

      const orderedPools = [...pools].sort((a, b) => {
        if (a.issuer === 'xstocks' && b.issuer !== 'xstocks') return -1;
        if (b.issuer === 'xstocks' && a.issuer !== 'xstocks') return 1;
        return a.issuer.localeCompare(b.issuer);
      });

      const issuerSummaries: IssuerQuoteSummary[] = [];
      const candlesByIssuer = new Map<string, OhlcvCandle[]>();
      const alignedCloseByTs = new Map<number, Map<string, number>>();
      let totalVolumeUsd = 0;

      for (const pool of orderedPools) {
        const candles = candlesByPool.get(pool.pool_address) ?? [];
        const sessionSnaps = snapsByPool.get(pool.pool_address) ?? [];
        const baseline = baselinesMap.get(pool.pool_address);
        const weekdayReserves = allWeekdayReserves.get(pool.pool_address) ?? [];
        const prints = printsByPool.get(pool.pool_address) ?? [];
        const exactTradeCount = allPrintCounts.get(pool.pool_address) ?? prints.length;
        const jupRows = allSessionJup.get(pool.pool_address) ?? [];

        candlesByIssuer.set(pool.issuer, candles);

        // Strictly c.ts < session.open_ts so the 09:30-09:35 ET post-open bar never leaks into off-hours
        const offHoursCandles = candles.filter(
          (c) => c.ts >= session.close_ts && c.ts < session.open_ts
        );
        const sessionVol = offHoursCandles.reduce((acc, c) => acc + c.volumeUsd, 0);
        totalVolumeUsd += sessionVol;

        const meaningfulOffHours = filterMeaningfulCandles(offHoursCandles);
        for (const c of meaningfulOffHours) {
          let mapAtTs = alignedCloseByTs.get(c.ts);
          if (!mapAtTs) {
            mapAtTs = new Map();
            alignedCloseByTs.set(c.ts, mapAtTs);
          }
          mapAtTs.set(pool.issuer, c.close);
        }

        const darkPeak = computeDarkWindowPeak(
          meaningfulOffHours,
          ref.close_usd,
          session.dark_start_ts,
          session.dark_end_ts
        );
        const preOpenPrice = computePreOpenPrice(meaningfulOffHours, session.open_ts, 1800);

        const liveQuote = !isSettled ? liveQuotes?.[pool.pool_address] : undefined;
        const latestSnap = latestSnaps.get(pool.pool_address);
        const latestCandle = meaningfulOffHours[meaningfulOffHours.length - 1];

        const latestPriceUsd = isSettled
          ? (preOpenPrice ?? latestCandle?.close ?? null)
          : (liveQuote?.priceUsd ?? latestSnap?.price_usd ?? latestCandle?.close ?? null);

        const offHoursReserves = sessionSnaps.map((s) => s.reserve_usd).filter((r) => r > 0);
        const offHoursMedianReserveUsd =
          median(offHoursReserves) ?? liveQuote?.reserveUsd ?? latestSnap?.reserve_usd ?? null;
        const weekdayMedianReserveUsd =
          baseline?.weekday_median_reserve_usd ?? median(weekdayReserves);
        const currentReserveUsd =
          liveQuote?.reserveUsd ?? offHoursMedianReserveUsd ?? latestSnap?.reserve_usd ?? null;

        // Live / session Jupiter executable depth & CLMM fragility ratio
        let jupiterDepth: JupiterDepthQuote | null = null;
        if (jupRows.length > 0) {
          const lastJ = jupRows[jupRows.length - 1];
          const med1k = median(jupRows.map((j) => j.round_trip_1k_bps));
          const med10k = median(jupRows.map((j) => j.round_trip_10k_bps));
          const medB10 = median(
            jupRows.map((j) => j.buy_impact_10k_bps).filter((v): v is number => v !== null)
          );
          const medB25 = median(
            jupRows.map((j) => j.buy_impact_25k_bps).filter((v): v is number => v !== null)
          );
          jupiterDepth = {
            ts: lastJ.ts,
            roundTrip1kBps: round(med1k ?? lastJ.round_trip_1k_bps, 1),
            roundTrip10kBps: round(med10k ?? lastJ.round_trip_10k_bps, 1),
            buyImpact10kBps: medB10 !== null ? round(medB10, 1) : lastJ.buy_impact_10k_bps,
            buyImpact25kBps: medB25 !== null ? round(medB25, 1) : lastJ.buy_impact_25k_bps,
          };
        } else if (!isSettled) {
          jupiterDepth = latestJup.get(pool.pool_address) ?? null;
        }

        const jupiterFragilityRatio =
          jupiterDepth &&
          baseline?.weekday_median_rt10k_bps &&
          baseline.weekday_median_rt10k_bps > 0
            ? round(jupiterDepth.roundTrip10kBps / baseline.weekday_median_rt10k_bps, 2)
            : null;

        issuerSummaries.push({
          issuer: pool.issuer,
          tokenSymbol: pool.token_symbol,
          poolAddress: pool.pool_address,
          mintAddress: pool.mint_address,
          dexId: pool.dex_id,
          quoteSymbol: pool.quote_symbol,
          latestPriceUsd: latestPriceUsd !== null ? round(latestPriceUsd, 4) : null,
          latestDriftBps:
            latestPriceUsd !== null
              ? round(computeDriftBps(latestPriceUsd, ref.close_usd), 2)
              : null,
          darkPeakPriceUsd: darkPeak ? round(darkPeak.priceUsd, 4) : null,
          darkPeakDriftBps: darkPeak ? darkPeak.driftBps : null,
          preOpenPriceUsd: preOpenPrice !== null ? round(preOpenPrice, 4) : null,
          preOpenDriftBps:
            preOpenPrice !== null ? round(computeDriftBps(preOpenPrice, ref.close_usd), 2) : null,
          reserveUsd: currentReserveUsd !== null ? Math.round(currentReserveUsd) : null,
          weekdayMedianReserveUsd:
            weekdayMedianReserveUsd !== null ? Math.round(weekdayMedianReserveUsd) : null,
          offHoursMedianReserveUsd:
            offHoursMedianReserveUsd !== null ? Math.round(offHoursMedianReserveUsd) : null,
          fragilityRatio: computeFragilityRatio(weekdayMedianReserveUsd, offHoursMedianReserveUsd),
          sessionVolumeUsd: Math.round(sessionVol),
          tradeCount: exactTradeCount,
          empiricalImpactBpsPer10k: computeEmpiricalImpactBpsPer10k(prints),
          costToMove1PctUsd: computeCostToMove1PctUsd(currentReserveUsd),
          jupiterDepth,
          jupiterFragilityRatio,
          top10HolderPct: pool.top10_holder_pct,
          holderCount: pool.holder_count,
        });
      }

      const latestIssuerPrices = issuerSummaries
        .map((i) => i.latestPriceUsd)
        .filter((p): p is number => p !== null && p > 0);
      const liveDispersionBps =
        latestIssuerPrices.length >= 2
          ? round(computeDispersionBps(latestIssuerPrices, ref.close_usd) ?? 0, 2)
          : null;

      let peakDispersionBps: number | null = liveDispersionBps;
      if (issuerSummaries.length >= 2) {
        const sortedTs = [...alignedCloseByTs.keys()].sort((a, b) => a - b);
        const lastPx = new Map<string, number>();
        const lastTs = new Map<string, number>();
        for (const ts of sortedTs) {
          const mapAtTs = alignedCloseByTs.get(ts)!;
          for (const [iss, px] of mapAtTs.entries()) {
            lastPx.set(iss, px);
            lastTs.set(iss, ts);
          }
          const freshPrices: number[] = [];
          for (const [iss, px] of lastPx.entries()) {
            if (ts - (lastTs.get(iss) ?? 0) <= 1800) freshPrices.push(px);
          }
          const disp = computeDispersionBps(freshPrices, ref.close_usd);
          if (disp !== null && (peakDispersionBps === null || disp > peakDispersionBps)) {
            peakDispersionBps = round(disp, 2);
          }
        }
      }

      const primary = issuerSummaries[0];
      const primaryCandles = candlesByIssuer.get(primary.issuer) ?? [];
      const primaryOffHours = filterMeaningfulCandles(
        primaryCandles.filter((c) => c.ts >= session.close_ts && c.ts < session.open_ts)
      );

      const evalTs = isSettled ? session.open_ts : Math.min(nowTs, session.open_ts);
      const expectedBandBps = round(
        computeModelBandBps({
          ts: evalTs,
          closeTs: session.close_ts,
          openTs: session.open_ts,
          sigmaAnn: ref.volatility_30d_ann,
          sessionType: session.session_type as SessionType,
        }),
        1
      );

      let breachCount = 0;
      for (const c of primaryOffHours) {
        const bandAtC = computeModelBandBps({
          ts: c.ts,
          closeTs: session.close_ts,
          openTs: session.open_ts,
          sigmaAnn: ref.volatility_30d_ann,
          sessionType: session.session_type as SessionType,
        });
        if (bandAtC > 5 && Math.abs(computeDriftBps(c.close, ref.close_usd)) > bandAtC) {
          breachCount += 1;
        }
      }
      const modelBandBreachPct =
        primaryOffHours.length > 0 ? round((breachCount / primaryOffHours.length) * 100, 1) : null;

      let realizedTlpBps: number | null = null;
      let snapBackTotalBps: number | null = null;
      let discoverySharePct: number | null = null;
      let convergenceMinutes: number | null = null;
      let verdict: VerdictType = 'LIVE';
      const officialGapBps =
        ref.open_usd !== null ? round(computeDriftBps(ref.open_usd, ref.close_usd), 2) : null;

      if (isSettled && ref.open_usd !== null && primary.preOpenPriceUsd !== null) {
        const dec = decomposeOpeningSettlement({
          refCloseUsd: ref.close_usd,
          preOpenSolUsd: primary.preOpenPriceUsd,
          officialOpenUsd: ref.open_usd,
        });
        realizedTlpBps = dec.realizedTlpBps;
        snapBackTotalBps = dec.snapBackTotalBps;
        discoverySharePct = dec.discoverySharePct;
        verdict = dec.verdict;
        const spotCandles = allSpotBenchmarks.get(inst.ticker) ?? [];
        convergenceMinutes = computeConvergenceMinutes({
          candles: primaryCandles,
          officialOpenUsd: ref.open_usd,
          openTs: session.open_ts,
          toleranceBps: 25,
          spotCandles,
        });
      }

      const row: StripRow = {
        sessionId,
        ticker: inst.ticker,
        name: inst.name,
        exchange: inst.exchange,
        category: inst.category as InstrumentCategory,
        refCloseUsd: round(ref.close_usd, 2),
        officialOpenUsd: ref.open_usd !== null ? round(ref.open_usd, 2) : null,
        officialGapBps,
        volatility30dAnn: round(ref.volatility_30d_ann, 4),
        expectedBandBps,
        issuers: issuerSummaries,
        isDualIssuer: issuerSummaries.length >= 2,
        primaryDriftBps: primary.latestDriftBps,
        darkPeakDriftBps: primary.darkPeakDriftBps,
        liveDispersionBps,
        peakDispersionBps,
        realizedTlpBps,
        snapBackTotalBps,
        discoverySharePct,
        convergenceMinutes,
        modelBandBreachPct,
        totalVolumeUsd: Math.round(totalVolumeUsd),
        fragilityRatio: primary.jupiterFragilityRatio ?? primary.fragilityRatio,
        costToMove1PctUsd: primary.costToMove1PctUsd,
        empiricalImpactBpsPer10k: primary.empiricalImpactBpsPer10k,
        verdict,
      };
      row.isIssuerDepeg = isIssuerSpecificDepeg(row);
      rows.push(row);
    }

    try {
      await this.store.upsertSessionMetricsBatch(rows);
    } catch (err) {
      console.error(
        JSON.stringify({
          event: 'd1_metrics_write_error',
          sessionId,
          error: err instanceof Error ? err.message : String(err),
        })
      );
    }

    if (rows.length > 0 && (session.status === 'settled' || session.status === 'settling')) {
      const { headline, summary } = this.synthesizeDispatchCopy(session, rows);
      try {
        await this.store.updateSessionEditorial(sessionId, headline, summary);
      } catch (err) {
        console.error(
          JSON.stringify({
            event: 'd1_editorial_write_error',
            sessionId,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      }
      await this.store.upsertEditorialDigest({
        digest_id: `settlement-${sessionId}`,
        kind: 'opening_settlement',
        session_id: sessionId,
        title: `${session.label} — ${headline}`,
        summary,
        link_path: `/session/${encodeURIComponent(sessionId)}`,
        pub_ts: session.open_ts + 300,
      });
    }

    return rows;
  }

  public async publishSundayPreFuturesDigest(sessionId: string): Promise<void> {
    const session = await this.store.getSession(sessionId);
    if (!session || session.dark_end_ts <= session.dark_start_ts) return;
    const rows = await this.store.getSessionStripRows(sessionId);
    if (rows.length === 0) return;

    const totalVol = rows.reduce((a, r) => a + r.totalVolumeUsd, 0);
    const volStr =
      totalVol >= 1_000_000
        ? `$${(totalVol / 1_000_000).toFixed(2)}M`
        : `$${Math.round(totalVol / 1_000).toLocaleString()}K`;

    const biggestMover = [...rows]
      .filter((r) => r.primaryDriftBps !== null)
      .sort((a, b) => Math.abs(b.primaryDriftBps ?? 0) - Math.abs(a.primaryDriftBps ?? 0))[0];
    const widestSplit = [...rows]
      .filter((r) => r.peakDispersionBps !== null)
      .sort((a, b) => (b.peakDispersionBps ?? 0) - (a.peakDispersionBps ?? 0))[0];

    const title = biggestMover
      ? `Pre-Futures Brief (${session.label}): ${biggestMover.ticker} ${biggestMover.primaryDriftBps! >= 0 ? '+' : ''}${Math.round(biggestMover.primaryDriftBps!)} bps Ahead of Sunday 18:00 ET CME Open`
      : `Pre-Futures Brief (${session.label}): ${volStr} Traded Through True Dark Window`;

    const parts: string[] = [
      `Entering Sunday 18:00 ET CME equity index futures open (${session.close_date} → ${session.open_date}), ${rows.length} Solana tokenized equities traded ${volStr} in tracked USDC volume during True Dark hours.`,
    ];
    if (biggestMover && biggestMover.primaryDriftBps !== null) {
      parts.push(
        `Largest off-hours dislocation: ${biggestMover.ticker} at ${biggestMover.primaryDriftBps >= 0 ? '+' : ''}${biggestMover.primaryDriftBps.toFixed(0)} bps vs. ${session.close_date} close.`
      );
    }
    if (widestSplit && widestSplit.peakDispersionBps !== null) {
      parts.push(
        `Peak cross-issuer fragmentation: ${widestSplit.ticker} at ${widestSplit.peakDispersionBps.toFixed(0)} bps between xStocks and Backpack.`
      );
    }

    await this.store.upsertEditorialDigest({
      digest_id: `pre-futures-${sessionId}`,
      kind: 'sunday_pre_futures',
      session_id: sessionId,
      title,
      summary: parts.join(' '),
      link_path: `/session/${encodeURIComponent(sessionId)}`,
      pub_ts: session.dark_end_ts,
    });
  }

  private synthesizeDispatchCopy(
    session: DbSession,
    rows: StripRow[]
  ): { headline: string; summary: string } {
    const totalVol = rows.reduce((a, r) => a + r.totalVolumeUsd, 0);
    const depegRows = rows.filter((r) => r.isIssuerDepeg ?? isIssuerSpecificDepeg(r));
    const marketWideRows = rows.filter((r) => !(r.isIssuerDepeg ?? isIssuerSpecificDepeg(r)));
    const cleanRows = marketWideRows.length > 0 ? marketWideRows : rows;

    const tlps = cleanRows.map((r) => r.realizedTlpBps).filter((v): v is number => v !== null);
    const medianTlp = median(tlps) ?? 0;
    const meanTlp = mean(tlps) ?? 0;

    // Only call a ticker a "Snap-Back" leader when its verdict is actually PARTIAL_OVERSHOOT or MIRAGE_REVERSAL
    const biggestSnapBack = [...cleanRows]
      .filter(
        (r) =>
          r.realizedTlpBps !== null &&
          (r.verdict === 'PARTIAL_OVERSHOOT' || r.verdict === 'MIRAGE_REVERSAL')
      )
      .sort((a, b) => (b.realizedTlpBps ?? 0) - (a.realizedTlpBps ?? 0))[0];

    const widestSplit = [...rows]
      .filter((r) => r.peakDispersionBps !== null)
      .sort((a, b) => (b.peakDispersionBps ?? 0) - (a.peakDispersionBps ?? 0))[0];

    const discCount = cleanRows.filter((r) => r.verdict === 'PRICE_DISCOVERY').length;
    const mirageCount = cleanRows.filter(
      (r) => r.verdict === 'MIRAGE_REVERSAL' || r.verdict === 'PARTIAL_OVERSHOOT'
    ).length;

    const volStr =
      totalVol >= 1_000_000
        ? `$${(totalVol / 1_000_000).toFixed(2)}M`
        : `$${Math.round(totalVol / 1_000).toLocaleString()}K`;

    const headline =
      biggestSnapBack && (biggestSnapBack.realizedTlpBps ?? 0) >= 35
        ? `${biggestSnapBack.ticker} Leads ${Math.round(biggestSnapBack.realizedTlpBps!)} bps Snap-Back Across ${volStr} Off-Hours Tape`
        : discCount >= mirageCount
          ? `Solana Tape Tracks the Bell: ${discCount}/${cleanRows.length} Tickers Validate Price Discovery`
          : `${Math.round(medianTlp)} bps Median Realized TLP Paid Across ${session.duration_hours}h Closure`;

    const parts: string[] = [
      `Across ${session.duration_hours} hours of closed NYSE/Nasdaq rails (${session.close_date} → ${session.open_date}), ${rows.length} Solana tokenized equities printed ${volStr} in tracked USDC volume with a median Realized TLP of ${medianTlp.toFixed(1)} bps (mean ${meanTlp.toFixed(1)} bps ex-depegs).`,
    ];
    if (biggestSnapBack && (biggestSnapBack.realizedTlpBps ?? 0) > 0) {
      parts.push(
        `${biggestSnapBack.ticker} posted the steepest broad opening reversal at ${biggestSnapBack.realizedTlpBps!.toFixed(0)} bps (${biggestSnapBack.verdict.replace('_', ' ').toLowerCase()}).`
      );
    }
    if (depegRows.length > 0) {
      const topDepeg = [...depegRows].sort(
        (a, b) => (b.realizedTlpBps ?? 0) - (a.realizedTlpBps ?? 0)
      )[0];
      const primSym = topDepeg.issuers[0]?.tokenSymbol ?? topDepeg.ticker;
      const altLabel = getIssuerMeta(topDepeg.issuers[1]?.issuer ?? 'backpack').shortLabel;
      parts.push(
        `Separately, ${primSym} traded at a ${Math.round(topDepeg.realizedTlpBps ?? 0)} bps issuer-specific discount vs. ${altLabel} and NYSE.`
      );
    }
    if (widestSplit && (widestSplit.peakDispersionBps ?? 0) > 0) {
      parts.push(
        `Cross-issuer fragmentation peaked in ${widestSplit.ticker}, where xStocks and Backpack Securities diverged by ${widestSplit.peakDispersionBps!.toFixed(0)} bps.`
      );
    }
    return { headline, summary: parts.join(' ') };
  }

  public async getSessionSummary(sessionId: string): Promise<SessionSummary | null> {
    const s = await this.store.getSession(sessionId);
    if (!s) return null;
    let rows = await this.store.getSessionStripRows(sessionId);
    if (rows.length === 0) {
      rows = await this.recomputeSession(sessionId);
    }
    return this.buildSummaryFromRows(s, rows);
  }

  public buildSummaryFromRows(s: DbSession, rows: StripRow[]): SessionSummary {
    const aggregateVolumeUsd = rows.reduce((acc, r) => acc + r.totalVolumeUsd, 0);
    const depegTickers = rows
      .filter((r) => r.isIssuerDepeg ?? isIssuerSpecificDepeg(r))
      .map((r) => r.ticker);
    const cleanRows = rows.filter((r) => !(r.isIssuerDepeg ?? isIssuerSpecificDepeg(r)));
    const tlpSource = cleanRows.length > 0 ? cleanRows : rows;

    const tlpValues = tlpSource.map((r) => r.realizedTlpBps).filter((v): v is number => v !== null);
    const meanRealizedTlpBps = mean(tlpValues);
    const medianRealizedTlpBps = median(tlpValues);
    const disps = rows.map((r) => r.peakDispersionBps).filter((v): v is number => v !== null);
    const peakDispersionBps = disps.length > 0 ? Math.max(...disps) : null;
    const medianFragilityRatio = median(
      rows.map((r) => r.fragilityRatio).filter((v): v is number => v !== null)
    );

    const verdictBreakdown: Record<VerdictType, number> = {
      LIVE: 0,
      PRICE_DISCOVERY: 0,
      PARTIAL_OVERSHOOT: 0,
      MIRAGE_REVERSAL: 0,
      STALE_TAPE: 0,
      QUIET_TAPE: 0,
    };
    for (const r of rows) {
      verdictBreakdown[r.verdict] = (verdictBreakdown[r.verdict] ?? 0) + 1;
    }

    // Derive editorial headline/summary directly from live rows on settled/settling sessions
    // so editorial copy is never stale or out of sync with depeg-excluded metrics
    let editorialHeadline = s.editorial_headline;
    let editorialSummary = s.editorial_summary;
    if (rows.length > 0 && (s.status === 'settled' || s.status === 'settling')) {
      const synth = this.synthesizeDispatchCopy(s, rows);
      editorialHeadline = synth.headline;
      editorialSummary = synth.summary;
    }

    return {
      sessionId: s.session_id,
      sessionType: s.session_type as SessionType,
      label: s.label,
      closeDate: s.close_date,
      openDate: s.open_date,
      closeTs: s.close_ts,
      openTs: s.open_ts,
      darkStartTs: s.dark_start_ts,
      darkEndTs: s.dark_end_ts,
      durationHours: s.duration_hours,
      status: s.status as SessionStatus,
      editorialHeadline,
      editorialSummary,
      aggregateVolumeUsd: Math.round(aggregateVolumeUsd),
      meanRealizedTlpBps: meanRealizedTlpBps !== null ? round(meanRealizedTlpBps, 1) : null,
      medianRealizedTlpBps: medianRealizedTlpBps !== null ? round(medianRealizedTlpBps, 1) : null,
      peakDispersionBps: peakDispersionBps !== null ? round(peakDispersionBps, 1) : null,
      medianFragilityRatio: medianFragilityRatio !== null ? round(medianFragilityRatio, 2) : null,
      tickerCount: rows.length,
      dualIssuerCount: rows.filter((r) => r.isDualIssuer).length,
      depegTickers,
      verdictBreakdown,
    };
  }

  private async ensureAllSessionMetrics(
    sessions: DbSession[],
    grouped: Map<string, StripRow[]>
  ): Promise<Map<string, StripRow[]>> {
    const missing = sessions.filter((s) => (grouped.get(s.session_id)?.length ?? 0) === 0);
    if (missing.length === 0) return grouped;
    for (const s of missing) {
      const computed = await this.recomputeSession(s.session_id);
      if (computed.length > 0) grouped.set(s.session_id, computed);
    }
    return grouped;
  }

  /** Zero N+1: 2 total D1 queries regardless of archive depth (with in-memory fallback if uncached). */
  public async getAllSessionSummaries(): Promise<SessionSummary[]> {
    const [sessions, rawGrouped] = await Promise.all([
      this.store.getSessions(),
      this.store.getAllSessionMetricsGrouped(),
    ]);
    const grouped = await this.ensureAllSessionMetrics(sessions, rawGrouped);
    return sessions.map((s) => this.buildSummaryFromRows(s, grouped.get(s.session_id) ?? []));
  }

  public async buildDossier(
    sessionId: string,
    ticker: string,
    opts?: { issuer?: string; minUsd?: number }
  ): Promise<DossierResponse | null> {
    const upperTicker = ticker.toUpperCase();
    // Validate instrument exists BEFORE touching metrics (blocks 404 recompute DoS)
    const [sessionRow, inst] = await Promise.all([
      this.store.getSession(sessionId),
      this.store.getInstrument(upperTicker),
    ]);
    if (!sessionRow || !inst) return null;

    let allSessionRows = await this.store.getSessionStripRows(sessionId);
    if (allSessionRows.length === 0) {
      allSessionRows = await this.recomputeSession(sessionId);
    }
    const stripRow = allSessionRows.find((r) => r.ticker === upperTicker) ?? null;
    if (!stripRow) return null;
    const session = this.buildSummaryFromRows(sessionRow, allSessionRows);

    const pools = await this.store.getPoolsByTicker(stripRow.ticker);
    const startTs = session.closeTs - 3600;
    const endTs =
      session.status === 'settled' || session.status === 'settling'
        ? session.openTs + 2 * 3600
        : Math.min(Math.floor(Date.now() / 1000), session.openTs + 2 * 3600);

    const macroBench = getMacroBenchmarkForTicker(stripRow.ticker, stripRow.category);

    const [candleBatches, macroCandles, extHoursCandles] = await Promise.all([
      Promise.all(pools.map((p) => this.store.getOhlcv(p.pool_address, '5m', startTs, endTs))),
      this.store.getBenchmarkCandles(macroBench.symbol, startTs, endTs),
      this.store.getBenchmarkCandles(stripRow.ticker, startTs, endTs),
    ]);

    const tsSet = new Set<number>();
    const candlesMap = new Map<string, Map<number, { close: number; volumeUsd: number }>>();

    pools.forEach((pool, idx) => {
      const map = new Map<number, { close: number; volumeUsd: number }>();
      const meaningful = filterMeaningfulCandles(candleBatches[idx]);
      for (const c of meaningful) {
        tsSet.add(c.ts);
        map.set(c.ts, { close: c.close, volumeUsd: c.volumeUsd });
      }
      candlesMap.set(pool.issuer, map);
    });

    const sortedTs = [...tsSet].sort((a, b) => a - b);
    const lastSeenPx = new Map<string, { priceUsd: number; ts: number }>();
    const series: AlignedSeriesPoint[] = [];

    for (const ts of sortedTs) {
      const issuersAtTs: AlignedSeriesPoint['issuers'] = {};
      const activePricesForDisp: number[] = [];

      for (const pool of pools) {
        const hit = candlesMap.get(pool.issuer)?.get(ts);
        if (hit) {
          lastSeenPx.set(pool.issuer, { priceUsd: hit.close, ts });
          issuersAtTs[pool.issuer] = {
            priceUsd: round(hit.close, 4),
            driftBps: round(computeDriftBps(hit.close, stripRow.refCloseUsd), 2),
            volumeUsd: Math.round(hit.volumeUsd),
          };
          activePricesForDisp.push(hit.close);
        } else {
          const prev = lastSeenPx.get(pool.issuer);
          if (prev && ts - prev.ts <= 1800) {
            issuersAtTs[pool.issuer] = {
              priceUsd: round(prev.priceUsd, 4),
              driftBps: round(computeDriftBps(prev.priceUsd, stripRow.refCloseUsd), 2),
              volumeUsd: 0,
              isForwardFilled: true,
            };
            activePricesForDisp.push(prev.priceUsd);
          }
        }
      }

      const globalWin = getGlobalSessionWindows(ts);
      const bandBps = round(
        computeModelBandBps({
          ts,
          closeTs: session.closeTs,
          openTs: session.openTs,
          sigmaAnn: stripRow.volatility30dAnn,
          sessionType: session.sessionType,
        }),
        1
      );
      const disp = computeDispersionBps(activePricesForDisp, stripRow.refCloseUsd);

      series.push({
        ts,
        bandBps,
        asiaOpen: globalWin.asiaOpen,
        europeOpen: globalWin.europeOpen,
        usOpen: globalWin.usOpen,
        phase: getMarketRegimeAt(ts),
        issuers: issuersAtTs,
        dispersionBps: disp !== null ? round(disp, 2) : null,
      });
    }

    // Build benchmark overlay curves anchored to their bar nearest session.closeTs
    const benchmarks: BenchmarkOverlaySeries[] = [];
    if (macroCandles.length >= 2) {
      const anchorBar =
        [...macroCandles].reverse().find((c) => c.ts <= session.closeTs) ?? macroCandles[0];
      if (anchorBar && anchorBar.close > 0) {
        benchmarks.push({
          symbol: macroBench.symbol,
          label: macroBench.label,
          kind: macroBench.kind,
          points: macroCandles.map((c) => ({
            ts: c.ts,
            priceUsd: round(c.close, 2),
            driftBps: round(computeDriftBps(c.close, anchorBar.close), 2),
          })),
        });
      }
    }
    if (extHoursCandles.length >= 2) {
      benchmarks.push({
        symbol: stripRow.ticker,
        label: `Wall St Ext-Hours (${stripRow.ticker})`,
        kind: 'extended_hours',
        points: extHoursCandles.map((c) => ({
          ts: c.ts,
          priceUsd: round(c.close, 2),
          driftBps: round(computeDriftBps(c.close, stripRow.refCloseUsd), 2),
        })),
      });
    }

    const primaryJup = stripRow.issuers[0]?.jupiterDepth;
    const noArbFrictionBps = primaryJup ? round(primaryJup.roundTrip10kBps, 1) : 50; // conservative 2 × 25 bps pool fee baseline when Jupiter quote absent

    const filteredPools = opts?.issuer ? pools.filter((p) => p.issuer === opts.issuer) : pools;
    const recentPrints = await this.store.getSwapPrints({
      poolAddresses: filteredPools.map((p) => p.pool_address),
      startTs: session.status === 'settled' ? session.closeTs : undefined,
      endTs: session.status === 'settled' ? session.openTs + 7200 : undefined,
      minUsd: opts?.minUsd,
      limit: 120,
    });

    const issuerNames = stripRow.issuers.map((i) => getIssuerMeta(i.issuer).label).join(' vs. ');
    const methodologyNote = `Tracking ${stripRow.ticker} across ${issuerNames} on Solana DEXs against official ${stripRow.exchange} close ($${stripRow.refCloseUsd.toFixed(2)}). Expanding ±1σ diffusion corridor calibrated to 30d annualized equity volatility (${(stripRow.volatility30dAnn * 100).toFixed(1)}%). Measures off-hours temporary price pressure and opening reversal (Borjigin & He, 2025 §5.4) adapted for two-sided spot tokenized equities.`;

    return {
      session,
      stripRow,
      series,
      recentPrints,
      benchmarks,
      noArbFrictionBps,
      methodologyNote,
    };
  }

  /** Zero N+1: 2 total D1 queries regardless of archive depth. Excludes single-issuer depegs from TLP stats. */
  public async buildTermStructure(): Promise<TermStructureBucket[]> {
    const [sessionsAll, rawGrouped] = await Promise.all([
      this.store.getSessions(),
      this.store.getAllSessionMetricsGrouped(),
    ]);
    const settled = sessionsAll.filter((s) => s.status === 'settled');
    const grouped = await this.ensureAllSessionMetrics(settled, rawGrouped);
    const groupedSessions = new Map<SessionType, DbSession[]>();
    for (const s of settled) {
      const st = s.session_type as SessionType;
      const arr = groupedSessions.get(st) ?? [];
      arr.push(s);
      groupedSessions.set(st, arr);
    }

    const order: Array<{ type: SessionType; label: string }> = [
      { type: 'overnight', label: 'Weeknight Overnight (~17.5h)' },
      { type: 'holiday', label: 'Mid-Week Holiday (~41.5h)' },
      { type: 'weekend', label: 'Standard Weekend (~65.5h)' },
      { type: 'holiday_weekend', label: 'Holiday Weekend (68h+)' },
    ];

    const buckets: TermStructureBucket[] = [];
    for (const { type, label } of order) {
      const sessions = groupedSessions.get(type) ?? [];
      if (sessions.length === 0) continue;

      const allRows: StripRow[] = [];
      const rowsBySession: StripRow[][] = [];
      for (const s of sessions) {
        const sessionRows = grouped.get(s.session_id) ?? [];
        rowsBySession.push(sessionRows);
        allRows.push(...sessionRows);
      }
      const cleanRows = allRows.filter((r) => !(r.isIssuerDepeg ?? isIssuerSpecificDepeg(r)));
      const tlpSource = cleanRows.length > 0 ? cleanRows : allRows;

      const avgDur = mean(sessions.map((s) => s.duration_hours)) ?? 0;
      const absDrifts = tlpSource
        .map((r) => (r.primaryDriftBps !== null ? Math.abs(r.primaryDriftBps) : null))
        .filter((v): v is number => v !== null);
      const tlps = tlpSource.map((r) => r.realizedTlpBps).filter((v): v is number => v !== null);
      const frags = allRows.map((r) => r.fragilityRatio).filter((v): v is number => v !== null);

      buckets.push({
        sessionType: type,
        label,
        sessionCount: sessions.length,
        avgDurationHours: round(avgDur, 1),
        meanAbsDriftBps: absDrifts.length ? round(mean(absDrifts)!, 1) : null,
        meanRealizedTlpBps: tlps.length ? round(mean(tlps)!, 1) : null,
        medianRealizedTlpBps: tlps.length ? round(median(tlps)!, 1) : null,
        meanPeakDispersionBps: computeMeanSessionPeakSplitBps(rowsBySession),
        medianFragilityRatio: frags.length ? round(median(frags)!, 2) : null,
        totalVolumeUsd: Math.round(allRows.reduce((a, r) => a + r.totalVolumeUsd, 0)),
      });
    }

    return buckets;
  }

  /** Cross-Session Ticker Profile & xStocks vs. Backpack Head-to-Head Accuracy Scorecard. */
  public async buildTickerHistory(ticker: string): Promise<TickerHistoryResponse | null> {
    const upper = ticker.toUpperCase();
    const [inst, sessionsAll, rawHistoryRows] = await Promise.all([
      this.store.getInstrument(upper),
      this.store.getSessions(),
      this.store.getTickerMetricsHistory(upper),
    ]);
    if (!inst) return null;

    const historyBySession = new Map(rawHistoryRows.map((h) => [h.sessionId, h.row]));
    for (const s of sessionsAll) {
      if (!historyBySession.has(s.session_id)) {
        const computed = await this.recomputeSession(s.session_id);
        const hit = computed.find((r) => r.ticker === upper);
        if (hit) historyBySession.set(s.session_id, hit);
      }
    }
    const historyRows = sessionsAll
      .map((s) => {
        const row = historyBySession.get(s.session_id);
        return row ? { sessionId: s.session_id, row } : null;
      })
      .filter((x): x is { sessionId: string; row: StripRow } => x !== null);

    const sessionById = new Map(sessionsAll.map((s) => [s.session_id, s]));
    const points: TickerHistoryPoint[] = [];
    const issuerAcc = new Map<
      string,
      {
        tokenSymbol: string;
        errors: number[];
        depegs: number;
        reserves: number[];
        rt10ks: number[];
      }
    >();

    for (const { sessionId, row } of historyRows) {
      const s = sessionById.get(sessionId);
      if (!s) continue;
      const isDepeg = row.isIssuerDepeg ?? isIssuerSpecificDepeg(row);

      points.push({
        sessionId,
        sessionType: s.session_type as SessionType,
        label: s.label,
        closeDate: s.close_date,
        openDate: s.open_date,
        durationHours: s.duration_hours,
        refCloseUsd: row.refCloseUsd,
        officialOpenUsd: row.officialOpenUsd,
        officialGapBps: row.officialGapBps,
        primaryDriftBps: row.primaryDriftBps,
        realizedTlpBps: row.realizedTlpBps,
        discoverySharePct: row.discoverySharePct,
        peakDispersionBps: row.peakDispersionBps,
        convergenceMinutes: row.convergenceMinutes,
        totalVolumeUsd: row.totalVolumeUsd,
        verdict: row.verdict,
        isIssuerDepeg: isDepeg,
      });

      if (s.status === 'settled' && row.officialOpenUsd && row.officialOpenUsd > 0) {
        const issuerGaps = row.issuers.map((iss) => ({
          iss,
          gap:
            iss.preOpenPriceUsd && iss.preOpenPriceUsd > 0
              ? Math.abs(
                  ((iss.preOpenPriceUsd - row.officialOpenUsd!) / row.officialOpenUsd!) * 10_000
                )
              : null,
        }));
        const validGaps = issuerGaps.filter((x) => x.gap !== null).map((x) => x.gap!);
        const minGap = validGaps.length >= 2 ? Math.min(...validGaps) : null;

        for (const { iss, gap } of issuerGaps) {
          let acc = issuerAcc.get(iss.issuer);
          if (!acc) {
            acc = { tokenSymbol: iss.tokenSymbol, errors: [], depegs: 0, reserves: [], rt10ks: [] };
            issuerAcc.set(iss.issuer, acc);
          }
          if (gap !== null) {
            acc.errors.push(gap);
            if (minGap !== null && gap >= 200 && minGap <= 100 && gap - minGap >= 200) {
              acc.depegs += 1;
            }
          }
          if (iss.reserveUsd && iss.reserveUsd > 0) acc.reserves.push(iss.reserveUsd);
          if (iss.jupiterDepth?.roundTrip10kBps) acc.rt10ks.push(iss.jupiterDepth.roundTrip10kBps);
        }
      }
    }

    const settledPts = points.filter((p) => p.verdict !== 'LIVE');
    const settledCount = settledPts.length;
    const discCount = settledPts.filter((p) => p.verdict === 'PRICE_DISCOVERY').length;
    const mirageCount = settledPts.filter(
      (p) => p.verdict === 'MIRAGE_REVERSAL' || p.verdict === 'PARTIAL_OVERSHOOT'
    ).length;

    const cleanSettled = settledPts.filter((p) => !p.isIssuerDepeg);
    const tlpVals = (cleanSettled.length > 0 ? cleanSettled : settledPts)
      .map((p) => p.realizedTlpBps)
      .filter((v): v is number => v !== null);
    const dispVals = settledPts
      .map((p) => p.peakDispersionBps)
      .filter((v): v is number => v !== null);
    const convVals = settledPts
      .map((p) => p.convergenceMinutes)
      .filter((v): v is number => v !== null);

    const issuerScorecard: TickerIssuerScorecard[] = [...issuerAcc.entries()].map(
      ([issuer, acc]) => ({
        issuer,
        tokenSymbol: acc.tokenSymbol,
        sessionsCount: acc.errors.length,
        medianAbsOpenErrorBps: acc.errors.length ? round(median(acc.errors)!, 1) : null,
        meanAbsOpenErrorBps: acc.errors.length ? round(mean(acc.errors)!, 1) : null,
        depegCount: acc.depegs,
        medianReserveUsd: acc.reserves.length ? Math.round(median(acc.reserves)!) : null,
        medianRoundTrip10kBps: acc.rt10ks.length ? round(median(acc.rt10ks)!, 1) : null,
      })
    );

    return {
      ticker: inst.ticker,
      name: inst.name,
      exchange: inst.exchange,
      category: inst.category as InstrumentCategory,
      settledSessions: settledCount,
      priceDiscoveryRatePct: settledCount > 0 ? round((discCount / settledCount) * 100, 1) : null,
      mirageRatePct: settledCount > 0 ? round((mirageCount / settledCount) * 100, 1) : null,
      medianRealizedTlpBps: tlpVals.length ? round(median(tlpVals)!, 1) : null,
      medianPeakDispersionBps: dispVals.length ? round(median(dispVals)!, 1) : null,
      medianConvergenceMinutes: convVals.length ? Math.round(median(convVals)!) : null,
      issuerScorecard,
      sessions: points,
    };
  }

  /** Live REGULAR_HOURS Intraday RWA Basis Strip: Solana DEX marks vs. live Wall Street spot. */
  public async buildIntradayBasis(
    liveQuotes?: Record<string, LiveQuoteSnapshot>
  ): Promise<IntradayBasisResponse> {
    const nowTs = Math.floor(Date.now() / 1000);
    const clock = getMarketClockState(nowTs);
    const [instruments, poolsAll, latestSnaps, latestBench, latestJup] = await Promise.all([
      this.store.getInstruments(),
      this.store.getActivePools(),
      this.store.getLatestSnapshotsAllPools(),
      this.store.getLatestBenchmarkAllSymbols(),
      this.store.getLatestJupiterDepthAllPools(),
    ]);

    const poolsByTicker = new Map<string, typeof poolsAll>();
    for (const p of poolsAll) {
      const list = poolsByTicker.get(p.ticker) ?? [];
      list.push(p);
      poolsByTicker.set(p.ticker, list);
    }

    const rows: IntradayBasisRow[] = [];
    for (const inst of instruments) {
      const pools = poolsByTicker.get(inst.ticker) ?? [];
      if (pools.length === 0) continue;
      const ordered = [...pools].sort((a, b) => {
        if (a.issuer === 'xstocks' && b.issuer !== 'xstocks') return -1;
        if (b.issuer === 'xstocks' && a.issuer !== 'xstocks') return 1;
        return a.issuer.localeCompare(b.issuer);
      });

      const spot = latestBench.get(inst.ticker) ?? null;
      const wallStPriceUsd = spot ? round(spot.close, 2) : null;
      const wallStTs = spot?.ts ?? null;

      const issuers = ordered.map((p) => {
        const live = liveQuotes?.[p.pool_address];
        const snap = latestSnaps.get(p.pool_address);
        const jup = latestJup.get(p.pool_address);
        const px = live?.priceUsd ?? snap?.price_usd ?? null;
        const basisBps =
          px !== null && wallStPriceUsd && wallStPriceUsd > 0
            ? round(computeDriftBps(px, wallStPriceUsd), 2)
            : null;
        return {
          issuer: p.issuer,
          tokenSymbol: p.token_symbol,
          poolAddress: p.pool_address,
          dexId: p.dex_id,
          priceUsd: px !== null ? round(px, 4) : null,
          basisBps,
          reserveUsd: snap?.reserve_usd ? Math.round(snap.reserve_usd) : null,
          roundTrip10kBps: jup ? round(jup.roundTrip10kBps, 1) : null,
        };
      });

      const pxVals = issuers.map((i) => i.priceUsd).filter((p): p is number => p !== null && p > 0);
      const refForDisp = wallStPriceUsd ?? pxVals[0] ?? 0;
      const liveDispersionBps =
        pxVals.length >= 2 && refForDisp > 0
          ? round(computeDispersionBps(pxVals, refForDisp) ?? 0, 2)
          : null;

      rows.push({
        ticker: inst.ticker,
        name: inst.name,
        exchange: inst.exchange,
        category: inst.category as InstrumentCategory,
        wallStPriceUsd,
        wallStTs,
        issuers,
        primaryBasisBps: issuers[0]?.basisBps ?? null,
        liveDispersionBps,
        isDualIssuer: issuers.length >= 2,
      });
    }

    return {
      asOfTs: nowTs,
      regime: clock.regime,
      isRegularHours: clock.regime === 'REGULAR_HOURS',
      rows,
    };
  }
}
