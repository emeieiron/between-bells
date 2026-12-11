import type { SessionSummary } from '@between-bells/shared';
import type { DbEditorialDigest } from './d1-store.js';

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildRssFeedXml(params: {
  origin: string;
  digests: DbEditorialDigest[];
  settledSessions: SessionSummary[];
}): string {
  const { origin, digests, settledSessions } = params;
  const cleanOrigin = origin.replace(/\/+$/, '');

  // Merge persisted digests with settled sessions fallback so RSS is always populated
  const byId = new Map<string, DbEditorialDigest>();
  for (const s of settledSessions) {
    if (!s.editorialHeadline) continue;
    const id = `settlement-${s.sessionId}`;
    byId.set(id, {
      digest_id: id,
      kind: 'opening_settlement',
      session_id: s.sessionId,
      title: `${s.label} — ${s.editorialHeadline}`,
      summary:
        s.editorialSummary ??
        `${s.tickerCount} tickers settled across ${s.durationHours}h closure.`,
      link_path: `/session/${encodeURIComponent(s.sessionId)}`,
      pub_ts: s.openTs + 300,
    });
  }
  for (const d of digests) {
    byId.set(d.digest_id, d);
  }

  const items = [...byId.values()].sort((a, b) => b.pub_ts - a.pub_ts).slice(0, 40);
  const lastBuild = items[0]
    ? new Date(items[0].pub_ts * 1000).toUTCString()
    : new Date().toUTCString();

  const itemsXml = items
    .map((item) => {
      const link = `${cleanOrigin}${item.link_path}`;
      const pubDate = new Date(item.pub_ts * 1000).toUTCString();
      const category =
        item.kind === 'sunday_pre_futures'
          ? 'Sunday Pre-Futures Brief'
          : '09:35 ET Opening Settlement';
      return [
        `    <item>`,
        `      <title>${escapeXml(item.title)}</title>`,
        `      <link>${escapeXml(link)}</link>`,
        `      <guid isPermaLink="false">${escapeXml(item.digest_id)}</guid>`,
        `      <pubDate>${escapeXml(pubDate)}</pubDate>`,
        `      <category>${escapeXml(category)}</category>`,
        `      <description>${escapeXml(`${item.summary} Powered by CoinGecko API; on-chain data by GeckoTerminal.`)}</description>`,
        `    </item>`,
      ].join('\n');
    })
    .join('\n');

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">`,
    `  <channel>`,
    `    <title>Between Bells — Solana Tokenized Equities Dispatches</title>`,
    `    <link>${escapeXml(cleanOrigin)}</link>`,
    `    <atom:link href="${escapeXml(cleanOrigin)}/rss.xml" rel="self" type="application/rss+xml" />`,
    `    <description>Automated 09:35 ET NYSE Opening Settlement briefs and Sunday 18:00 ET Pre-Futures Open dispatches measuring the Liquidity-of-Time Premium (TLP) on Solana tokenized U.S. equities. Powered by CoinGecko API (https://www.coingecko.com/en/api); on-chain data by GeckoTerminal.</description>`,
    `    <language>en-us</language>`,
    `    <lastBuildDate>${escapeXml(lastBuild)}</lastBuildDate>`,
    itemsXml,
    `  </channel>`,
    `</rss>`,
  ].join('\n');
}
