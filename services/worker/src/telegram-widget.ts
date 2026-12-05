import { isIssuerSpecificDepeg, overlayLiveQuotesOnStripRow } from '@between-bells/analytics';
import {
  type DossierResponse,
  getIssuerMeta,
  getMarketClockState,
  type RwaEcosystemResponse,
  type StripRow,
  type TickerIntelligenceResponse,
} from '@between-bells/shared';
import { fetchRwaEcosystem, fetchTickerIntelligence } from './coingecko-intel.js';
import type { D1Store } from './d1-store.js';
import type { LiveQuoteSnapshot, WorkerMetricsService } from './metrics-service.js';

export interface WidgetEnv {
  DB: D1Database;
  COINGECKO_REST_BASE: string;
  COINGECKO_PRO_API_KEY: string;
}

export const WIDGET_PUBLIC_ORIGIN = 'https://betweenbells.online';
export const WIDGET_CHANNEL_URL = 'https://t.me/betweenbells';
export const WIDGET_MAX_DATA_BYTES = 1024;
export const WIDGET_MAX_HTML_BYTES = 32_768;
export const WIDGET_MAX_ZLIB_BYTES = 4_096;

const QUICK_TICKERS = ['NVDA', 'TSLA', 'AMZN', 'SPY', 'HOOD', 'MSTR'] as const;
const TRACKED_PERP_SYMBOLS = new Set([
  'NVDA',
  'TSLA',
  'AMZN',
  'SPY',
  'QQQ',
  'AAPL',
  'META',
  'GOOGL',
  'HOOD',
  'MSTR',
  'COIN',
  'INTC',
  'CRCL',
  'GLD',
]);

// ============================================================================
// Composable <= 1024-byte Widget State Protocol (chat_data & answerWidgetQuery)
// ============================================================================

/** Sign color indicator: 1 = positive green, -1 = negative red, 0 = neutral */
export type Sign = -1 | 0 | 1;

/** [label, value] */
export type WidgetKpi = [string, string];
/** [label, value, sub, sign] */
export type WidgetCard = [string, string, string, Sign];
/** [leftBold, tag, midText, rightText, sign, cmd] */
export type WidgetRow = [string, string, string, string, Sign, string];
/** [leftBold, tag, rightText, pct(0..100), warn(0|1), cmd] */
export type WidgetBarRow = [string, string, string, number, 0 | 1, string];

export interface WidgetState {
  /** Active top tab: 't' (Tape/Intraday), 'k' (Ticker), 's' (Splits), 'r' (RWA) */
  v: 't' | 'k' | 's' | 'r';
  /** Current refresh request command (1-64B), e.g. 't', 'i', 'k:NVDA', 's', 'r' */
  c: string;
  /** Header status badge text */
  rg: string;
  /** 1 = highlight badge green (live/open) */
  lv?: 1;
  /** Unix timestamp seconds */
  u: number;
  /** Session ID (used for Web ↗ deep links) */
  s?: string;
  /** Active ticker (used for Ticker tab memory & Web ↗ deep links) */
  tk?: string;
  /** 1 = show 6 quick-pick ticker chips */
  q?: 1;
  /** Optional subheader: [leftText, rightText, optionalButtonCmd] */
  sh?: [string, string, string?];
  /** Optional 3-col KPI cards */
  kp?: WidgetKpi[];
  /** Optional Ticker hero: [ticker, name, verdict, priceStr, driftStr, driftSign, subLine] */
  hr?: [string, string, string, string, string, Sign, string];
  /** Optional sparkline drift-bps integers + sign for color */
  g?: number[];
  gs?: Sign;
  /** Optional 2x2 microstructure cards */
  cd?: WidgetCard[];
  /** Optional simple list rows */
  rw?: WidgetRow[];
  /** Optional progress-bar rows */
  br?: WidgetBarRow[];
  /** Optional 2nd subheader + rows (used in RWA view for 24/7 Perps below Issuer Share) */
  sh2?: [string, string];
  rw2?: WidgetRow[];
}

export type ParsedWidgetCommand =
  | { view: 't' }
  | { view: 'i' }
  | { view: 's' }
  | { view: 'r' }
  | { view: 'k'; ticker: string };

export function parseWidgetCommand(raw: string): ParsedWidgetCommand {
  const clean = raw.trim().slice(0, 64);
  if (clean === 't' || clean === 'tape') return { view: 't' };
  if (clean === 'i' || clean === 'intraday') return { view: 'i' };
  if (clean === 's' || clean === 'splits') return { view: 's' };
  if (clean === 'r' || clean === 'rwa') return { view: 'r' };
  if (clean.startsWith('k:')) {
    const tk = clean
      .slice(2)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 10);
    return { view: 'k', ticker: tk || 'NVDA' };
  }
  return { view: 't' };
}

// ============================================================================
// Formatting & Strict 1024-byte UTF-8 Serialization Helpers
// ============================================================================

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(str: string): number {
  return utf8Encoder.encode(str).byteLength;
}

function fmtUsd(v: number | null | undefined, compact = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  if (compact) {
    const abs = Math.abs(v);
    const sign = v < 0 ? '-' : '';
    if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
    if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
    return `${sign}$${Math.round(abs)}`;
  }
  return `$${v.toFixed(2)}`;
}

function fmtBps(v: number | null | undefined, signed = true): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return `${signed && v > 0 ? '+' : ''}${v.toFixed(1)}bp`;
}

