import {
  getGlobalSessionWindows,
  getIssuerMeta,
  getMarketRegimeAt,
  type AlignedSeriesPoint,
  type DossierResponse,
  type InstrumentCategory,
  type IssuerQuoteSummary,
  type OhlcvCandle,
  type SessionStatus,
  type SessionSummary,
  type SessionType,
  type StripRow,
  type TermStructureBucket,
  type VerdictType,
} from '@between-bells/shared';
import {
  computeConvergenceMinutes,
  computeCostToMove1PctUsd,
  computeDarkWindowPeak,
  computeDispersionBps,
  computeDriftBps,
  computeEmpiricalImpactBpsPer10k,
  computeFragilityRatio,
  computeModelBandBps,
  computePreOpenPrice,
  decomposeOpeningSettlement,
  filterMeaningfulCandles,
  isIssuerSpecificDepeg,
  mean,
  median,
  round,
} from '@between-bells/analytics';
import type { D1Store, DbSession } from './d1-store.js';

export interface LiveQuoteSnapshot {
  poolAddress: string;
  ticker: string;
  issuer: string;
  priceUsd: number;
  reserveUsd: number | null;
  ts: number;
}

export class WorkerMetricsService {
  constructor(private readonly store: D1Store) {}

  public async recomputeSession(
    sessionId: string,
    liveQuotes?: Record<string, LiveQuoteSnapshot>
  ): Promise<StripRow[]> {
    const session = await this.store.getSession(sessionId);
    if (!session) return [];

    const [instruments, poolsAll, refsList, latestSnaps] = await Promise.all([
      this.store.getInstruments(),
      this.store.getActivePools(),
      this.store.getReferencePrices(sessionId),
      this.store.getLatestSnapshotsAllPools(),
    ]);

    const refs = new Map(refsList.map((r) => [r.ticker, r]));
    const poolsByTicker = new Map<string, typeof poolsAll>();
    for (const p of poolsAll) {
      const list = poolsByTicker.get(p.ticker) ?? [];
      list.push(p);
      poolsByTicker.set(p.ticker, list);
    }

    const nowTs = Math.floor(Date.now() / 1000);
    const isSettled = session.status === 'settled';
    const seriesEndTs = isSettled ? session.open_ts + 4 * 3600 : Math.min(nowTs, session.open_ts);

    // Bulk-load session data across all pools in 4 total D1 queries (instead of 92 per-pool queries!)
    const [allCandles, allSessionSnaps, allWeekdayReserves, allSessionPrints] = await Promise.all([
      this.store.getAllOhlcvInRange('5m', session.close_ts - 3600, seriesEndTs),
      this.store.getAllSnapshotsInRange(session.close_ts, session.open_ts),
      this.store.getAllWeekdayBaselineReserves(session.close_ts - 14 * 86_400),
      this.store.getAllSwapPrintsInRange(session.close_ts, session.open_ts, 400),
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
        const weekdayReserves = allWeekdayReserves.get(pool.pool_address) ?? [];
        const prints = printsByPool.get(pool.pool_address) ?? [];

        candlesByIssuer.set(pool.issuer, candles);

        // Strictly c.ts < session.open_ts so the 09:30-09:35 ET post-open bar never leaks into off-hours
        const offHoursCandles = candles.filter(
          (c) => c.ts >= session.close_ts && c.ts < session.open_ts
        );
        const sessionVol = offHoursCandles.reduce((acc, c) => acc + c.volumeUsd, 0);
        totalVolumeUsd += sessionVol;

        // Exclude zero-volume ghost candles and sub-$25 dust candles from price/dispersion/peak metrics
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
        const weekdayMedianReserveUsd = median(weekdayReserves);
        const currentReserveUsd =
          liveQuote?.reserveUsd ?? offHoursMedianReserveUsd ?? latestSnap?.reserve_usd ?? null;

        issuerSummaries.push({
          issuer: pool.issuer,
          tokenSymbol: pool.token_symbol,
          poolAddress: pool.pool_address,
          mintAddress: pool.mint_address,
          dexId: pool.dex_id,
          quoteSymbol: pool.quote_symbol,
          latestPriceUsd: latestPriceUsd !== null ? round(latestPriceUsd, 4) : null,
          latestDriftBps:
            latestPriceUsd !== null ? round(computeDriftBps(latestPriceUsd, ref.close_usd), 2) : null,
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
          tradeCount: prints.length,
          empiricalImpactBpsPer10k: computeEmpiricalImpactBpsPer10k(prints),
          costToMove1PctUsd: computeCostToMove1PctUsd(currentReserveUsd),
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
        convergenceMinutes = computeConvergenceMinutes({
          candles: primaryCandles,
          officialOpenUsd: ref.open_usd,
          openTs: session.open_ts,
          toleranceBps: 25,
        });
      }

      rows.push({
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
        fragilityRatio: primary.fragilityRatio,
        costToMove1PctUsd: primary.costToMove1PctUsd,
        empiricalImpactBpsPer10k: primary.empiricalImpactBpsPer10k,
        verdict,
      });
    }

    await this.store.upsertSessionMetricsBatch(rows);

    if (rows.length > 0 && session.status === 'settled') {
      const { headline, summary } = this.synthesizeDispatchCopy(session, rows);
      await this.store.updateSessionEditorial(sessionId, headline, summary);
    }

    return rows;
  }

  private synthesizeDispatchCopy(
    session: DbSession,
    rows: StripRow[]
  ): { headline: string; summary: string } {
    const totalVol = rows.reduce((a, r) => a + r.totalVolumeUsd, 0);
    const tlps = rows.map((r) => r.realizedTlpBps).filter((v): v is number => v !== null);
    const medianTlp = median(tlps) ?? 0;
    const meanTlp = mean(tlps) ?? 0;

    const depegRows = rows.filter((r) => isIssuerSpecificDepeg(r));
    const marketWideRows = rows.filter((r) => !isIssuerSpecificDepeg(r));

    const biggestOvershoot = [...marketWideRows]
      .filter((r) => r.realizedTlpBps !== null)
      .sort((a, b) => (b.realizedTlpBps ?? 0) - (a.realizedTlpBps ?? 0))[0];
    const widestSplit = [...rows]
      .filter((r) => r.peakDispersionBps !== null)
      .sort((a, b) => (b.peakDispersionBps ?? 0) - (a.peakDispersionBps ?? 0))[0];

    const discCount = rows.filter((r) => r.verdict === 'PRICE_DISCOVERY').length;
    const mirageCount = rows.filter(
      (r) => r.verdict === 'MIRAGE_REVERSAL' || r.verdict === 'PARTIAL_OVERSHOOT'
    ).length;

    const volStr =
      totalVol >= 1_000_000
        ? `$${(totalVol / 1_000_000).toFixed(2)}M`
        : `$${Math.round(totalVol / 1_000).toLocaleString()}K`;

    const headline =
      biggestOvershoot && (biggestOvershoot.realizedTlpBps ?? 0) >= 35
        ? `${biggestOvershoot.ticker} Leads ${Math.round(biggestOvershoot.realizedTlpBps!)} bps Snap-Back Across ${volStr} Off-Hours Tape`
        : discCount >= mirageCount
          ? `Solana Tape Tracks the Bell: ${discCount}/${rows.length} Tickers Validate Price Discovery`
          : `${Math.round(medianTlp)} bps Median Realized TLP Paid Across ${session.duration_hours}h Closure`;

    const parts: string[] = [
      `Across ${session.duration_hours} hours of closed NYSE/Nasdaq rails (${session.close_date} → ${session.open_date}), ${rows.length} Solana tokenized equities printed ${volStr} in tracked USDC volume with a median Realized TLP of ${medianTlp.toFixed(1)} bps (mean ${meanTlp.toFixed(1)} bps).`,
    ];
    if (biggestOvershoot && (biggestOvershoot.realizedTlpBps ?? 0) > 0) {
      parts.push(
        `${biggestOvershoot.ticker} posted the steepest broad opening reversal at ${biggestOvershoot.realizedTlpBps!.toFixed(0)} bps (${biggestOvershoot.verdict.replace('_', ' ').toLowerCase()}).`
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
    const rows = await this.store.getSessionStripRows(sessionId);
    return this.buildSummaryFromRows(s, rows);
  }

  private buildSummaryFromRows(s: DbSession, rows: StripRow[]): SessionSummary {
    const aggregateVolumeUsd = rows.reduce((acc, r) => acc + r.totalVolumeUsd, 0);
    const tlpValues = rows
      .map((r) => r.realizedTlpBps)
      .filter((v): v is number => v !== null);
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
      editorialHeadline: s.editorial_headline,
      editorialSummary: s.editorial_summary,
      aggregateVolumeUsd: Math.round(aggregateVolumeUsd),
      meanRealizedTlpBps: meanRealizedTlpBps !== null ? round(meanRealizedTlpBps, 1) : null,
      medianRealizedTlpBps: medianRealizedTlpBps !== null ? round(medianRealizedTlpBps, 1) : null,
      peakDispersionBps: peakDispersionBps !== null ? round(peakDispersionBps, 1) : null,
      medianFragilityRatio: medianFragilityRatio !== null ? round(medianFragilityRatio, 2) : null,
      tickerCount: rows.length,
      dualIssuerCount: rows.filter((r) => r.isDualIssuer).length,
      verdictBreakdown,
    };
  }

  public async getAllSessionSummaries(): Promise<SessionSummary[]> {
    const sessions = await this.store.getSessions();
    const out: SessionSummary[] = [];
    for (const s of sessions) {
      const rows = await this.store.getSessionStripRows(s.session_id);
      out.push(this.buildSummaryFromRows(s, rows));
    }
    return out;
  }

  public async buildDossier(
    sessionId: string,
    ticker: string,
    opts?: { issuer?: string; minUsd?: number }
  ): Promise<DossierResponse | null> {
    const session = await this.getSessionSummary(sessionId);
    if (!session) return null;

    let stripRow = await this.store.getSessionStripRow(sessionId, ticker.toUpperCase());
    if (!stripRow) {
      await this.recomputeSession(sessionId);
      stripRow = await this.store.getSessionStripRow(sessionId, ticker.toUpperCase());
    }
    if (!stripRow) return null;

    const pools = await this.store.getPoolsByTicker(stripRow.ticker);
    const startTs = session.closeTs - 3600;
    const endTs =
      session.status === 'settled'
        ? session.openTs + 2 * 3600
        : Math.min(Math.floor(Date.now() / 1000), session.openTs + 2 * 3600);

    const tsSet = new Set<number>();
    const candlesMap = new Map<string, Map<number, { close: number; volumeUsd: number }>>();

    const candleBatches = await Promise.all(
      pools.map((p) => this.store.getOhlcv(p.pool_address, '5m', startTs, endTs))
    );

    pools.forEach((pool, idx) => {
      const map = new Map<number, { close: number; volumeUsd: number }>();
      // Exclude zero-volume ghost candles and penny dust prints from chart series & dispersion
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

    const filteredPools = opts?.issuer ? pools.filter((p) => p.issuer === opts.issuer) : pools;
    const recentPrints = await this.store.getSwapPrints({
      poolAddresses: filteredPools.map((p) => p.pool_address),
      startTs: session.status === 'settled' ? session.closeTs : undefined,
      endTs: session.status === 'settled' ? session.openTs + 7200 : undefined,
      minUsd: opts?.minUsd,
      limit: 120,
    });

    const issuerNames = stripRow.issuers.map((i) => getIssuerMeta(i.issuer).label).join(' vs. ');
    const methodologyNote = `Tracking ${stripRow.ticker} across ${issuerNames} on Solana DEXs against official ${stripRow.exchange} close ($${stripRow.refCloseUsd.toFixed(2)}). Expanding ±1σ corridor calibrated to 30d annualized equity volatility (${(stripRow.volatility30dAnn * 100).toFixed(1)}%). Operationalizes the Liquidity-of-Time Premium (TLP; Borjigin & He, 2025) adapted for two-sided spot tokenized equities.`;

    return {
      session,
      stripRow,
      series,
      recentPrints,
      methodologyNote,
    };
  }

  public async buildTermStructure(): Promise<TermStructureBucket[]> {
    const settled = (await this.store.getSessions()).filter((s) => s.status === 'settled');
    const grouped = new Map<SessionType, DbSession[]>();
    for (const s of settled) {
      const st = s.session_type as SessionType;
      const arr = grouped.get(st) ?? [];
      arr.push(s);
      grouped.set(st, arr);
    }

    const order: Array<{ type: SessionType; label: string }> = [
      { type: 'overnight', label: 'Weeknight Overnight (~17.5h)' },
      { type: 'holiday', label: 'Mid-Week Holiday (~41.5h)' },
      { type: 'weekend', label: 'Standard Weekend (~65.5h)' },
      { type: 'holiday_weekend', label: 'Holiday Weekend (68h+)' },
    ];

    const buckets: TermStructureBucket[] = [];
    for (const { type, label } of order) {
      const sessions = grouped.get(type) ?? [];
      if (sessions.length === 0) continue;

      const allRows: StripRow[] = [];
      for (const s of sessions) {
        allRows.push(...(await this.store.getSessionStripRows(s.session_id)));
      }

      const avgDur = mean(sessions.map((s) => s.duration_hours)) ?? 0;
      const absDrifts = allRows
        .map((r) => (r.primaryDriftBps !== null ? Math.abs(r.primaryDriftBps) : null))
        .filter((v): v is number => v !== null);
      const tlps = allRows.map((r) => r.realizedTlpBps).filter((v): v is number => v !== null);
      const disps = allRows
        .map((r) => r.peakDispersionBps)
        .filter((v): v is number => v !== null);
      const frags = allRows.map((r) => r.fragilityRatio).filter((v): v is number => v !== null);

      buckets.push({
        sessionType: type,
        label,
        sessionCount: sessions.length,
        avgDurationHours: round(avgDur, 1),
        meanAbsDriftBps: absDrifts.length ? round(mean(absDrifts)!, 1) : null,
        meanRealizedTlpBps: tlps.length ? round(mean(tlps)!, 1) : null,
        medianRealizedTlpBps: tlps.length ? round(median(tlps)!, 1) : null,
        meanPeakDispersionBps: disps.length ? round(mean(disps)!, 1) : null,
        medianFragilityRatio: frags.length ? round(median(frags)!, 2) : null,
        totalVolumeUsd: Math.round(allRows.reduce((a, r) => a + r.totalVolumeUsd, 0)),
      });
    }

    return buckets;
  }
}
