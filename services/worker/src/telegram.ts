import { isIssuerSpecificDepeg } from '@between-bells/analytics';
import { getIssuerMeta, type SessionSummary, type StripRow } from '@between-bells/shared';
import { fetchRwaEcosystem, fetchTickerIntelligence } from './coingecko-intel.js';
import type { D1Store } from './d1-store.js';
import type { LiveQuoteSnapshot, WorkerMetricsService } from './metrics-service.js';
import { renderDossierOgPng, renderSessionOgPng } from './og-card.js';
import {
  BETWEEN_BELLS_WIDGET_HTML,
  buildWidgetCaption,
  buildWidgetStateForQuery,
  renderInteractiveTerminalMessage,
  serializeWidgetState,
  type TgInlineKeyboard,
} from './telegram-widget.js';

export interface TelegramEnv {
  DB: D1Database;
  COINGECKO_REST_BASE: string;
  COINGECKO_PRO_API_KEY: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHANNEL_ID?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  PUBLIC_ORIGIN?: string;
  PUBLIC_CHANNEL_URL?: string;
}

const DEFAULT_PUBLIC_ORIGIN = 'https://betweenbells.online';
const DEFAULT_PUBLIC_CHANNEL_URL = 'https://t.me/betweenbells';

function getPublicOrigin(env: TelegramEnv): string {
  return (env.PUBLIC_ORIGIN?.trim() || DEFAULT_PUBLIC_ORIGIN).replace(/\/+$/, '');
}

function getPublicChannelUrl(env: TelegramEnv): string {
  return env.PUBLIC_CHANNEL_URL?.trim() || DEFAULT_PUBLIC_CHANNEL_URL;
}

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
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
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtBps(v: number | null | undefined, signed = true): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const sign = signed && v > 0 ? '+' : '';
  return `${sign}${v.toFixed(1)} bps`;
}

function normalizeChannelId(raw: string): string {
  const trimmed = raw.trim();
  const urlMatch = trimmed.match(/^https?:\/\/t\.me\/([A-Za-z0-9_]+)\/?$/i);
  if (urlMatch) return `@${urlMatch[1]}`;
  return trimmed;
}

type InlineKeyboard = TgInlineKeyboard;