function fmtFund(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(4)}%`;
}

function signOf(v: number | null | undefined): Sign {
  if (v === null || v === undefined || !Number.isFinite(v) || v === 0) return 0;
  return v > 0 ? 1 : -1;
}

function shortLabel(s: string, maxLen = 20): string {
  const clean = s.replace(/\s+/g, ' ').trim();
  return clean.length <= maxLen ? clean : `${clean.slice(0, maxLen - 1)}…`;
}

function shortVerdict(v: string): string {
  switch (v) {
    case 'PRICE_DISCOVERY':
      return 'DISCOVERY';
    case 'PARTIAL_OVERSHOOT':
      return 'OVERSHOOT';
    case 'MIRAGE_REVERSAL':
      return 'MIRAGE';
    case 'STALE_TAPE':
      return 'STALE';
    case 'QUIET_TAPE':
      return 'QUIET';
    default:
      return v.replace(/_/g, ' ').slice(0, 12);
  }
}

function downsampleSparkline(dossier: DossierResponse, maxPoints = 24): number[] {
  const primaryIssuer = dossier.stripRow.issuers[0]?.issuer;
  if (!primaryIssuer || dossier.series.length === 0) return [];

  const raw: number[] = [];
  for (const pt of dossier.series) {
    const entry = pt.issuers[primaryIssuer];
    if (entry && Number.isFinite(entry.driftBps)) {
      raw.push(Math.round(entry.driftBps));
    }
  }
  if (raw.length <= maxPoints) return raw;

  const out: number[] = [];
  const step = (raw.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    out.push(raw[Math.round(i * step)]);
  }
  return out;
}

/**
 * Serializes a WidgetState to JSON strictly <= 1024 UTF-8 bytes without NULs.
 * Deterministically trims optional sparkline points or trailing rows if near cap.
 */
export function serializeWidgetState(state: WidgetState, maxBytes = WIDGET_MAX_DATA_BYTES): string {
  const clone = structuredClone(state);
  let json = JSON.stringify(clone).replace(/\0/g, '');
  if (utf8ByteLength(json) <= maxBytes) return json;

  if (clone.g && clone.g.length > 12) {
    clone.g = clone.g.filter((_, idx) => idx % 2 === 0);
    json = JSON.stringify(clone);
  }
  if (clone.g && utf8ByteLength(json) > maxBytes) {
    clone.g = clone.g.slice(-10);
    json = JSON.stringify(clone);
  }
  if (clone.rw2) {
    while (clone.rw2.length > 2 && utf8ByteLength(json) > maxBytes) {
      clone.rw2.pop();
      json = JSON.stringify(clone);
    }
  }
  if (clone.rw) {
    while (clone.rw.length > 2 && utf8ByteLength(json) > maxBytes) {
      clone.rw.pop();
      json = JSON.stringify(clone);
    }
  }
  if (clone.br) {
    while (clone.br.length > 2 && utf8ByteLength(json) > maxBytes) {
      clone.br.pop();
      json = JSON.stringify(clone);
    }
  }
  if (clone.g && utf8ByteLength(json) > maxBytes) {
    clone.g = [];
    json = JSON.stringify(clone);
  }

  return json.replace(/\0/g, '');
}

// ============================================================================
// Edge-Cached CoinGecko Pro Helpers for Fast Widget Interaction (< 200ms hits)
// ============================================================================

async function withWorkerEdgeCache<T>(
  cacheKeyPath: string,
  ttlSeconds: number,
  compute: () => Promise<T | null>
): Promise<T | null> {
  const canCache = typeof caches !== 'undefined' && 'default' in caches;
  const req = canCache ? new Request(`https://between-bells.internal/${cacheKeyPath}`) : null;
  if (canCache && req) {
    try {
      const hit = await (caches as unknown as { default: Cache }).default.match(req);
      if (hit) return (await hit.json()) as T;
    } catch {
      // Non-fatal outside Workers runtime
    }
  }

  const val = await compute();
  if (val !== null && canCache && req) {
    try {
      const resp = new Response(JSON.stringify(val), {
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': `public, max-age=${ttlSeconds}`,
        },
      });
      await (caches as unknown as { default: Cache }).default.put(req, resp);
    } catch {
      // Non-fatal
    }
  }
  return val;
}

async function fetchTickerIntelBounded(
  env: WidgetEnv,
  store: D1Store,
  ticker: string
): Promise<TickerIntelligenceResponse | null> {
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 3_800));
  const work = withWorkerEdgeCache<TickerIntelligenceResponse>(
    `tg-widget/intel/${ticker}`,
    120,
    () => fetchTickerIntelligence(env, store, ticker, null).catch(() => null)
  );
  return Promise.race([work, timeout]);
}

async function fetchRwaEcoBounded(
  env: WidgetEnv,
  store: D1Store
): Promise<RwaEcosystemResponse | null> {
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 3_800));
  const work = withWorkerEdgeCache<RwaEcosystemResponse>('tg-widget/rwa-eco', 180, async () => {
    const instruments = await store.getInstruments();
    const tracked = new Set(instruments.map((i) => i.ticker.toUpperCase()));
    return fetchRwaEcosystem(env, tracked).catch(() => null);
  });
  return Promise.race([work, timeout]);
}

// ============================================================================
// Live State Builders (D1 + LiveTapeDO + Edge-Cached CoinGecko Pro)
// ============================================================================

async function getTargetSessionAndRows(
  store: D1Store,
  metrics: WorkerMetricsService,
  liveQuotes: Record<string, LiveQuoteSnapshot>
) {
  const summaries = await metrics.getAllSessionSummaries();
  const target = summaries.find((s) => s.status === 'live') ?? summaries[0] ?? null;
  if (!target) return { target: null, rows: [] as StripRow[] };

  let rows = await store.getSessionStripRows(target.sessionId);
  if (rows.length === 0) rows = await metrics.recomputeSession(target.sessionId);
  if (target.status === 'live') {
    rows = rows.map((row) =>
      overlayLiveQuotesOnStripRow(row, (poolAddress) => liveQuotes[poolAddress])
    );
  }
  return { target, rows };
}

