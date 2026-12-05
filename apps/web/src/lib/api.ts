import type {
  DossierResponse,
  IntradayBasisResponse,
  RwaEcosystemResponse,
  SessionSummary,
  SseEvent,
  StatusResponse,
  StripRow,
  TermStructureBucket,
  TickerHistoryResponse,
  TickerIntelligenceResponse,
} from '@between-bells/shared';

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} loading ${url}`);
  }
  return (await res.json()) as T;
}

export const api = {
  getStatus: () => fetchJson<StatusResponse>('/api/v1/status'),
  getSessions: () => fetchJson<{ sessions: SessionSummary[] }>('/api/v1/sessions'),
  getTermStructure: () => fetchJson<{ buckets: TermStructureBucket[] }>('/api/v1/term-structure'),
  getIntradayBasis: () => fetchJson<IntradayBasisResponse>('/api/v1/intraday'),
  getRwaEcosystem: () => fetchJson<RwaEcosystemResponse>('/api/v1/rwa/ecosystem'),
  getTickerHistory: (ticker: string) =>
    fetchJson<TickerHistoryResponse>(`/api/v1/tickers/${encodeURIComponent(ticker)}/history`),
  getTickerIntelligence: (ticker: string, refPriceUsd?: number | null) => {
    const qs =
      refPriceUsd && refPriceUsd > 0
        ? `?refPrice=${encodeURIComponent(refPriceUsd.toFixed(4))}`
        : '';
    return fetchJson<TickerIntelligenceResponse>(
      `/api/v1/tickers/${encodeURIComponent(ticker)}/intelligence${qs}`
    );
  },
  getSessionStrip: (sessionId: string) =>
    fetchJson<{ session: SessionSummary; rows: StripRow[] }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/strip`
    ),
  getTickerDossier: (
    sessionId: string,
    ticker: string,
    opts?: { issuer?: string; minUsd?: number }
  ) => {
    const qs = new URLSearchParams();
    if (opts?.issuer) qs.set('issuer', opts.issuer);
    if (opts?.minUsd) qs.set('minUsd', String(opts.minUsd));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return fetchJson<DossierResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/tickers/${encodeURIComponent(ticker)}${suffix}`
    );
  },
  getNotebookUrl: (sessionId: string, ticker: string) =>
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/tickers/${encodeURIComponent(ticker)}/notebook`,
};

export function subscribeLiveStream(onEvent: (ev: SseEvent) => void): () => void {
  const es = new EventSource('/api/v1/stream');

  const handle = (e: MessageEvent) => {
    try {
      const parsed = JSON.parse(e.data) as SseEvent;
      onEvent(parsed);
    } catch {}
  };

  es.addEventListener('heartbeat', handle);
  es.addEventListener('swap_print', handle);
  es.addEventListener('price_tick', handle);
  es.addEventListener('pool_stats', handle);
  es.addEventListener('ohlcv_tick', handle);

  return () => {
    es.close();
  };
}