async function tgSendMessage(
  botToken: string,
  chatId: string | number,
  htmlText: string,
  keyboard?: InlineKeyboard
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: htmlText,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}),
      }),
      signal: AbortSignal.timeout(7_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return { ok: false, error: `HTTP ${res.status}: ${body.slice(0, 180)}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function tgEditMessageText(
  botToken: string,
  target: { chatId?: number; messageId?: number; inlineMessageId?: string },
  htmlText: string,
  keyboard?: InlineKeyboard
): Promise<{ ok: boolean; error?: string }> {
  try {
    const payload: Record<string, unknown> = {
      text: htmlText,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}),
    };
    if (target.inlineMessageId) {
      payload.inline_message_id = target.inlineMessageId;
    } else if (target.chatId !== undefined && target.messageId !== undefined) {
      payload.chat_id = target.chatId;
      payload.message_id = target.messageId;
    } else {
      return { ok: false, error: 'Missing message coordinates' };
    }

    const res = await fetch(`https://api.telegram.org/bot${botToken}/editMessageText`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(7_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      if (body.includes('message is not modified')) return { ok: true };
      return { ok: false, error: `HTTP ${res.status}: ${body.slice(0, 220)}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function tgAnswerCallbackQuery(
  botToken: string,
  callbackQueryId: string,
  text?: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/answerCallbackQuery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        callback_query_id: callbackQueryId,
        ...(text ? { text: text.slice(0, 190) } : {}),
      }),
      signal: AbortSignal.timeout(7_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return { ok: false, error: `HTTP ${res.status}: ${body.slice(0, 180)}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function tgSendPhoto(
  botToken: string,
  chatId: string | number,
  pngBytes: Uint8Array,
  filename: string,
  htmlCaption: string,
  keyboard?: InlineKeyboard
): Promise<{ ok: boolean; error?: string }> {
  try {
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('caption', htmlCaption.slice(0, 1020));
    form.append('parse_mode', 'HTML');
    if (keyboard) {
      form.append('reply_markup', JSON.stringify({ inline_keyboard: keyboard }));
    }
    const blob = new Blob([pngBytes], { type: 'image/png' });
    form.append('photo', blob, filename);

    const res = await fetch(`https://api.telegram.org/bot${botToken}/sendPhoto`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(9_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return { ok: false, error: `HTTP ${res.status}: ${body.slice(0, 180)}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function tgSendWidget(
  botToken: string,
  chatId: string | number,
  html: string,
  chatData: string,
  caption: string,
  keyboard?: InlineKeyboard
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/sendWidget`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        html,
        chat_data: chatData,
        caption: caption.slice(0, 1020),
        parse_mode: 'HTML',
        allow_queries: true,
        ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}),
      }),
      signal: AbortSignal.timeout(9_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return { ok: false, error: `HTTP ${res.status}: ${body.slice(0, 220)}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function tgEditMessageWidgetData(
  botToken: string,
  target: { chatId?: number; messageId?: number; inlineMessageId?: string },
  chatData: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const payload: Record<string, unknown> = { chat_data: chatData };
    if (target.inlineMessageId) {
      payload.inline_message_id = target.inlineMessageId;
    } else if (target.chatId !== undefined && target.messageId !== undefined) {
      payload.chat_id = target.chatId;
      payload.message_id = target.messageId;
    } else {
      return { ok: false, error: 'Missing widget message coordinates' };
    }

    const res = await fetch(`https://api.telegram.org/bot${botToken}/editMessageWidgetData`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(7_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      if (body.includes('message is not modified')) return { ok: true };
      return { ok: false, error: `HTTP ${res.status}: ${body.slice(0, 220)}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function tgAnswerWidgetQuery(
  botToken: string,
  widgetQueryId: string,
  data?: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/answerWidgetQuery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        widget_query_id: widgetQueryId,
        ...(data !== undefined ? { data } : {}),
      }),
      signal: AbortSignal.timeout(7_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return { ok: false, error: `HTTP ${res.status}: ${body.slice(0, 220)}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Syncs Telegram bot commands and webhook configuration (including Bot API 10.4 widget_query)
 * directly using encrypted Worker secrets without exposing raw tokens externally.
 */
export async function syncTelegramBotConfig(env: TelegramEnv): Promise<{
  ok: boolean;
  commandsOk: boolean;
  webhookOk: boolean;
  webhookInfo: {
    url?: string;
    pending_update_count?: number;
    allowed_updates?: string[];
    last_error_message?: string;
  } | null;
  error?: string;
}> {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_WEBHOOK_SECRET) {
    return {
      ok: false,
      commandsOk: false,
      webhookOk: false,
      webhookInfo: null,
      error: 'Telegram secrets not configured',
    };
  }
  const base = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}`;
  const commands = [
    { command: 'widget', description: 'Interactive in-chat live terminal & Mini App' },
    { command: 'tape', description: 'Live off-hours tape summary + chart card' },
    { command: 'check', description: 'Ticker chart, CEX vs DEX depth & RWA Perp' },
    { command: 'split', description: 'xStocks vs Backpack cross-issuer spreads' },
    { command: 'intraday', description: 'Wall St spot vs Solana DEX RWA basis' },
    { command: 'rwa', description: 'CoinGecko tokenized stocks macro & perps' },
    { command: 'help', description: 'Show all Between Bells bot commands' },
  ];

  const [cmdRes, whRes] = await Promise.all([
    fetch(`${base}/setMyCommands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ commands }),
      signal: AbortSignal.timeout(8_000),
    }),
    fetch(`${base}/setWebhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: `${getPublicOrigin(env)}/api/v1/telegram/webhook`,
        secret_token: env.TELEGRAM_WEBHOOK_SECRET,
        allowed_updates: ['message', 'callback_query', 'widget_query', 'shared_widget_query'],
      }),
      signal: AbortSignal.timeout(8_000),
    }),
  ]);

  const infoRes = await fetch(`${base}/getWebhookInfo`, {
    signal: AbortSignal.timeout(8_000),
  }).catch(() => null);

  let webhookInfo: {
    url?: string;
    pending_update_count?: number;
    allowed_updates?: string[];
    last_error_message?: string;
  } | null = null;
  if (infoRes?.ok) {
    const parsed = (await infoRes.json().catch(() => null)) as {
      ok?: boolean;
      result?: {
        url?: string;
        pending_update_count?: number;
        allowed_updates?: string[];
        last_error_message?: string;
      };
    } | null;
    if (parsed?.result) {
      webhookInfo = {
        url: parsed.result.url,
        pending_update_count: parsed.result.pending_update_count,
        allowed_updates: parsed.result.allowed_updates,
        last_error_message: parsed.result.last_error_message,
      };
    }
  }

  return {
    ok: cmdRes.ok && whRes.ok,
    commandsOk: cmdRes.ok,
    webhookOk: whRes.ok,
    webhookInfo,
    ...(cmdRes.ok && whRes.ok
      ? {}
      : { error: `commands=${cmdRes.status} webhook=${whRes.status}` }),
  };
}

function buildSettlementCaption(
  summary: SessionSummary,
  rows: StripRow[]
): {
  caption: string;
  topTicker: string | null;
} {
  const headline = summary.editorialHeadline ?? `${summary.label} Opening Settlement`;
  const disc = summary.verdictBreakdown.PRICE_DISCOVERY ?? 0;
  const ovs =
    (summary.verdictBreakdown.PARTIAL_OVERSHOOT ?? 0) +
    (summary.verdictBreakdown.MIRAGE_REVERSAL ?? 0);
  const quiet =
    (summary.verdictBreakdown.STALE_TAPE ?? 0) + (summary.verdictBreakdown.QUIET_TAPE ?? 0);

  const cleanRows = rows.filter((r) => !(r.isIssuerDepeg ?? isIssuerSpecificDepeg(r)));
  const topSnap = [...cleanRows]
    .filter((r) => r.realizedTlpBps !== null)
    .sort((a, b) => (b.realizedTlpBps ?? 0) - (a.realizedTlpBps ?? 0))[0];
  const widestSplit = [...rows]
    .filter((r) => r.peakDispersionBps !== null)
    .sort((a, b) => (b.peakDispersionBps ?? 0) - (a.peakDispersionBps ?? 0))[0];

  const lines = [
    `<b>🔔 OPENING SETTLEMENT · ${escHtml(summary.label)}</b>`,
    `<b>${escHtml(headline)}</b>`,
    '',
    `• <b>Off-Hours Volume:</b> <code>${fmtUsd(summary.aggregateVolumeUsd, true)}</code> (${summary.durationHours}h closed rails)`,
    `• <b>Median Realized TLP:</b> <code>${fmtBps(summary.medianRealizedTlpBps, false)}</code> (mean <code>${fmtBps(summary.meanRealizedTlpBps, false)}</code> ex-depegs)`,
    `• <b>Verdicts:</b> <code>${disc} Discovery · ${ovs} Overshoot/Mirage · ${quiet} Quiet</code>`,
  ];

  if (widestSplit && widestSplit.peakDispersionBps !== null) {
    lines.push(
      `• <b>Peak Cross-Issuer Split:</b> <code>${escHtml(widestSplit.ticker)} ${Math.round(widestSplit.peakDispersionBps)} bps</code> (xStocks vs. Backpack)`
    );
  }
  if (summary.depegTickers && summary.depegTickers.length > 0) {
    lines.push(
      `• <b>Issuer Depeg Flag:</b> <code>${escHtml(summary.depegTickers.join(', '))}</code> excluded from broad TLP median`
    );
  }
  lines.push('', `<i>Between Bells · Solana Tokenized Equities Microstructure</i>`);

  return { caption: lines.join('\n'), topTicker: topSnap?.ticker ?? widestSplit?.ticker ?? null };
}

/**
 * Broadcasts the 09:35 ET Opening Settlement PNG card + brief to the configured Telegram channel.
 * Idempotent per session via editorial_digests (unless force=true for manual preview).
 */
export async function postOpeningSettlementToTelegram(
  env: TelegramEnv,
  store: D1Store,
  metrics: WorkerMetricsService,
  sessionId: string,
  force = false
): Promise<{ sent: boolean; error?: string }> {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHANNEL_ID) {
    return { sent: false, error: 'Telegram secrets not configured' };
  }
  const digestId = `tg-settlement-${sessionId}`;
  if (!force && (await store.hasEditorialDigest(digestId))) {
    return { sent: false };
  }

  const summary = await metrics.getSessionSummary(sessionId);
  if (!summary) return { sent: false, error: `Session ${sessionId} not found` };
  let rows = await store.getSessionStripRows(sessionId);
  if (rows.length === 0) rows = await metrics.recomputeSession(sessionId);

  const { caption, topTicker } = buildSettlementCaption(summary, rows);
  const png = await renderSessionOgPng(summary, rows);
  const sessionUrl = `${getPublicOrigin(env)}/session/${encodeURIComponent(sessionId)}`;
  const keyboard: InlineKeyboard = [
    [
      { text: 'Open Full Tape →', url: sessionUrl },
      ...(topTicker
        ? [
            {
              text: `Inspect ${topTicker} Dossier`,
              url: `${sessionUrl}/${encodeURIComponent(topTicker)}`,
            },
          ]
        : []),
    ],
  ];

  const chatId = normalizeChannelId(env.TELEGRAM_CHANNEL_ID);
  const res = await tgSendPhoto(
    env.TELEGRAM_BOT_TOKEN,
    chatId,
    png,
    `between-bells-${sessionId}.png`,
    caption,
    keyboard
  );

  if (res.ok) {
    await store.upsertEditorialDigest({
      digest_id: digestId,
      kind: 'opening_settlement',
      session_id: sessionId,
      title: `TG Settlement: ${summary.label}`,
      summary: summary.editorialHeadline ?? summary.label,
      link_path: `/session/${encodeURIComponent(sessionId)}`,
      pub_ts: Math.floor(Date.now() / 1000),
    });
    return { sent: true };
  }
  return { sent: false, error: res.error };
}

/**
 * Broadcasts the Sunday 18:00 ET Pre-Futures Brief PNG card into the Telegram channel once per weekend.
 */
export async function postSundayPreFuturesToTelegram(
  env: TelegramEnv,
  store: D1Store,
  metrics: WorkerMetricsService,
  sessionId: string
): Promise<{ sent: boolean; error?: string }> {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHANNEL_ID) return { sent: false };
  const digestId = `tg-pre-futures-${sessionId}`;
  if (await store.hasEditorialDigest(digestId)) return { sent: false };

  const summary = await metrics.getSessionSummary(sessionId);
  if (!summary) return { sent: false };
  let rows = await store.getSessionStripRows(sessionId);
  if (rows.length === 0) rows = await metrics.recomputeSession(sessionId);
  if (rows.length === 0) return { sent: false };

  const topMovers = [...rows]
    .filter((r) => r.primaryDriftBps !== null)
    .sort((a, b) => Math.abs(b.primaryDriftBps ?? 0) - Math.abs(a.primaryDriftBps ?? 0))
    .slice(0, 4);

  const widestSplit = [...rows]
    .filter((r) => r.peakDispersionBps !== null)
    .sort((a, b) => (b.peakDispersionBps ?? 0) - (a.peakDispersionBps ?? 0))[0];

  const lines = [
    `<b>🌑 SUNDAY 18:00 ET PRE-FUTURES BRIEF · ${escHtml(summary.label)}</b>`,
    `CME equity index futures are opening after True Dark Solana trading.`,
    '',
    `• <b>True Dark Volume:</b> <code>${fmtUsd(summary.aggregateVolumeUsd, true)}</code> across ${rows.length} tickers`,
    ...topMovers.map(
      (r) =>
        `• <b>${escHtml(r.ticker)}:</b> <code>${fmtBps(r.primaryDriftBps)}</code> vs. ${summary.closeDate} close`
    ),
  ];
  if (widestSplit && widestSplit.peakDispersionBps !== null) {
    lines.push(
      `• <b>Peak Cross-Issuer Split:</b> <code>${escHtml(widestSplit.ticker)} ${Math.round(widestSplit.peakDispersionBps)} bps</code>`
    );
  }
  lines.push('', `<i>Between Bells · Live Weekend Tape</i>`);

  const png = await renderSessionOgPng(summary, rows);
  const sessionUrl = `${getPublicOrigin(env)}/session/${encodeURIComponent(sessionId)}`;
  const chatId = normalizeChannelId(env.TELEGRAM_CHANNEL_ID);
  const res = await tgSendPhoto(
    env.TELEGRAM_BOT_TOKEN,
    chatId,
    png,
    `between-bells-prefutures-${sessionId}.png`,
    lines.join('\n'),
    [[{ text: 'Watch Live Tape →', url: sessionUrl }]]
  );

  if (res.ok) {
    await store.upsertEditorialDigest({
      digest_id: digestId,
      kind: 'sunday_pre_futures',
      session_id: sessionId,
      title: `TG Pre-Futures: ${summary.label}`,
      summary: lines[1],
      link_path: `/session/${encodeURIComponent(sessionId)}`,
      pub_ts: Math.floor(Date.now() / 1000),
    });
    return { sent: true };
  }
  return { sent: false, error: res.error };
}

/**
 * High-conviction off-hours anomaly alerts (rate-limited to 1 alert per ticker per 4 hours):
 * - Cross-Issuer Split >= 150 bps between xStocks & Backpack, OR
 * - Extreme Off-Hours Drift >= 2x expected ±1σ corridor AND |drift| >= 250 bps.
 */
export async function checkAndPostMicrostructureAlerts(
  env: TelegramEnv,
  store: D1Store,
  metrics: WorkerMetricsService,
  sessionId: string
): Promise<number> {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHANNEL_ID) return 0;

  const rows = await store.getSessionStripRows(sessionId);
  if (rows.length === 0) return 0;

  const nowTs = Math.floor(Date.now() / 1000);
  const cooldownBucket = Math.floor(nowTs / 14_400); // 4-hour bucket per ticker
  const chatId = normalizeChannelId(env.TELEGRAM_CHANNEL_ID);
  let sentCount = 0;

  // Pick at most 1 highest-severity alert per cron tick so channel stays crisp
  const candidates = rows
    .map((r) => {
      const split = r.liveDispersionBps ?? 0;
      const absDrift = Math.abs(r.primaryDriftBps ?? 0);
      const bandMultiple = r.expectedBandBps > 20 ? absDrift / r.expectedBandBps : 0;
      const isSplitAlert = r.isDualIssuer && split >= 150;
      const isOutlierDrift = absDrift >= 250 && bandMultiple >= 2.0;
      if (!isSplitAlert && !isOutlierDrift) return null;
      return {
        row: r,
        reason: isSplitAlert ? 'split' : 'drift',
        severity: isSplitAlert ? split * 1.5 : absDrift,
        bandMultiple,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => b.severity - a.severity);

  const top = candidates[0];
  if (!top) return 0;

  const alertDigestId = `tg-alert-${sessionId}-${top.row.ticker}-${cooldownBucket}`;
  if (await store.hasEditorialDigest(alertDigestId)) return 0;

  const dossier = await metrics.buildDossier(sessionId, top.row.ticker);
  if (!dossier) return 0;

  const png = await renderDossierOgPng(dossier);
  const issLines = top.row.issuers.map((iss) => {
    const meta = getIssuerMeta(iss.issuer);
    return `• <b>${escHtml(iss.tokenSymbol)} (${escHtml(meta.shortLabel)}):</b> <code>${fmtUsd(iss.latestPriceUsd)}</code> (<code>${fmtBps(iss.latestDriftBps)}</code>)`;
  });

  const title =
    top.reason === 'split'
      ? `⚡ CROSS-ISSUER SPLIT ALERT · ${escHtml(top.row.ticker)} (${Math.round(top.row.liveDispersionBps ?? 0)} bps)`
      : `⚡ OFF-HOURS DISLOCATION · ${escHtml(top.row.ticker)} (${fmtBps(top.row.primaryDriftBps)})`;

  const caption = [
    `<b>${title}</b>`,
    `Prior ${escHtml(top.row.exchange)} Close: <code>${fmtUsd(top.row.refCloseUsd)}</code> · ±1σ Band: <code>±${Math.round(top.row.expectedBandBps)} bps</code>`,
    '',
    ...issLines,
    `• <b>Off-Hours Volume:</b> <code>${fmtUsd(top.row.totalVolumeUsd, true)}</code>`,
    '',
    `<i>Between Bells Live Microstructure Alert</i>`,
  ].join('\n');

  const origin = getPublicOrigin(env);
  const dossierUrl = `${origin}/session/${encodeURIComponent(sessionId)}/${encodeURIComponent(top.row.ticker)}`;
  const nbUrl = `${origin}/api/v1/sessions/${encodeURIComponent(sessionId)}/tickers/${encodeURIComponent(top.row.ticker)}/notebook`;

  const res = await tgSendPhoto(
    env.TELEGRAM_BOT_TOKEN,
    chatId,
    png,
    `between-bells-alert-${top.row.ticker}.png`,
    caption,
    [
      [
        { text: `Inspect ${top.row.ticker} Dossier →`, url: dossierUrl },
        { text: 'Verify Math (.ipynb)', url: nbUrl },
      ],
    ]
  );

  if (res.ok) {
    sentCount += 1;
    await store.upsertEditorialDigest({
      digest_id: alertDigestId,
      kind: 'opening_settlement',
      session_id: sessionId,
      title,
      summary: caption.slice(0, 220),
      link_path: `/session/${encodeURIComponent(sessionId)}/${encodeURIComponent(top.row.ticker)}`,
      pub_ts: nowTs,
    });
  }
  return sentCount;
}

// ============================================================================
// Interactive Telegram Bot Webhook Handler (/widget, /tape, /check, /split, /intraday, /rwa)
// + Bot API 10.4 widget_query live updates
// ============================================================================

interface TgMessage {
  message_id?: number;
  chat: { id: number; type: string };
  text?: string;
}

export interface TgCallbackQuery {
  id: string;
  from: { id: number; first_name?: string; username?: string };
  message?: TgMessage;
  inline_message_id?: string;
  data?: string;
}

export interface TgWidgetQuery {
  id: string;
  from: { id: number; first_name?: string; username?: string };
  chat?: { id: number; type: string };
  message_id?: number;
  inline_message_id?: string;
  chat_instance?: string;
  chat_type?: string;
  data: string;
  widget_id?: string;
}

export interface TgUpdate {
  update_id?: number;
  message?: TgMessage;
  callback_query?: TgCallbackQuery;
  widget_query?: TgWidgetQuery;
  shared_widget_query?: TgWidgetQuery;
}

async function sendInteractiveWidgetToChat(
  env: TelegramEnv,
  store: D1Store,
  metrics: WorkerMetricsService,
  liveQuotes: Record<string, LiveQuoteSnapshot>,
  chatId: number,
  chatType: string,
  rawArg: string
): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN) return;

  let initialCmd = 't';
  if (rawArg) {
    if (rawArg === 'INTRADAY' || rawArg === 'BASIS') {
      initialCmd = 'i';
    } else if (rawArg === 'SPLITS' || rawArg === 'SPLIT') {
      initialCmd = 's';
    } else if (rawArg === 'RWA') {
      initialCmd = 'r';
    } else {
      const inst = await store.getInstrument(rawArg);
      if (inst) {
        initialCmd = `k:${inst.ticker}`;
      }
    }
  }

  const state = await buildWidgetStateForQuery(env, store, metrics, liveQuotes, initialCmd);
  const isPrivate = chatType === 'private';

  // Primary path: Bot API 10.4 native in-message HTML widget (private chats).
  // Automatically upgrades when Telegram lifts the server-side production gate.
  if (isPrivate) {
    const chatData = serializeWidgetState(state);
    const caption = buildWidgetCaption(state);
    const res = await tgSendWidget(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      BETWEEN_BELLS_WIDGET_HTML,
      chatData,
      caption
    );
    if (res.ok) return;
    console.info(
      JSON.stringify({
        event: 'tg_send_widget_fallback',
        reason: res.error ?? 'unknown',
      })
    );
  }

  // Production interactive fallback: in-place editable monospace terminal + native Mini App button
  const terminal = renderInteractiveTerminalMessage(state, isPrivate);
  const fallbackRes = await tgSendMessage(
    env.TELEGRAM_BOT_TOKEN,
    chatId,
    terminal.html,
    terminal.keyboard
  );
  if (!fallbackRes.ok) {
    console.error(
      JSON.stringify({
        event: 'tg_terminal_fallback_error',
        error: fallbackRes.error ?? 'unknown',
      })
    );
  }
}

async function sendPngChartForTarget(
  env: TelegramEnv,
  store: D1Store,
  metrics: WorkerMetricsService,
  chatId: number,
  target: string
): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN) return;
  const upper = target.toUpperCase().replace(/[^A-Z0-9]/g, '');

  if (upper === 'TAPE') {
    const sessions = await metrics.getAllSessionSummaries();
    const s = sessions.find((x) => x.status === 'live') ?? sessions[0];
    if (!s) return;
    let rows = await store.getSessionStripRows(s.sessionId);
    if (rows.length === 0) rows = await metrics.recomputeSession(s.sessionId);
    const png = await renderSessionOgPng(s, rows);
    await tgSendPhoto(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      png,
      `between-bells-${s.sessionId}.png`,
      `<b>📊 ${escHtml(s.label)} (${s.status.toUpperCase()})</b> · Off-hours volume <code>${fmtUsd(s.aggregateVolumeUsd, true)}</code>`,
      [
        [
          {
            text: 'Open Full Tape →',
            url: `${getPublicOrigin(env)}/session/${encodeURIComponent(s.sessionId)}`,
          },
        ],
      ]
    );
    return;
  }

  const sessions = await store.getSessions();
  const s = sessions.find((x) => x.status === 'live') ?? sessions[0];
  if (!s) return;
  const dossier = await metrics.buildDossier(s.session_id, upper);
  if (!dossier) return;
  const png = await renderDossierOgPng(dossier);
  const origin = getPublicOrigin(env);
  const dossierUrl = `${origin}/session/${encodeURIComponent(dossier.session.sessionId)}/${encodeURIComponent(dossier.stripRow.ticker)}`;
  const nbUrl = `${origin}/api/v1/sessions/${encodeURIComponent(dossier.session.sessionId)}/tickers/${encodeURIComponent(dossier.stripRow.ticker)}/notebook`;
  await tgSendPhoto(
    env.TELEGRAM_BOT_TOKEN,
    chatId,
    png,
    `between-bells-${dossier.stripRow.ticker}.png`,
    `<b>📈 ${escHtml(dossier.stripRow.ticker)} — ${escHtml(dossier.session.label)}</b>\nClose <code>${fmtUsd(dossier.stripRow.refCloseUsd)}</code> · Drift <code>${fmtBps(dossier.stripRow.primaryDriftBps)}</code>`,
    [
      [
        { text: `Open ${dossier.stripRow.ticker} Dossier →`, url: dossierUrl },
        { text: 'Verify Math (.ipynb)', url: nbUrl },
      ],
    ]
  );
}

export async function handleTelegramUpdate(
  env: TelegramEnv,
  store: D1Store,
  metrics: WorkerMetricsService,
  liveQuotes: Record<string, LiveQuoteSnapshot>,
  update: TgUpdate
): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN) return;

  // 1. Handle Bot API 10.4 Widget Queries (interactive taps & private-chat Auto refreshes)
  const wq = update.widget_query ?? update.shared_widget_query;
  if (wq) {
    try {
      const state = await buildWidgetStateForQuery(env, store, metrics, liveQuotes, wq.data || 't');
      const stateJson = serializeWidgetState(state);

      // Answer query immediately with fresh state AND persist chat_data to the message in-place
      const tasks: Array<Promise<{ ok: boolean; error?: string }>> = [
        tgAnswerWidgetQuery(env.TELEGRAM_BOT_TOKEN, wq.id, stateJson),
      ];
      if (update.widget_query) {
        if (wq.inline_message_id) {
          tasks.push(
            tgEditMessageWidgetData(
              env.TELEGRAM_BOT_TOKEN,
              { inlineMessageId: wq.inline_message_id },
              stateJson
            )
          );
        } else if (wq.chat?.id !== undefined && wq.message_id !== undefined) {
          tasks.push(
            tgEditMessageWidgetData(
              env.TELEGRAM_BOT_TOKEN,
              { chatId: wq.chat.id, messageId: wq.message_id },
              stateJson
            )
          );
        }
      }
      const results = await Promise.all(tasks);
      for (const r of results) {
        if (!r.ok) {
          console.warn(JSON.stringify({ event: 'tg_widget_query_warn', error: r.error }));
        }
      }
    } catch (err) {
      console.error(
        JSON.stringify({
          event: 'tg_widget_query_error',
          error: err instanceof Error ? err.message : String(err),
        })
      );
      // Always answer within 15s so the client does not stall until TIMEOUT
      await tgAnswerWidgetQuery(env.TELEGRAM_BOT_TOKEN, wq.id);
    }
    return;
  }

  // 2. Handle Interactive Terminal Callback Queries (in-place editMessageText + PNG chart)
  const cq = update.callback_query;
  if (cq) {
    const raw = (cq.data ?? '').trim();
    const chatId = cq.message?.chat.id;
    const messageId = cq.message?.message_id;
    const isPrivate = cq.message?.chat.type === 'private';

    try {
      if (raw.startsWith('p:') && chatId !== undefined) {
        const target = raw.slice(2) || 'TAPE';
        await tgAnswerCallbackQuery(env.TELEGRAM_BOT_TOKEN, cq.id, `Rendering ${target} chart…`);
        await sendPngChartForTarget(env, store, metrics, chatId, target);
        return;
      }

      if (raw.startsWith('w:')) {
        let cmdStr = raw.slice(2);
        const isRefresh = cmdStr.endsWith(':r');
        if (isRefresh) cmdStr = cmdStr.slice(0, -2);

        const state = await buildWidgetStateForQuery(
          env,
          store,
          metrics,
          liveQuotes,
          cmdStr || 't'
        );
        const terminal = renderInteractiveTerminalMessage(state, isPrivate);

        const editTarget = cq.inline_message_id
          ? { inlineMessageId: cq.inline_message_id }
          : { chatId, messageId };
        const [editRes] = await Promise.all([
          tgEditMessageText(env.TELEGRAM_BOT_TOKEN, editTarget, terminal.html, terminal.keyboard),
          tgAnswerCallbackQuery(
            env.TELEGRAM_BOT_TOKEN,
            cq.id,
            isRefresh
              ? `Refreshed · ${new Date(state.u * 1000).toISOString().slice(11, 19)} UTC`
              : undefined
          ),
        ]);
        if (!editRes.ok) {
          console.warn(JSON.stringify({ event: 'tg_callback_edit_warn', error: editRes.error }));
        }
        return;
      }

      await tgAnswerCallbackQuery(env.TELEGRAM_BOT_TOKEN, cq.id);
    } catch (err) {
      console.error(
        JSON.stringify({
          event: 'tg_callback_query_error',
          error: err instanceof Error ? err.message : String(err),
        })
      );
      await tgAnswerCallbackQuery(env.TELEGRAM_BOT_TOKEN, cq.id, 'Update failed — try again');
    }
    return;
  }

  // 3. Handle Interactive Slash Commands
  const msg = update.message;
  if (!msg?.text) return;

  const rawText = msg.text.trim();
  if (!rawText.startsWith('/')) return;

  const parts = rawText.split(/\s+/);
  const cmd = parts[0].split('@')[0].toLowerCase();
  const rawParam = parts[1] ?? '';
  const arg = rawParam.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const chatId = msg.chat.id;

  // Support deep link /start widget or /start widget_NVDA
  if (cmd === '/start' && rawParam.toLowerCase().startsWith('widget')) {
    const deepArg = rawParam
      .slice(6)
      .replace(/^_+/, '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    await sendInteractiveWidgetToChat(
      env,
      store,
      metrics,
      liveQuotes,
      chatId,
      msg.chat.type,
      deepArg
    );
    return;
  }

  if (cmd === '/widget' || cmd === '/terminal' || cmd === '/w') {
    await sendInteractiveWidgetToChat(env, store, metrics, liveQuotes, chatId, msg.chat.type, arg);
    return;
  }

  if (cmd === '/start' || cmd === '/help') {
    const isPrivate = msg.chat.type === 'private';
    const help = [
      `<b>🔔 Between Bells Bot</b>`,
      `Empirical market-microstructure monitor measuring the Liquidity-of-Time Premium on Solana tokenized U.S. equities (powered by CoinGecko Pro + Jupiter).`,
      '',
      `<b>Commands:</b>`,
      `• <code>/widget</code> or <code>/widget NVDA</code> — Interactive in-chat live terminal (tap tabs/tickers in-place + launch Mini App)`,
      `• <code>/tape</code> — Live off-hours tape summary + PNG chart card`,
      `• <code>/check NVDA</code> — Ticker chart card, CEX vs. Solana DEX ±2% depth &amp; 24/7 RWA Perp OI`,
      `• <code>/split</code> — Widest xStocks vs. Backpack cross-issuer spreads &amp; depegs`,
      `• <code>/intraday</code> — Live Wall St spot vs. Solana DEX RWA basis`,
      `• <code>/rwa</code> — CoinGecko global tokenized stocks mcap &amp; issuer share`,
    ].join('\n');
    const kb: InlineKeyboard = [
      [
        isPrivate
          ? { text: '⚡ Open Live App', web_app: { url: getPublicOrigin(env) }, style: 'success' }
          : { text: 'Open Web Terminal →', url: getPublicOrigin(env) },
        { text: 'Join @betweenbells', url: getPublicChannelUrl(env) },
      ],
      [{ text: '📊 Launch In-Chat Terminal', callback_data: 'w:t', style: 'primary' }],
    ];
    await tgSendMessage(env.TELEGRAM_BOT_TOKEN, chatId, help, kb);
    return;
  }

  if (cmd === '/tape') {
    const sessions = await metrics.getAllSessionSummaries();
    const target = sessions.find((s) => s.status === 'live') ?? sessions[0];
    if (!target) {
      await tgSendMessage(env.TELEGRAM_BOT_TOKEN, chatId, 'No sessions archived yet.');
      return;
    }
    let rows = await store.getSessionStripRows(target.sessionId);
    if (rows.length === 0) rows = await metrics.recomputeSession(target.sessionId);

    const topMovers = [...rows]
      .sort((a, b) =>
        target.status === 'settled'
          ? (b.realizedTlpBps ?? -1) - (a.realizedTlpBps ?? -1)
          : Math.abs(b.primaryDriftBps ?? 0) - Math.abs(a.primaryDriftBps ?? 0)
      )
      .slice(0, 5);

    const lines = [
      `<b>📊 ${escHtml(target.label)} (${target.status.toUpperCase()})</b>`,
      `Volume: <code>${fmtUsd(target.aggregateVolumeUsd, true)}</code> · Peak Split: <code>${fmtBps(target.peakDispersionBps, false)}</code>`,
      '',
      ...topMovers.map((r) => {
        const stat =
          target.status === 'settled'
            ? `TLP ${fmtBps(r.realizedTlpBps, false)} (${r.verdict.replace(/_/g, ' ')})`
            : `Drift ${fmtBps(r.primaryDriftBps)}`;
        return `• <b>${escHtml(r.ticker)}:</b> <code>${stat}</code>${r.isIssuerDepeg ? ' ⚠️ DEPEG' : ''}`;
      }),
    ];

    const png = await renderSessionOgPng(target, rows);
    await tgSendPhoto(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      png,
      `between-bells-${target.sessionId}.png`,
      lines.join('\n'),
      [
        [
          {
            text: 'Open Full Tape →',
            url: `${getPublicOrigin(env)}/session/${encodeURIComponent(target.sessionId)}`,
          },
        ],
      ]
    );
    return;
  }

  if (cmd === '/check' || cmd === '/drift' || cmd === '/cex' || cmd === '/price') {
    if (!arg) {
      await tgSendMessage(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        'Usage: <code>/check NVDA</code> (tracked: NVDA, TSLA, META, AMZN, GOOGL, AAPL, INTC, MSTR, CRCL, COIN, HOOD, SPY, QQQ, GLD)'
      );
      return;
    }
    const inst = await store.getInstrument(arg);
    if (!inst) {
      await tgSendMessage(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        `Ticker <code>${escHtml(arg)}</code> is not in the tracked universe. Try: <code>NVDA, TSLA, META, AMZN, SPY, HOOD, MSTR, GLD</code>.`
      );
      return;
    }
    const sessions = await store.getSessions();
    const targetSession = sessions.find((s) => s.status === 'live') ?? sessions[0];
    if (!targetSession) return;

    const [dossier, intel] = await Promise.all([
      metrics.buildDossier(targetSession.session_id, arg),
      fetchTickerIntelligence(env, store, arg, null).catch(() => null),
    ]);
    if (!dossier) {
      await tgSendMessage(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        `Dossier unavailable for <code>${escHtml(arg)}</code>.`
      );
      return;
    }

    const r = dossier.stripRow;
    const lines = [
      `<b>🔎 ${escHtml(r.ticker)} — ${escHtml(r.name)}</b>`,
      `Session: <b>${escHtml(dossier.session.label)}</b> · Close: <code>${fmtUsd(r.refCloseUsd)}</code>`,
      '',
      ...r.issuers.map((iss) => {
        const meta = getIssuerMeta(iss.issuer);
        const rt = iss.jupiterDepth
          ? ` · Jup $10K ${iss.jupiterDepth.roundTrip10kBps.toFixed(0)} bps`
          : '';
        return `• <b>${escHtml(iss.tokenSymbol)} (${escHtml(meta.shortLabel)}):</b> <code>${fmtUsd(iss.latestPriceUsd)}</code> (<code>${fmtBps(iss.latestDriftBps)}</code>)${rt}`;
      }),
    ];

    if (intel?.cexVsDex.bestCexMarket) {
      lines.push(
        `• <b>Best 24/7 CEX (${escHtml(intel.cexVsDex.bestCexMarket)}):</b> <code>${fmtUsd(intel.cexVsDex.bestCexPriceUsd)}</code> (${intel.cexVsDex.bestCexSpreadBps?.toFixed(1) ?? '—'} bps spread · CEX ±2% <code>${fmtUsd(intel.cexVsDex.totalCexDepth2PctUsd, true)}</code> vs DEX <code>${fmtUsd(intel.cexVsDex.totalDexDepth2PctUsd, true)}</code>)`
      );
    }
    if (intel?.derivatives.equityPerp) {
      const p = intel.derivatives.equityPerp;
      lines.push(
        `• <b>24/7 ${escHtml(p.symbol)}-PERP:</b> OI <code>${fmtUsd(p.openInterestUsd, true)}</code> · Fund <code>${p.fundingRatePct !== null ? `${p.fundingRatePct >= 0 ? '+' : ''}${p.fundingRatePct.toFixed(4)}%` : '—'}</code>`
      );
    }
    if (intel?.solanaPools.poolCount) {
      lines.push(
        `• <b>Solana Ecosystem:</b> <code>${intel.solanaPools.poolCount} pools</code> · TVL <code>${fmtUsd(intel.solanaPools.totalTvlUsd, true)}</code>`
      );
    }

    const png = await renderDossierOgPng(dossier);
    const origin = getPublicOrigin(env);
    const dossierUrl = `${origin}/session/${encodeURIComponent(dossier.session.sessionId)}/${encodeURIComponent(r.ticker)}`;
    const nbUrl = `${origin}/api/v1/sessions/${encodeURIComponent(dossier.session.sessionId)}/tickers/${encodeURIComponent(r.ticker)}/notebook`;
    await tgSendPhoto(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      png,
      `between-bells-${r.ticker}.png`,
      lines.join('\n'),
      [
        [
          { text: `Open ${r.ticker} Dossier →`, url: dossierUrl },
          { text: 'Verify Math (.ipynb)', url: nbUrl },
        ],
      ]
    );
    return;
  }

  if (cmd === '/split' || cmd === '/depeg') {
    const sessions = await store.getSessions();
    const target = sessions.find((s) => s.status === 'live') ?? sessions[0];
    if (!target) return;
    let rows = await store.getSessionStripRows(target.session_id);
    if (rows.length === 0) rows = await metrics.recomputeSession(target.session_id);

    const dual = rows
      .filter((r) => r.isDualIssuer)
      .sort((a, b) => (b.peakDispersionBps ?? 0) - (a.peakDispersionBps ?? 0));

    const lines = [
      `<b>⚖️ Cross-Issuer Splits · ${escHtml(target.label)}</b>`,
      `xStocks (BackedFi) vs. Backpack Securities on Solana:`,
      '',
      ...dual.map((r) => {
        const live = r.liveDispersionBps !== null ? `now ${Math.round(r.liveDispersionBps)}` : '';
        const peak =
          r.peakDispersionBps !== null ? `peak ${Math.round(r.peakDispersionBps)} bps` : '—';
        return `• <b>${escHtml(r.ticker)}:</b> <code>${peak}</code>${live ? ` (${live})` : ''}${r.isIssuerDepeg ? ' ⚠️ DEPEG' : ''}`;
      }),
    ];
    await tgSendMessage(env.TELEGRAM_BOT_TOKEN, chatId, lines.join('\n'), [
      [
        {
          text: 'Inspect Live Tape →',
          url: `${getPublicOrigin(env)}/session/${encodeURIComponent(target.session_id)}`,
        },
      ],
    ]);
    return;
  }

  if (cmd === '/intraday' || cmd === '/basis') {
    const data = await metrics.buildIntradayBasis(liveQuotes);
    const top = [...data.rows]
      .sort((a, b) => Math.abs(b.primaryBasisBps ?? 0) - Math.abs(a.primaryBasisBps ?? 0))
      .slice(0, 8);
    const lines = [
      `<b>🟢 Intraday RWA Basis (${escHtml(data.regime)})</b>`,
      `Solana DEX vs. Wall St 5m spot &amp; Jupiter $10K RT:`,
      '',
      ...top.map((r) => {
        const rt = r.issuers[0]?.roundTrip10kBps;
        return `• <b>${escHtml(r.ticker)}:</b> Wall St <code>${fmtUsd(r.wallStPriceUsd)}</code> · Sol <code>${fmtUsd(r.issuers[0]?.priceUsd)}</code> · Basis <code>${fmtBps(r.primaryBasisBps)}</code>${rt !== null && rt !== undefined ? ` · RT ${rt.toFixed(0)}bps` : ''}`;
      }),
    ];
    await tgSendMessage(env.TELEGRAM_BOT_TOKEN, chatId, lines.join('\n'), [
      [{ text: 'Open Intraday Basis →', url: getPublicOrigin(env) }],
    ]);
    return;
  }

  if (cmd === '/rwa') {
    const instruments = await store.getInstruments();
    const tracked = new Set(instruments.map((i) => i.ticker.toUpperCase()));
    const eco = await fetchRwaEcosystem(env, tracked);
    const lines = [
      `<b>🌐 CoinGecko Tokenized Stocks &amp; RWA Macro</b>`,
      `• <b>Tokenized Stocks Mcap:</b> <code>${fmtUsd(eco.totalTokenizedStocksMcapUsd, true)}</code> (${eco.totalTokenizedStocksChange24hPct !== null ? `${eco.totalTokenizedStocksChange24hPct >= 0 ? '+' : ''}${eco.totalTokenizedStocksChange24hPct.toFixed(1)}%` : '—'})`,
      `• <b>Global 24h Volume:</b> <code>${fmtUsd(eco.totalTokenizedStocksVol24hUsd, true)}</code>`,
      `• <b>Indexed RWAs:</b> <code>${eco.totalRwaAssetsTracked.toLocaleString()}</code> across <code>${eco.totalRwaIssuersCount}</code> issuers`,
      '',
      `<b>Issuer Volume Share:</b>`,
      ...eco.issuers.map(
        (i) =>
          `• ${escHtml(i.name)}: <code>${fmtUsd(i.volume24hUsd, true)}</code> (${i.volumeSharePct}%)${i.trackedInBetweenBells ? ' ✓' : ''}`
      ),
      '',
      `<b>Top 24/7 RWA Perpetuals:</b>`,
      ...eco.rwaPerpLeaders
        .slice(0, 4)
        .map(
          (p) =>
            `• <b>${escHtml(p.symbol)}-PERP:</b> OI <code>${fmtUsd(p.openInterestUsd, true)}</code> · Fund <code>${p.fundingRatePct !== null ? `${p.fundingRatePct >= 0 ? '+' : ''}${p.fundingRatePct.toFixed(4)}%` : '—'}</code>`
        ),
    ];
    await tgSendMessage(env.TELEGRAM_BOT_TOKEN, chatId, lines.join('\n'), [
      [{ text: 'Explore Between Bells →', url: getPublicOrigin(env) }],
    ]);
  }
}