export async function buildWidgetStateForQuery(
  env: WidgetEnv,
  store: D1Store,
  metrics: WorkerMetricsService,
  liveQuotes: Record<string, LiveQuoteSnapshot>,
  rawCommand: string
): Promise<WidgetState> {
  const cmd = parseWidgetCommand(rawCommand);
  const nowTs = Math.floor(Date.now() / 1000);

  if (cmd.view === 'i') {
    const data = await metrics.buildIntradayBasis(liveQuotes);
    const valid = data.rows.filter((r) => r.primaryBasisBps !== null);
    const sortedAbs = [...valid].map((r) => Math.abs(r.primaryBasisBps ?? 0)).sort((a, b) => a - b);
    const medAbs = sortedAbs.length > 0 ? sortedAbs[Math.floor(sortedAbs.length / 2)] : null;
    const top = [...data.rows]
      .sort((a, b) => Math.abs(b.primaryBasisBps ?? 0) - Math.abs(a.primaryBasisBps ?? 0))
      .slice(0, 6);

    return {
      v: 't',
      c: 'i',
      rg: data.isRegularHours ? 'OPEN' : shortLabel(data.regime.replace(/_/g, ' '), 10),
      lv: data.isRegularHours ? 1 : undefined,
      u: nowTs,
      sh: ['Wall St 5m vs Solana DEX', 'Tape ⇄', 't'],
      kp: [
        ['WALL ST', data.isRegularHours ? 'OPEN' : 'CLOSED'],
        ['MED BASIS', medAbs !== null ? `${medAbs.toFixed(1)}bp` : '—'],
        ['TRACKED', `${data.rows.length} tkrs`],
      ],
      rw: top.map((r) => {
        const rt = r.issuers[0]?.roundTrip10kBps;
        const rtTxt = rt !== null && rt !== undefined ? ` · ${Math.round(rt)}bp` : '';
        return [
          r.ticker,
          '',
          fmtUsd(r.wallStPriceUsd),
          `${fmtBps(r.primaryBasisBps)}${rtTxt}`,
          signOf(r.primaryBasisBps),
          `k:${r.ticker}`,
        ];
      }),
    };
  }

  if (cmd.view === 'r') {
    const eco = await fetchRwaEcoBounded(env, store);
    if (!eco) {
      return {
        v: 'r',
        c: 'r',
        rg: 'RWA',
        u: nowTs,
        kp: [
          ['STOCKS MCAP', '—'],
          ['24H VOL', '—'],
          ['RWAs / ISS', '—'],
        ],
        br: [],
        rw2: [],
      };
    }
    const chg =
      eco.totalTokenizedStocksChange24hPct !== null
        ? `${eco.totalTokenizedStocksChange24hPct >= 0 ? '+' : ''}${eco.totalTokenizedStocksChange24hPct.toFixed(1)}%`
        : '—';

    return {
      v: 'r',
      c: 'r',
      rg: 'RWA',
      u: nowTs,
      kp: [
        ['STOCKS MCAP', fmtUsd(eco.totalTokenizedStocksMcapUsd, true)],
        ['24H VOL', fmtUsd(eco.totalTokenizedStocksVol24hUsd, true)],
        ['RWAs / ISS', `${eco.totalRwaAssetsTracked}/${eco.totalRwaIssuersCount}`],
      ],
      sh: [`Issuer Share (${chg})`, '24h Vol'],
      br: eco.issuers
        .slice(0, 3)
        .map((i) => [
          `${shortLabel(i.name, 14)}${i.trackedInBetweenBells ? ' ✓' : ''}`,
          '',
          `${fmtUsd(i.volume24hUsd, true)} · ${Math.round(i.volumeSharePct)}%`,
          Math.round(i.volumeSharePct),
          0,
          '',
        ]),
      sh2: ['24/7 RWA Perps', 'OI · Fund'],
      rw2: eco.rwaPerpLeaders.slice(0, 4).map((p) => {
        const tracked = TRACKED_PERP_SYMBOLS.has(p.symbol);
        return [
          `${p.symbol}-PERP`,
          '',
          fmtUsd(p.openInterestUsd, true),
          fmtFund(p.fundingRatePct),
          signOf(p.fundingRatePct),
          tracked ? `k:${p.symbol}` : '',
        ];
      }),
    };
  }

  if (cmd.view === 's') {
    const { target, rows } = await getTargetSessionAndRows(store, metrics, liveQuotes);
    const dual = rows
      .filter((r) => r.isDualIssuer && r.peakDispersionBps !== null)
      .sort((a, b) => (b.peakDispersionBps ?? 0) - (a.peakDispersionBps ?? 0))
      .slice(0, 6);
    const maxSplit = Math.max(10, ...dual.map((r) => Math.round(r.peakDispersionBps ?? 0)));

    return {
      v: 's',
      c: 's',
      rg: (target?.status ?? 'IDLE').toUpperCase(),
      lv: target?.status === 'live' ? 1 : undefined,
      u: nowTs,
      s: target?.sessionId ?? undefined,
      sh: [`xStocks vs Backpack · ${shortLabel(target?.label ?? '', 15)}`, 'Peak · Live'],
      br: dual.map((r) => {
        const pk = Math.round(r.peakDispersionBps ?? 0);
        const lv = r.liveDispersionBps !== null ? ` · ${Math.round(r.liveDispersionBps)}bp` : '';
        const depeg: 0 | 1 = (r.isIssuerDepeg ?? isIssuerSpecificDepeg(r)) ? 1 : 0;
        return [
          r.ticker,
          depeg ? 'DEPEG' : '',
          `${pk}bp${lv}`,
          Math.round((pk / maxSplit) * 100),
          depeg,
          `k:${r.ticker}`,
        ];
      }),
    };
  }

  if (cmd.view === 'k') {
    const inst = await store.getInstrument(cmd.ticker);
    const resolvedTicker = inst ? inst.ticker : 'NVDA';
    const sessions = await store.getSessions();
    const targetSession = sessions.find((s) => s.status === 'live') ?? sessions[0];

    if (!targetSession) {
      return {
        v: 't',
        c: 't',
        rg: 'IDLE',
        u: nowTs,
        kp: [
          ['VOL', '—'],
          ['TLP', '—'],
          ['SPLIT', '—'],
        ],
        rw: [],
      };
    }

    const [dossier, intel] = await Promise.all([
      metrics.buildDossier(targetSession.session_id, resolvedTicker),
      fetchTickerIntelBounded(env, store, resolvedTicker),
    ]);

    if (!dossier) {
      return buildWidgetStateForQuery(env, store, metrics, liveQuotes, 't');
    }

    if (dossier.session.status === 'live') {
      dossier.stripRow = overlayLiveQuotesOnStripRow(
        dossier.stripRow,
        (poolAddress) => liveQuotes[poolAddress]
      );
    }

    const row = dossier.stripRow;
    const i1 = row.issuers[0];
    const i2 = row.issuers[1];
    const spark = downsampleSparkline(dossier, 22);
    const splitVal = row.liveDispersionBps ?? row.peakDispersionBps;

    const cards: WidgetCard[] = [];
    if (i1) {
      cards.push([
        `${i1.tokenSymbol} · ${getIssuerMeta(i1.issuer).shortLabel}`,
        `${fmtUsd(i1.latestPriceUsd)} ${fmtBps(i1.latestDriftBps)}`,
        i1.jupiterDepth
          ? `Jup $10K ${Math.round(i1.jupiterDepth.roundTrip10kBps)}bp`
          : 'Solana primary',
        signOf(i1.latestDriftBps),
      ]);
    }
    if (i2) {
      cards.push([
        `${i2.tokenSymbol} · ${getIssuerMeta(i2.issuer).shortLabel}`,
        `${fmtUsd(i2.latestPriceUsd)} ${fmtBps(i2.latestDriftBps)}`,
        splitVal !== null ? `Split ${Math.round(splitVal)}bp` : 'Dual issuer',
        signOf(i2.latestDriftBps),
      ]);
    } else if (intel?.solanaPools.poolCount) {
      cards.push([
        'Solana Pools',
        `${intel.solanaPools.poolCount} pools`,
        `TVL ${fmtUsd(intel.solanaPools.totalTvlUsd, true)}`,
        0,
      ]);
    } else {
      cards.push(['Issuers', 'Single issuer', 'Solana DEX', 0]);
    }

    if (intel?.cexVsDex.bestCexMarket) {
      const sp =
        intel.cexVsDex.bestCexSpreadBps !== null
          ? ` ${intel.cexVsDex.bestCexSpreadBps.toFixed(1)}bp`
          : '';
      cards.push([
        `CEX · ${shortLabel(intel.cexVsDex.bestCexMarket, 10)}`,
        `${fmtUsd(intel.cexVsDex.bestCexPriceUsd)}${sp}`,
        `±2% ${fmtUsd(intel.cexVsDex.totalCexDepth2PctUsd, true)} / ${fmtUsd(intel.cexVsDex.totalDexDepth2PctUsd, true)}`,
        0,
      ]);
    } else {
      cards.push(['24/7 CEX', 'DEX-only', 'No CEX pair', 0]);
    }

    if (intel?.derivatives.equityPerp) {
      const p = intel.derivatives.equityPerp;
      cards.push([
        `${p.symbol}-PERP`,
        `OI ${fmtUsd(p.openInterestUsd, true)}`,
        `Fund ${fmtFund(p.fundingRatePct)}`,
        signOf(p.fundingRatePct),
      ]);
    } else if (intel?.solanaPools.poolCount) {
      cards.push([
        'Solana Pools',
        `${intel.solanaPools.poolCount} pools`,
        `TVL ${fmtUsd(intel.solanaPools.totalTvlUsd, true)}`,
        0,
      ]);
    } else {
      cards.push(['24/7 Perp', 'Spot only', shortLabel(dossier.session.label, 14), 0]);
    }

    return {
      v: 'k',
      c: `k:${row.ticker}`,
      rg: dossier.session.status.toUpperCase(),
      lv: dossier.session.status === 'live' ? 1 : undefined,
      u: nowTs,
      s: dossier.session.sessionId,
      tk: row.ticker,
      q: 1,
      hr: [
        row.ticker,
        shortLabel(row.name, 19),
        shortVerdict(row.verdict),
        fmtUsd(i1?.latestPriceUsd),
        fmtBps(row.primaryDriftBps),
        signOf(row.primaryDriftBps),
        `Close ${fmtUsd(row.refCloseUsd)} · ±${Math.round(row.expectedBandBps)}bp`,
      ],
      g: spark,
      gs: signOf(row.primaryDriftBps),
      cd: cards,
    };
  }

  // Default: 't' (Off-hours Tape)
  const { target, rows } = await getTargetSessionAndRows(store, metrics, liveQuotes);
  if (!target) {
    const clock = getMarketClockState();
    return {
      v: 't',
      c: 't',
      rg: shortLabel(clock.regime.replace(/_/g, ' '), 10),
      u: nowTs,
      sh: ['Between Bells', 'Intraday ⇄', 'i'],
      kp: [
        ['VOL', '—'],
        ['MED TLP', '—'],
        ['PEAK SPLIT', '—'],
      ],
      rw: [],
    };
  }

  const isSettled = target.status === 'settled';
  const sorted = [...rows]
    .sort((a, b) =>
      isSettled
        ? (b.realizedTlpBps ?? -1) - (a.realizedTlpBps ?? -1)
        : Math.abs(b.primaryDriftBps ?? 0) - Math.abs(a.primaryDriftBps ?? 0)
    )
    .slice(0, 6);

  const midKpi = isSettled
    ? fmtBps(target.medianRealizedTlpBps, false)
    : fmtBps(sorted[0]?.primaryDriftBps, true);

  return {
    v: 't',
    c: 't',
    rg: target.status.toUpperCase(),
    lv: target.status === 'live' ? 1 : undefined,
    u: nowTs,
    s: target.sessionId,
    sh: [shortLabel(target.label, 20), 'Intraday ⇄', 'i'],
    kp: [
      ['VOL', fmtUsd(target.aggregateVolumeUsd, true)],
      [isSettled ? 'MED TLP' : 'TOP DRIFT', midKpi],
      [
        'PEAK SPLIT',
        target.peakDispersionBps !== null ? `${Math.round(target.peakDispersionBps)}bp` : '—',
      ],
    ],
    rw: sorted.map((row) => {
      const val = isSettled ? row.realizedTlpBps : row.primaryDriftBps;
      const rightTxt = isSettled
        ? val !== null
          ? `TLP ${val.toFixed(1)}bp`
          : shortVerdict(row.verdict)
        : fmtBps(val, true);
      const depeg = row.isIssuerDepeg ?? isIssuerSpecificDepeg(row);
      return [
        row.ticker,
        depeg ? 'DEPEG' : '',
        fmtUsd(row.issuers[0]?.latestPriceUsd),
        rightTxt,
        isSettled ? 0 : signOf(val),
        `k:${row.ticker}`,
      ];
    }),
  };
}

