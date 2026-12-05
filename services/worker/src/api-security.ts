import { computeDriftBps, round } from '@between-bells/analytics';
import type { TickerIntelligenceResponse } from '@between-bells/shared';

const DEFAULT_PUBLIC_ORIGIN = 'https://betweenbells.online';

export interface ApiAccessDecision {
  allowed: boolean;
  corsOrigin: string | null;
  reason: string;
}

function normalizeOrigin(raw: string | undefined): string {
  const candidate = (raw?.trim() || DEFAULT_PUBLIC_ORIGIN).replace(/\/+$/, '');
  try {
    return new URL(candidate).origin;
  } catch {
    return DEFAULT_PUBLIC_ORIGIN;
  }
}

function isLocalhostHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

export function isAllowedOrigin(
  candidateOrigin: string,
  requestUrl: URL,
  envPublicOrigin?: string
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(candidateOrigin);
  } catch {
    return false;
  }

  const canonicalOrigin = normalizeOrigin(envPublicOrigin);
  if (parsed.origin === canonicalOrigin) {
    return true;
  }

  // Allow localhost origins ONLY when the Worker itself is being served locally (wrangler dev / local tests)
  if (isLocalhostHost(requestUrl.hostname) && isLocalhostHost(parsed.hostname)) {
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  }

  return false;
}

/**
 * Endpoints intentionally accessible to external callers (health checks, social link preview crawlers,
 * RSS readers, Telegram bot webhooks, and direct .ipynb notebook links shared in Telegram).
 */
export function isPublicApiPath(pathname: string): boolean {
  if (pathname === '/api/v1/status') return true;
  if (pathname === '/api/v1/rss.xml') return true;
  if (pathname.startsWith('/api/v1/og/')) return true;
  if (pathname.startsWith('/api/v1/telegram/')) return true;
  if (/^\/api\/v1\/sessions\/[^/]+\/tickers\/[^/]+\/notebook$/.test(pathname)) return true;
  return false;
}

/**
 * Enforces same-origin browser access on internal UI JSON/SSE endpoints:
 * - Blocks cross-origin browser requests (`Origin` mismatch or `Sec-Fetch-Site: cross-site`)
 * - Blocks bare non-browser requests (`curl`/scripts with neither `Sec-Fetch-Site: same-origin` nor same-origin `Referer`)
 * - Blocks direct top-level browser tab navigation to JSON endpoints (`Sec-Fetch-Mode: navigate`)
 */
export function evaluateApiAccess(request: Request, envPublicOrigin?: string): ApiAccessDecision {
  const reqUrl = new URL(request.url);
  const originHeader = request.headers.get('origin');
  const refererHeader = request.headers.get('referer');
  const secFetchSite = request.headers.get('sec-fetch-site')?.toLowerCase() ?? null;
  const secFetchMode = request.headers.get('sec-fetch-mode')?.toLowerCase() ?? null;

  const originAllowed =
    originHeader !== null && isAllowedOrigin(originHeader, reqUrl, envPublicOrigin);

  // If an Origin header is supplied, it MUST strictly match our allowed origin
  if (originHeader !== null && !originAllowed) {
    return { allowed: false, corsOrigin: null, reason: 'disallowed_origin' };
  }

  // Handle CORS preflight strictly for our allowed origin only
  if (request.method === 'OPTIONS') {
    return originAllowed
      ? { allowed: true, corsOrigin: originHeader, reason: 'preflight_ok' }
      : { allowed: false, corsOrigin: null, reason: 'preflight_disallowed' };
  }

  // Validate Referer whenever present
  let refererAllowed = false;
  if (refererHeader !== null) {
    try {
      const refOrigin = new URL(refererHeader).origin;
      refererAllowed = isAllowedOrigin(refOrigin, reqUrl, envPublicOrigin);
      if (!refererAllowed) {
        return { allowed: false, corsOrigin: null, reason: 'disallowed_referer' };
      }
    } catch {
      return { allowed: false, corsOrigin: null, reason: 'invalid_referer' };
    }
  }

  // Modern browsers always send Sec-Fetch-Site on fetch() and EventSource requests
  if (secFetchSite !== null) {
    if (secFetchSite !== 'same-origin') {
      return { allowed: false, corsOrigin: null, reason: `disallowed_fetch_site:${secFetchSite}` };
    }
    if (secFetchMode === 'navigate') {
      return { allowed: false, corsOrigin: null, reason: 'disallowed_navigate_mode' };
    }
    return {
      allowed: true,
      corsOrigin: originAllowed ? originHeader : null,
      reason: 'same_origin_fetch_metadata',
    };
  }

  // Fallback for older browsers without Fetch Metadata headers: require matching Origin or Referer
  if (originAllowed || refererAllowed) {
    return {
      allowed: true,
      corsOrigin: originAllowed ? originHeader : null,
      reason: originAllowed ? 'same_origin_header' : 'same_origin_referer',
    };
  }

  // Bare headerless request (e.g. curl/script) on an internal UI endpoint -> 403
  return { allowed: false, corsOrigin: null, reason: 'missing_same_origin_proof' };
}

/**
 * Builds a canonical cache key URL with ONLY explicitly allowlisted query parameters sorted
 * deterministically so arbitrary query strings cannot bust Cloudflare edge caches.
 */
export function buildCanonicalCacheUrl(
  requestUrl: string,
  allowedParams: Record<string, string | undefined> = {}
): string {
  const parsed = new URL(requestUrl);
  const canonical = new URL(parsed.pathname, parsed.origin);
  const entries = Object.entries(allowedParams)
    .filter(([, v]) => v !== undefined && v !== '')
    .sort(([a], [b]) => a.localeCompare(b));
  for (const [k, v] of entries) {
    canonical.searchParams.set(k, v as string);
  }
  return canonical.toString();
}

/**
 * Recomputes venue basisVsRefBps locally against the caller's session reference close so
 * `/api/v1/tickers/:ticker/intelligence` can share one 3-minute edge cache per ticker
 * regardless of the `?refPrice=` query parameter.
 */
export function applyRefPriceToIntelligence(
  intel: TickerIntelligenceResponse,
  refPriceUsd: number | null
): TickerIntelligenceResponse {
  if (refPriceUsd === intel.refPriceUsd) return intel;
  return {
    ...intel,
    refPriceUsd,
    cexVsDex: {
      ...intel.cexVsDex,
      venues: intel.cexVsDex.venues.map((v) => ({
        ...v,
        basisVsRefBps:
          refPriceUsd && refPriceUsd > 0
            ? round(computeDriftBps(v.priceUsd, refPriceUsd), 1)
            : null,
      })),
    },
  };
}
