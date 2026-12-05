import type { TickerIntelligenceResponse } from '@between-bells/shared';
import { describe, expect, it } from 'vitest';
import {
  applyRefPriceToIntelligence,
  buildCanonicalCacheUrl,
  evaluateApiAccess,
  isAllowedOrigin,
  isPublicApiPath,
} from '../src/api-security.js';

describe('Worker API domain-lock & cache-key security', () => {
  it('exempts status, OG cards, RSS, Telegram webhooks, and .ipynb links while protecting UI JSON/SSE routes', () => {
    expect(isPublicApiPath('/api/v1/status')).toBe(true);
    expect(isPublicApiPath('/api/v1/rss.xml')).toBe(true);
    expect(isPublicApiPath('/api/v1/og/home.png')).toBe(true);
    expect(isPublicApiPath('/api/v1/og/session/2026-12-03/NVDA.png')).toBe(true);
    expect(isPublicApiPath('/api/v1/telegram/webhook')).toBe(true);
    expect(isPublicApiPath('/api/v1/sessions/2026-12-03/tickers/NVDA/notebook')).toBe(true);

    expect(isPublicApiPath('/api/v1/sessions')).toBe(false);
    expect(isPublicApiPath('/api/v1/sessions/2026-12-03/strip')).toBe(false);
    expect(isPublicApiPath('/api/v1/sessions/2026-12-03/tickers/NVDA')).toBe(false);
    expect(isPublicApiPath('/api/v1/tickers/NVDA/intelligence')).toBe(false);
    expect(isPublicApiPath('/api/v1/rwa/ecosystem')).toBe(false);
    expect(isPublicApiPath('/api/v1/intraday')).toBe(false);
    expect(isPublicApiPath('/api/v1/prints/recent')).toBe(false);
    expect(isPublicApiPath('/api/v1/stream')).toBe(false);
  });

  it('blocks bare curl/non-browser hits and cross-origin browser requests with 403', () => {
    // Bare curl (no Origin, no Sec-Fetch-Site, no Referer)
    const bareCurl = new Request('https://betweenbells.online/api/v1/sessions');
    expect(evaluateApiAccess(bareCurl).allowed).toBe(false);

    // Cross-site browser fetch
    const crossOrigin = new Request('https://betweenbells.online/api/v1/sessions', {
      headers: {
        Origin: 'https://evil.example',
        'Sec-Fetch-Site': 'cross-site',
        'Sec-Fetch-Mode': 'cors',
      },
    });
    expect(evaluateApiAccess(crossOrigin).allowed).toBe(false);

    // Localhost Origin hitting production is blocked
    const localhostToProd = new Request('https://betweenbells.online/api/v1/stream', {
      headers: {
        Origin: 'http://localhost:5173',
        'Sec-Fetch-Site': 'cross-site',
      },
    });
    expect(evaluateApiAccess(localhostToProd).allowed).toBe(false);

    // Direct address-bar tab navigation (Sec-Fetch-Site: none or Sec-Fetch-Mode: navigate)
    const directNav = new Request('https://betweenbells.online/api/v1/sessions', {
      headers: {
        'Sec-Fetch-Site': 'none',
        'Sec-Fetch-Mode': 'navigate',
      },
    });
    expect(evaluateApiAccess(directNav).allowed).toBe(false);

    const sameOriginNav = new Request('https://betweenbells.online/api/v1/sessions', {
      headers: {
        'Sec-Fetch-Site': 'same-origin',
        'Sec-Fetch-Mode': 'navigate',
        Referer: 'https://betweenbells.online/',
      },
    });
    expect(evaluateApiAccess(sameOriginNav).allowed).toBe(false);

    // Disallowed preflight
    const badPreflight = new Request('https://betweenbells.online/api/v1/sessions', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example' },
    });
    expect(evaluateApiAccess(badPreflight).allowed).toBe(false);
  });

  it('allows same-origin browser fetch/EventSource requests from betweenbells.online and local dev when served on localhost', () => {
    const appFetch = new Request('https://betweenbells.online/api/v1/sessions', {
      headers: {
        'Sec-Fetch-Site': 'same-origin',
        'Sec-Fetch-Mode': 'cors',
        Referer: 'https://betweenbells.online/',
      },
    });
    expect(evaluateApiAccess(appFetch)).toMatchObject({ allowed: true, corsOrigin: null });

    const appSse = new Request('https://betweenbells.online/api/v1/stream', {
      headers: {
        'Sec-Fetch-Site': 'same-origin',
        'Sec-Fetch-Mode': 'cors',
        Referer: 'https://betweenbells.online/session/2026-12-03/NVDA',
      },
    });
    expect(evaluateApiAccess(appSse).allowed).toBe(true);

    // Older browser fallback (no Sec-Fetch-Site, valid same-origin Referer)
    const legacyBrowser = new Request('https://betweenbells.online/api/v1/intraday', {
      headers: { Referer: 'https://betweenbells.online/' },
    });
    expect(evaluateApiAccess(legacyBrowser).allowed).toBe(true);

    // Local wrangler dev allows localhost Vite origin
    expect(
      isAllowedOrigin('http://localhost:5173', new URL('http://127.0.0.1:8787/api/v1/sessions'))
    ).toBe(true);
    const localFetch = new Request('http://127.0.0.1:8787/api/v1/sessions', {
      headers: { Origin: 'http://localhost:5173' },
    });
    expect(evaluateApiAccess(localFetch)).toMatchObject({
      allowed: true,
      corsOrigin: 'http://localhost:5173',
    });
  });

  it('canonicalizes edge cache keys and applies refPrice without cache busting', () => {
    expect(
      buildCanonicalCacheUrl(
        'https://betweenbells.online/api/v1/tickers/NVDA/intelligence?refPrice=150.57&cb=99999'
      )
    ).toBe('https://betweenbells.online/api/v1/tickers/NVDA/intelligence');

    expect(
      buildCanonicalCacheUrl(
        'https://betweenbells.online/api/v1/sessions/2026-12-03/tickers/NVDA?junk=1&minUsd=2500&issuer=xstocks',
        { minUsd: '2500', issuer: 'xstocks' }
      )
    ).toBe(
      'https://betweenbells.online/api/v1/sessions/2026-12-03/tickers/NVDA?issuer=xstocks&minUsd=2500'
    );

    const baseIntel: TickerIntelligenceResponse = {
      ticker: 'NVDA',
      asOfTs: 1_796_300_000,
      refPriceUsd: null,
      cexVsDex: {
        cexCount: 1,
        dexCount: 1,
        bestCexPriceUsd: 151.5,
        bestCexName: 'Kraken',
        bestDexPriceUsd: 150.0,
        cexVsDexBasisBps: -99,
        bestCexSpreadBps: 5,
        bestDexSpreadBps: 30,
        totalCexDepth2PctUsd: 200_000,
        totalDexDepth2PctUsd: 40_000,
        venues: [
          {
            marketId: 'kraken',
            marketName: 'Kraken',
            marketType: 'cex',
            issuer: 'xstocks',
            tokenSymbol: 'NVDAx',
            pair: 'NVDAx/USD',
            priceUsd: 151.5,
            basisVsRefBps: null,
            spreadBps: 5,
            volume24hUsd: 500_000,
            depthUp2PctUsd: 100_000,
            depthDown2PctUsd: 100_000,
            trustScore: 'green',
            tradeUrl: null,
          },
        ],
      },
      multiPools: [],
      topTraders: [],
      holders: [],
      rwaPerp: null,
      cryptoPerps: [],
    };

    const withRef = applyRefPriceToIntelligence(baseIntel, 150.0);
    expect(withRef.refPriceUsd).toBe(150.0);
    expect(withRef.cexVsDex.venues[0]?.basisVsRefBps).toBe(100);
  });
});