export function buildWidgetCaption(state: WidgetState): string {
  if (state.v === 'k' && state.hr) {
    return `<b>🔔 Between Bells · ${state.hr[0]} Interactive Terminal</b>\n<code>${state.hr[3]}</code> (<code>${state.hr[4]}</code> · ${state.hr[6]}) · Tap tabs or tickers inside the widget to inspect live microstructure.`;
  }
  return `<b>🔔 Between Bells · In-Chat Live Terminal</b>\nTap any ticker, switch <b>Tape / Ticker / Splits / RWA</b>, or toggle <b>Auto</b> for live 15s updates right inside this bubble.`;
}

// ============================================================================
// Interactive In-Message Terminal Renderer (callback_query + Telegram Mini App)
// Used seamlessly whenever Telegram's server gates sendWidget on production
// (INPUT_MEDIA_WIDGET_NOT_ALLOWED) or in group chats.
// ============================================================================

export interface TgInlineButton {
  text: string;
  url?: string;
  callback_data?: string;
  web_app?: { url: string };
  style?: 'primary' | 'success' | 'danger';
}

export type TgInlineKeyboard = TgInlineButton[][];

const SPARK_BLOCKS = '▁▂▃▄▅▆▇█';

function escTgHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function padR(s: string, len: number): string {
  return s.length >= len ? s.slice(0, len) : s + ' '.repeat(len - s.length);
}

