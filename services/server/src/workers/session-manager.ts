import {
  type ClosureWindow,
  getClosureWindowForCloseDate,
  getMarketClockState,
} from '@between-bells/shared';
import type { BetweenBellsDb } from '../db/database.js';
import type { EquityAnchorService } from '../equity/equity-anchor.js';
import type { GapBackfiller } from './backfiller.js';
import type { MetricsEngine } from './metrics-engine.js';

export class SessionManager {
  private readonly db: BetweenBellsDb;
  private readonly equity: EquityAnchorService;
  private readonly backfiller: GapBackfiller;
  private readonly metrics: MetricsEngine;

  private timer: NodeJS.Timeout | null = null;
  private inFlight = false;
  private refCloseCache = new Map<string, number>();

  constructor(params: {
    db: BetweenBellsDb;
    equity: EquityAnchorService;
    backfiller: GapBackfiller;
    metrics: MetricsEngine;
  }) {
    this.db = params.db;
    this.equity = params.equity;
    this.backfiller = params.backfiller;
    this.metrics = params.metrics;
  }

  public getRefCloseUsd(ticker: string): number | null {
    return this.refCloseCache.get(ticker) ?? null;
  }

  public refreshRefCloseCache(): void {
    const clock = getMarketClockState();
    const targetSessionId = clock.activeClosure?.sessionId ?? clock.lastCompletedClosure.sessionId;
    const refs = this.db.getReferencePrices(targetSessionId);
    if (refs.length > 0) {
      for (const r of refs) {
        this.refCloseCache.set(r.ticker, r.close_usd);
      }
      return;
    }
    // Fallback to most recent session with reference prices
    for (const s of this.db.getSessions()) {
      const sRefs = this.db.getReferencePrices(s.session_id);
      if (sRefs.length > 0) {
        for (const r of sRefs) this.refCloseCache.set(r.ticker, r.close_usd);
        break;
      }
    }
  }

  public start(): void {
    this.refreshRefCloseCache();
    void this.tick();
    this.timer = setInterval(() => {
      void this.tick();
    }, 120_000);
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async ensureSessionAnchored(
    win: ClosureWindow,
    forceRefreshEquity = false
  ): Promise<boolean> {
    const nowTs = Math.floor(Date.now() / 1000);
    const desiredStatus =
      nowTs < win.closeTs ? 'scheduled' : nowTs < win.openTs ? 'live' : 'settled';

    const existing = this.db.getSession(win.sessionId);
    if (!existing) {
      this.db.upsertSession(win, desiredStatus);
    }

    const instruments = this.db.getInstruments();
    let allOpensCaptured = true;
    let anchoredAny = false;

    for (const inst of instruments) {
      const existingRef = this.db.getReferencePrice(win.sessionId, inst.ticker);
      const needsFetch =
        forceRefreshEquity ||
        !existingRef ||
        (desiredStatus === 'settled' && existingRef.open_usd === null);

      if (!needsFetch) {
        if (existingRef?.open_usd === null) allOpensCaptured = false;
        anchoredAny = true;
        continue;
      }

      try {
        const anchor = await this.equity.getAnchorForSession(
          inst.ticker,
          win.closeDate,
          win.openDate,
          forceRefreshEquity
        );
        if (!anchor) {
          allOpensCaptured = false;
          continue;
        }
        this.db.upsertReferencePrice({
          session_id: win.sessionId,
          ticker: inst.ticker,
          close_usd: anchor.closeUsd,
          open_usd: anchor.openUsd,
          next_close_usd: anchor.nextCloseUsd,
          volatility_30d_ann: anchor.volatility30dAnn,
          source_provider: anchor.sourceProvider,
          captured_at: nowTs,
        });
        this.db.updateInstrumentVolatility(inst.ticker, anchor.volatility30dAnn);
        anchoredAny = true;
        if (anchor.openUsd === null) allOpensCaptured = false;
      } catch (err) {
        console.warn(
          `[session] Failed to anchor ${inst.ticker} for ${win.sessionId}:`,
          err instanceof Error ? err.message : err
        );
        allOpensCaptured = false;
      }
    }

    const finalStatus =
      desiredStatus === 'settled' && allOpensCaptured
        ? 'settled'
        : desiredStatus === 'scheduled'
          ? 'scheduled'
          : 'live';
    this.db.upsertSession(win, finalStatus);
    this.refreshRefCloseCache();
    return anchoredAny && allOpensCaptured;
  }

  public async tick(): Promise<void> {
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      const nowTs = Math.floor(Date.now() / 1000);
      const clock = getMarketClockState(nowTs);

      // 1. Ensure active closure session is anchored & live metrics updated
      if (clock.activeClosure) {
        await this.ensureSessionAnchored(clock.activeClosure, false);
        // Backfill recent 2h of 5m candles for active pools so chart stays gapless
        const pools = this.db.getActivePools();
        for (const p of pools) {
          try {
            await this.backfiller.backfillPoolOhlcv(
              p,
              Math.max(clock.activeClosure.closeTs - 3600, nowTs - 7200),
              nowTs,
              1
            );
          } catch {}
        }
        this.metrics.recomputeSession(clock.activeClosure.sessionId);
      }

      // 2. Settle any live sessions whose openTs has passed by at least 5 minutes
      const openSessions = this.db
        .getSessions()
        .filter((s) => s.status === 'live' && nowTs >= s.open_ts + 300);

      for (const s of openSessions) {
        const win = getClosureWindowForCloseDate(s.close_date);
        console.log(`[session] Settling completed session ${s.session_id} (${s.label})...`);
        const settled = await this.ensureSessionAnchored(win, true);
        const pools = this.db.getActivePools();
        for (const p of pools) {
          try {
            await this.backfiller.backfillPoolOhlcv(
              p,
              win.closeTs - 3600,
              Math.min(nowTs, win.openTs + 2 * 3600),
              2
            );
          } catch {}
        }
        this.metrics.recomputeSession(win.sessionId);
        if (settled) {
          console.log(`[session] Session ${win.sessionId} settled cleanly.`);
        }
      }

      this.refreshRefCloseCache();
    } catch (err) {
      console.error('[session] Tick error:', err instanceof Error ? err.message : err);
    } finally {
      this.inFlight = false;
    }
  }
}