function padL(s: string, len: number): string {
  return s.length >= len ? s.slice(0, len) : ' '.repeat(len - s.length) + s;
}

function renderUnicodeSparkline(
  points: number[]
): { line: string; min: number; max: number } | null {
  if (!points || points.length < 2) return null;
  const min = Math.min(0, ...points);
  const max = Math.max(0, ...points);
  const span = max - min || 1;
  const chars = points.map((v) => {
    const idx = Math.max(
      0,
      Math.min(SPARK_BLOCKS.length - 1, Math.round(((v - min) / span) * (SPARK_BLOCKS.length - 1)))
    );
    return SPARK_BLOCKS[idx];
  });
  return { line: chars.join(''), min, max };
}

function renderUnicodeBar(pct: number, width = 9): string {
  const clamped = Math.max(0, Math.min(100, pct));
  const filled = Math.max(clamped > 0 ? 1 : 0, Math.round((clamped / 100) * width));
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled));
}

function buildDeepLinkUrl(state: WidgetState): string {
  if (state.v === 'k' && state.s && state.tk) {
    return `${WIDGET_PUBLIC_ORIGIN}/session/${encodeURIComponent(state.s)}/${encodeURIComponent(state.tk)}`;
  }
  if (state.s) {
    return `${WIDGET_PUBLIC_ORIGIN}/session/${encodeURIComponent(state.s)}`;
  }
  return WIDGET_PUBLIC_ORIGIN;
}

export function renderInteractiveTerminalMessage(
  state: WidgetState,
  isPrivate: boolean
): { html: string; keyboard: TgInlineKeyboard } {
  const lines: string[] = [];
  const badgeIcon = state.lv ? '🟢' : '🔔';
  lines.push(`${badgeIcon} <b>BETWEEN BELLS</b>  ·  <code>${escTgHtml(state.rg)}</code>`);

  if (state.sh && state.v !== 'r') {
    lines.push(`<i>${escTgHtml(state.sh[0])}</i>`);
  }

  if (state.kp && state.kp.length > 0) {
    const kpiLine = state.kp.map(([lbl, val]) => `${lbl} ${val}`).join('  │  ');
    lines.push(`<code>${escTgHtml(kpiLine)}</code>`);
  }

  // Ticker Hero + Sparkline + 2x2 Venue Matrix
  if (state.v === 'k' && state.hr) {
    const [tk, nm, vd, price, drift, driftSign, sub] = state.hr;
    const arrow = driftSign > 0 ? '▲' : driftSign < 0 ? '▼' : '•';
    lines.push(
      '',
      `<b>🔎 ${escTgHtml(tk)}</b> — ${escTgHtml(nm)}  <code>${escTgHtml(vd)}</code>`,
      `<b>${escTgHtml(price)}</b>  <code>${arrow} ${escTgHtml(drift)}</code>  ·  <i>${escTgHtml(sub)}</i>`
    );

    const spark = state.g ? renderUnicodeSparkline(state.g) : null;
    if (spark) {
      const hi = `${spark.max > 0 ? '+' : ''}${spark.max}bp`;
      const lo = `${spark.min > 0 ? '+' : ''}${spark.min}bp`;
      lines.push(`<pre>Drift vs. close (H ${hi} · L ${lo})\n${spark.line}</pre>`);
    }

    if (state.cd && state.cd.length > 0) {
      const cardRows = state.cd.map(([lbl, val, subTxt]) => {
        return `${padR(lbl, 16)} ${val}\n${' '.repeat(17)}${subTxt}`;
      });
      lines.push(`<pre>${escTgHtml(cardRows.join('\n'))}</pre>`);
    }
  }

  // Tape or Intraday simple row table
  if (state.rw && state.rw.length > 0) {
    const hasDepeg = state.rw.some((r) => Boolean(r[1]));
    const hdr = state.c === 'i' ? 'TKR    WALL ST   BASIS · JUP RT' : 'TKR    SOLANA    METRIC';
    const body = state.rw.map(([tk, tag, mid, right]) => {
      const mark = tag ? `${tk}*` : tk;
      return `${padR(mark, 6)} ${padR(mid, 9)} ${right}`;
    });
    lines.push(`<pre>${escTgHtml([hdr, ...body].join('\n'))}</pre>`);
    if (hasDepeg) {
      lines.push(`<i>* Single-issuer depeg flagged</i>`);
    }
  }

  // Splits or RWA Issuer Share bar table
  if (state.br && state.br.length > 0) {
    const hasDepeg = state.br.some((r) => Boolean(r[1]));
    if (state.v === 'r' && state.sh) {
      lines.push('', `<b>${escTgHtml(state.sh[0])}</b>`);
    }
    const barLines = state.br.map(([left, tag, right, pct]) => {
      const label = tag ? `${left}*` : left;
      const colW = state.v === 'r' ? 14 : 6;
      const barW = state.v === 'r' ? 7 : 9;
      return `${padR(label, colW)} ${renderUnicodeBar(pct, barW)} ${right}`;
    });
    lines.push(`<pre>${escTgHtml(barLines.join('\n'))}</pre>`);
    if (hasDepeg) {
      lines.push(`<i>* Single-issuer depeg flagged</i>`);
    }
  }

  // Secondary RWA Perps table
  if (state.rw2 && state.rw2.length > 0) {
    if (state.sh2) {
      lines.push(`<b>${escTgHtml(state.sh2[0])}</b>`);
    }
    const perpLines = state.rw2.map(
      ([sym, , oi, fund]) => `${padR(sym, 10)} ${padR(oi, 8)} ${padL(fund, 9)}`
    );
    lines.push(
      `<pre>${escTgHtml(['PERP       OI        FUNDING', ...perpLines].join('\n'))}</pre>`
    );
  }

  const utcStr = new Date(state.u * 1000).toISOString().slice(11, 19);
  lines.push(`<i>Updated ${utcStr} UTC · Tap below to switch views live</i>`);

  // Build interactive Inline Keyboard (<= 64B callback_data per button)
  const activeTk = state.tk || 'NVDA';
  const keyboard: TgInlineKeyboard = [
    [
      {
        text: state.v === 't' ? '● Tape' : 'Tape',
        callback_data: 'w:t',
        ...(state.v === 't' ? { style: 'primary' as const } : {}),
      },
      {
        text: state.v === 'k' ? '● Ticker' : 'Ticker',
        callback_data: `w:k:${activeTk}`,
        ...(state.v === 'k' ? { style: 'primary' as const } : {}),
      },
      {
        text: state.v === 's' ? '● Splits' : 'Splits',
        callback_data: 'w:s',
        ...(state.v === 's' ? { style: 'primary' as const } : {}),
      },
      {
        text: state.v === 'r' ? '● RWA' : 'RWA',
        callback_data: 'w:r',
        ...(state.v === 'r' ? { style: 'primary' as const } : {}),
      },
    ],
  ];

  if (state.v === 'k') {
    const chips: string[] = QUICK_TICKERS.includes(activeTk as (typeof QUICK_TICKERS)[number])
      ? [...QUICK_TICKERS]
      : [activeTk, ...QUICK_TICKERS.slice(0, 5)];
    const mkChip = (tk: string): TgInlineButton => ({
      text: tk === activeTk ? `● ${tk}` : tk,
      callback_data: `w:k:${tk}`,
      ...(tk === activeTk ? { style: 'primary' as const } : {}),
    });
    keyboard.push(chips.slice(0, 3).map(mkChip));
    keyboard.push(chips.slice(3, 6).map(mkChip));
  } else if (state.v === 't') {
    const isIntraday = state.c === 'i';
    const topTickers = (state.rw ?? [])
      .map((r) => r[0])
      .filter(Boolean)
      .slice(0, 2);
    keyboard.push([
      {
        text: isIntraday ? '⇄ Off-Hours Tape' : '⇄ Intraday Basis',
        callback_data: isIntraday ? 'w:t' : 'w:i',
      },
      ...topTickers.map((tk) => ({ text: `🔎 ${tk}`, callback_data: `w:k:${tk}` })),
    ]);
  } else if (state.v === 's' && state.br && state.br.length > 0) {
    const topSplits = state.br.slice(0, 4).map((r) => r[0]);
    keyboard.push(topSplits.map((tk) => ({ text: `🔎 ${tk}`, callback_data: `w:k:${tk}` })));
  } else if (state.v === 'r' && state.rw2) {
    const clickablePerps = state.rw2
      .filter((r) => r[5].startsWith('k:'))
      .slice(0, 3)
      .map((r) => ({ text: `🔎 ${r[5].slice(2)}`, callback_data: `w:${r[5]}` }));
    if (clickablePerps.length > 0) keyboard.push(clickablePerps);
  }

  const deepUrl = buildDeepLinkUrl(state);
  const chartTarget = state.v === 'k' && state.tk ? state.tk : 'TAPE';
  keyboard.push([
    { text: '↻ Refresh', callback_data: `w:${state.c}:r` },
    { text: '📈 PNG Chart', callback_data: `p:${chartTarget}` },
    isPrivate
      ? { text: '⚡ Live App', web_app: { url: deepUrl }, style: 'success' }
      : { text: 'Web ↗', url: deepUrl },
  ]);

  return { html: lines.join('\n'), keyboard };
}

// ============================================================================
// Self-Contained Telegram Bot API 10.4 HTML Widget (< 4096 bytes zlib level-9)
// Strictly adheres to Telegram Widget Profile 1:
// - Native Telegram theme CSS vars + light-dark() palette (zero opacity/blur)
// - Composable micro-renderer + inline SVG drift sparkline (no clipPath/mask)
// - Synchronous TelegramWidget.request() inside click handlers + private Auto
// ============================================================================

const WIDGET_CSS = [
  `:root{color-scheme:light dark;--p:light-dark(#0f7a4a,#34d399);--n:light-dark(#c83e2b,#f87171);--w:light-dark(#b45309,#fbbf24);--s:var(--tg-theme-secondary-bg-color);--h:var(--tg-theme-hint-color);--b:var(--tg-theme-button-color);--t:var(--tg-theme-button-text-color)}`,
  `*{box-sizing:border-box}`,
  `body{margin:0;padding:10px 12px max(10px,env(safe-area-inset-bottom));font:13px/1.3 system-ui,sans-serif;color:var(--tg-theme-text-color)}`,
  `.b{background:transparent;color:inherit;border:0;padding:0;margin:0;height:auto;min-height:0;font:inherit;cursor:pointer;text-align:left;border-radius:6px}`,
  `.b[disabled]{color:var(--h);cursor:default}`,
  `.f{display:flex;align-items:center;justify-content:space-between;gap:6px}.fl{display:flex;align-items:center;gap:6px}`,
  `.g{display:grid;gap:5px;margin-bottom:7px}.g2{grid-template-columns:1fr 1fr;margin-bottom:0}.g3{grid-template-columns:repeat(3,1fr)}.g4{grid-template-columns:repeat(4,1fr);gap:4px}.g6{grid-template-columns:repeat(6,1fr);gap:4px}`,
  `.ls{display:flex;flex-direction:column;gap:4px;margin-bottom:7px}.ls:last-child{margin-bottom:0}`,
  `.bx{background:var(--s);border-radius:7px}.tr{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}`,
  `.mn{font-family:ui-monospace,monospace;font-variant-numeric:tabular-nums}`,
  `.ht{color:var(--h)}.p1{color:var(--p)}.m1{color:var(--n)}.sm{font-size:11px}.xs{font-size:10px}.fw{font-weight:700}.ra{text-align:right}`,
  `.hd{margin-bottom:8px}.br{font-size:11px;font-weight:700;letter-spacing:.06em;color:var(--h)}`,
  `.bg{font-size:10px;font-weight:700;padding:2px 6px;border-radius:99px;background:var(--s);color:var(--h)}.bg.lv{color:var(--p)}`,
  `.hb{padding:3px 7px;font-size:11px;font-weight:600;background:var(--s)}`,
  `.tb{padding:5px 4px;text-align:center;font-size:12px;font-weight:600;background:var(--s);border-radius:7px}`,
  `.cp{padding:4px 2px;text-align:center;font-size:11px;font-weight:700;background:var(--s)}`,
  `.on{background:var(--b);color:var(--t)}`,
  `.sh{margin-bottom:5px;font-size:11px;color:var(--h)}.sw{padding:2px 7px;font-size:11px;font-weight:600;background:var(--s);color:var(--tg-theme-link-color);border-radius:99px}`,
  `.kc{padding:5px 7px;min-width:0}.rw{width:100%;padding:6px 8px}.rws{display:block;width:100%;padding:6px 8px}`,
  `.tg{font-size:9px;font-weight:700;padding:1px 4px;border-radius:4px;margin-left:4px;background:var(--tg-theme-bg-color);color:var(--w)}`,
  `.hr{align-items:flex-start;margin-bottom:6px}.big{font-size:17px;font-weight:800;line-height:1.1}.nm{max-width:155px}`,
  `.vd{display:inline-block;margin-top:3px;font-size:10px;font-weight:700;padding:1px 5px;border-radius:4px;background:var(--s);color:var(--h)}`,
  `.sp{padding:5px 8px 3px;margin-bottom:7px}`,
  `.bw{width:100%;height:4px;border-radius:2px;background:var(--tg-theme-bg-color);margin-top:4px;overflow:hidden}.bf{height:100%;border-radius:2px;background:var(--b)}.bf.wr{background:var(--n)}`,
  `.ft{margin-top:8px;padding-top:6px;border-top:1px solid var(--tg-theme-section-separator-color);font-size:11px;color:var(--h)}.lk{color:var(--tg-theme-link-color);font-weight:600;font-size:11px}`,
].join('');

const WIDGET_JS = [
  `const W=window.TelegramWidget,G=i=>document.getElementById(i),Q=${JSON.stringify([...QUICK_TICKERS])},O='${WIDGET_PUBLIC_ORIGIN}';`,
  `let S,R='',T='NVDA',B=0,A=0,TM,E='';`,
  `const e=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');`,
  `const sg=n=>n>0?'p1':n<0?'m1':'';`,
  `const okA=()=>!!(W&&W.chatType==='private'&&!W.isForward&&!W.isPreview);`,
  `const SH=x=>'<div class="f sh"><span>'+e(x[0])+'</span>'+(x[2]?'<button class="b sw" data-c="'+x[2]+'">'+e(x[1])+'</button>':'<span>'+e(x[1])+'</span>')+'</div>';`,
  `const RW=a=>'<div class="ls">'+(a.length?a.map(r=>{const h='<span><b>'+e(r[0])+'</b>'+(r[1]?'<span class="tg">'+e(r[1])+'</span>':'')+'</span><span class="mn ht sm">'+e(r[2])+'</span><span class="mn '+sg(r[4])+'">'+e(r[3])+(r[5]?' ›':'')+'</span>';return r[5]?'<button class="b bx f rw" data-c="'+r[5]+'">'+h+'</button>':'<div class="bx f rw">'+h+'</div>'}).join(''):'<div class="bx kc ht">No data</div>')+'</div>';`,
  `const BR=a=>'<div class="ls">'+(a.length?a.map(r=>{const w=Math.max(3,Math.min(100,r[3]||0)),h='<div class="f"><span><b>'+e(r[0])+'</b>'+(r[1]?'<span class="tg">'+e(r[1])+'</span>':'')+'</span><span class="mn sm'+(r[4]?' m1':'')+'">'+e(r[2])+(r[5]?' ›':'')+'</span></div><div class="bw"><div class="bf'+(r[4]?' wr':'')+'" style="width:'+w+'%"></div></div>';return r[5]?'<button class="b bx rws" data-c="'+r[5]+'">'+h+'</button>':'<div class="bx rws">'+h+'</div>'}).join(''):'<div class="bx kc ht">No data</div>')+'</div>';`,
  `function spk(g,sn){`,
  `if(!g||g.length<2)return'<div class="bx sp"><div class="f xs ht"><span>Drift (bps)</span><span>Awaiting ticks</span></div></div>';`,
  `const dk=W&&W.colorScheme==='dark',c=(sn??0)>=0?(dk?'#34d399':'#0f7a4a'):(dk?'#f87171':'#c83e2b'),z=dk?'rgba(255,255,255,.22)':'rgba(0,0,0,.18)';`,
  `let mn=Math.min(0,...g),mx=Math.max(0,...g);if(mx-mn<8){mn-=4;mx+=4}`,
  `const sx=i=>4+i*272/(g.length-1),sy=v=>5+(mx-v)*46/(mx-mn),zy=sy(0).toFixed(1),xy=g.map((v,i)=>sx(i).toFixed(1)+','+sy(v).toFixed(1)),lp=xy[xy.length-1].split(','),p0=xy[0].split(',');`,
  `const f=v=>(v>0?'+':'')+v+'bp';`,
  `return'<div class="bx sp"><div class="f xs ht" style="margin-bottom:2px"><span>Drift vs close</span><span class="mn">H '+f(mx)+' · L '+f(mn)+'</span></div>'+`,
  `'<svg viewBox="0 0 280 56" width="100%" height="56" style="display:block"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="'+c+'" stop-opacity=".28"/><stop offset="100%" stop-color="'+c+'" stop-opacity="0"/></linearGradient></defs>'+`,
  `'<line x1="0" y1="'+zy+'" x2="280" y2="'+zy+'" stroke="'+z+'" stroke-dasharray="3,3"/>'+`,
  `'<path d="M'+p0[0]+','+zy+' L'+xy.join(' L')+' L'+lp[0]+','+zy+' Z" fill="url(#g)"/>'+`,
  `'<polyline points="'+xy.join(' ')+'" fill="none" stroke="'+c+'" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>'+`,
  `'<circle cx="'+lp[0]+'" cy="'+lp[1]+'" r="3" fill="'+c+'"/></svg></div>';`,
  `}`,
  `function draw(){`,
  `const s=S||{v:'t',c:'t',rg:'IDLE',u:0};`,
  `const rg=G('rg');rg.textContent=s.rg||'LIVE';rg.className='bg'+(s.lv?' lv':'');`,
  `const ab=G('ab');ab.hidden=!okA();ab.className='b hb'+(A?' on':'');ab.textContent=A?'LIVE ●':'AUTO';G('rf').disabled=!!B;`,
  `['t','k','s','r'].forEach(k=>{G('n'+k).className='b tb'+(s.v===k?' on':'')});`,
  `let h='';`,
  `if(s.q){const cs=Q.includes(s.tk)?Q:[s.tk,...Q.slice(0,5)];h+='<div class="g g6">'+cs.map(tk=>'<button class="b cp mn'+(tk===s.tk?' on':'')+'" data-c="k:'+tk+'">'+tk+'</button>').join('')+'</div>'}`,
  `if(s.hr){const r=s.hr;h+='<div class="f hr"><div><div class="big">'+e(r[0])+'</div><div class="sm ht tr nm">'+e(r[1])+'</div><span class="vd">'+e(r[2])+'</span></div><div class="ra"><div class="big mn">'+e(r[3])+'</div><div class="sm fw mn '+sg(r[5])+'">'+e(r[4])+'</div><div class="xs ht mn">'+e(r[6])+'</div></div></div>'}`,
  `if(s.g)h+=spk(s.g,s.gs);`,
  `if(s.kp)h+='<div class="g g3">'+s.kp.map(k=>'<div class="bx kc"><div class="xs ht tr">'+e(k[0])+'</div><div class="fw mn tr" style="margin-top:1px">'+e(k[1])+'</div></div>').join('')+'</div>';`,
  `if(s.sh)h+=SH(s.sh);`,
  `if(s.cd)h+='<div class="g g2">'+s.cd.map(c=>'<div class="bx kc"><div class="xs ht tr">'+e(c[0])+'</div><div class="sm fw mn tr '+sg(c[3])+'" style="margin-top:2px">'+e(c[1])+'</div><div class="xs ht mn tr" style="margin-top:1px">'+e(c[2])+'</div></div>').join('')+'</div>';`,
  `if(s.br)h+=BR(s.br);`,
  `if(s.rw)h+=RW(s.rw);`,
  `if(s.sh2)h+=SH(s.sh2);`,
  `if(s.rw2)h+=RW(s.rw2);`,
  `G('bd').innerHTML=h;`,
  `G('st').textContent=B?'Updating…':E||(s.u?new Date(s.u*1e3).toISOString().slice(11,19)+' UTC'+(A?' · 15s':''):'Ready');`,
  `}`,
  `function set(raw){try{const d=JSON.parse(raw);if(!d)return;R=raw;S=d;if(d.tk)T=d.tk;E='';draw()}catch{}}`,
  `function req(c,bg){`,
  `if(!W||B)return;B=1;E='';draw();`,
  `if(!bg&&W.HapticFeedback)try{W.HapticFeedback.selectionChanged()}catch{}`,
  `W.request(c).then(a=>{B=0;if(a&&a.result)set(a.result);else draw();if(!bg&&W.HapticFeedback)try{W.HapticFeedback.impactOccurred('light')}catch{}},err=>{`,
  `B=0;const k=err&&err.code||'FAILED';if(k==='NOT_ALLOWED'&&A){A=0;clearInterval(TM);TM=0}`,
  `E=({RATE_LIMITED:'Wait 5s',TIMEOUT:'Timeout — ↻',NOT_ALLOWED:'Read-only'})[k]||k;draw()`,
  `});`,
  `}`,
  `document.addEventListener('click',ev=>{`,
  `let el=ev.target;while(el&&el.tagName!=='BUTTON')el=el.parentNode;if(!el||el.disabled)return;`,
  `if(el.id==='rf'){req(S&&S.c||'t',0);return}`,
  `if(el.id==='ab'){if(!okA())return;A=A?0:1;clearInterval(TM);TM=A?setInterval(()=>{if(A&&W.isActive&&!document.hidden&&!B)req(S&&S.c||'t',1)},15000):0;draw();return}`,
  `if(el.id==='wb'){if(!W)return;const u=O+(S&&S.s?'/session/'+encodeURIComponent(S.s)+(S.v==='k'&&S.tk?'/'+encodeURIComponent(S.tk):''):'');try{W.openLink(u)}catch{}return}`,
  `if(el.id==='ch'){if(W)try{W.openTelegramLink('${WIDGET_CHANNEL_URL}')}catch{}return}`,
  `const c=el.getAttribute('data-c');if(c)req(c==='k'?'k:'+T:c,0);`,
  `});`,
  `if(W){W.onEvent('chatDataChanged',()=>{if(W.chatData&&W.chatData!==R)set(W.chatData)});W.onEvent('themeChanged',draw);if(W.chatData)set(W.chatData);else draw();W.ready()}else draw();`,
].join('');

export const BETWEEN_BELLS_WIDGET_HTML =
  `<style>${WIDGET_CSS}</style>` +
  `<div class="f hd"><span class="br">BETWEEN BELLS</span><span class="fl"><span id="rg" class="bg">LIVE</span><button id="ab" class="b hb" hidden>AUTO</button><button id="rf" class="b hb">↻</button></span></div>` +
  `<div class="g g4"><button id="nt" class="b tb" data-c="t">Tape</button><button id="nk" class="b tb" data-c="k">Ticker</button><button id="ns" class="b tb" data-c="s">Splits</button><button id="nr" class="b tb" data-c="r">RWA</button></div>` +
  `<div id="bd"></div>` +
  `<div class="f ft"><span id="st">Ready</span><span class="fl"><button id="wb" class="b lk">Web ↗</button><button id="ch" class="b lk">@betweenbells</button></span></div>` +
  `<script>${WIDGET_JS}</script>`;
