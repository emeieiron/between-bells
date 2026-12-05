import { computeDriftBps, matchG1TrackedPool } from '@between-bells/analytics';
import type { SseEvent, SwapPrint } from '@between-bells/shared';
import WebSocket from 'ws';
import type { ServerConfig } from '../config.js';
import type { BetweenBellsDb, DbPool } from '../db/database.js';

export interface LiveQuote {
  poolAddress: string;
  ticker: string;
  issuer: string;
  priceUsd: number;
  reserveUsd: number | null;
  ts: number;
}

export interface WsIngestorCallbacks {
  onEvent: (event: SseEvent) => void;
  onReconnect?: (disconnectedAtTs: number) => void;
  getRefCloseUsd: (ticker: string) => number | null;
}

export class CoinGeckoWsIngestor {
  private readonly config: ServerConfig;
  private readonly db: BetweenBellsDb;
  private readonly callbacks: WsIngestorCallbacks;

  private ws: WebSocket | null = null;
  private running = false;
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private watchdogTimer: NodeJS.Timeout | null = null;

  private poolsByAddr = new Map<string, DbPool>();
  private poolsByMint = new Map<string, DbPool>();
  public readonly liveQuotes = new Map<string, LiveQuote>();

  public connected = false;
  public lastMessageTs: number | null = null;
  private lastDisconnectedAtTs: number | null = null;

  constructor(config: ServerConfig, db: BetweenBellsDb, callbacks: WsIngestorCallbacks) {
    this.config = config;
    this.db = db;
    this.callbacks = callbacks;
  }

  public getStatus() {
    return {
      enabled: this.config.enableWs,
      connected: this.connected,
      lastMessageTs: this.lastMessageTs,
      subscribedPools: this.poolsByAddr.size,
      subscribedTokens: this.poolsByMint.size,
    };
  }

  public start(pools: DbPool[]): void {
    this.poolsByAddr.clear();
    this.poolsByMint.clear();
    for (const p of pools) {
      this.poolsByAddr.set(p.pool_address, p);
      this.poolsByMint.set(p.mint_address, p);
    }

    if (!this.config.enableWs) {
      console.warn(
        '[ws] WebSocket ingestor disabled by configuration (ENABLE_WS=false or demo tier)'
      );
      return;
    }
    if (!this.config.coingeckoApiKey) {
      console.warn('[ws] Skipping WebSocket ingestor: COINGECKO_PRO_API_KEY missing');
      return;
    }

    this.running = true;
    this.connect();
  }

  public stop(): void {
    this.running = false;
    this.connected = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {}
      this.ws = null;
    }
  }

  private connect(): void {
    if (!this.running) return;
    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.terminate();
      } catch {}
      this.ws = null;
    }

    const ws = new WebSocket(this.config.coingeckoWsUrl, {
      headers: {
        'x-cg-pro-api-key': this.config.coingeckoApiKey,
      },
    });
    this.ws = ws;

    let lastFrameMs = Date.now();
    if (this.watchdogTimer) clearInterval(this.watchdogTimer);
    this.watchdogTimer = setInterval(() => {
      if (!this.running) return;
      if (Date.now() - lastFrameMs > 35_000) {
        console.warn('[ws] Silent for >35s; forcing reconnect');
        this.connected = false;
        try {
          ws.terminate();
        } catch {}
      }
    }, 10_000);

    ws.on('open', () => {
      lastFrameMs = Date.now();
      this.connected = true;
      const wasDisconnectedAt = this.lastDisconnectedAtTs;
      this.reconnectAttempt = 0;
      console.log(
        `[ws] Connected to CoinGecko stream; subscribing to ${this.poolsByAddr.size} pools & ${this.poolsByMint.size} tokens`
      );
      ws.send(
        JSON.stringify({
          command: 'subscribe',
          identifier: JSON.stringify({ channel: 'OnchainTrade' }),
        })
      );
      ws.send(
        JSON.stringify({
          command: 'subscribe',
          identifier: JSON.stringify({ channel: 'OnchainSimpleTokenPrice' }),
        })
      );

      if (wasDisconnectedAt !== null && this.callbacks.onReconnect) {
        this.lastDisconnectedAtTs = null;
        this.callbacks.onReconnect(wasDisconnectedAt);
      }
    });

    ws.on('ping', () => {
      lastFrameMs = Date.now();
    });

    ws.on('pong', () => {
      lastFrameMs = Date.now();
    });

    ws.on('message', (buf) => {
      lastFrameMs = Date.now();
      this.lastMessageTs = Math.floor(lastFrameMs / 1000);
      this.handleRawMessage(buf.toString('utf8'));
    });

    ws.on('error', (err) => {
      console.error('[ws] Socket error:', err.message);
      this.db.recordTelemetry('ws', 0, 0, 1);
    });

    ws.on('close', (code, reason) => {
      this.connected = false;
      if (this.watchdogTimer) {
        clearInterval(this.watchdogTimer);
        this.watchdogTimer = null;
      }
      if (!this.running) return;
      if (this.lastDisconnectedAtTs === null) {
        this.lastDisconnectedAtTs = Math.floor(Date.now() / 1000);
      }
      const baseDelay = Math.min(30_000, 1000 * 2 ** this.reconnectAttempt);
      const jitter = Math.floor(Math.random() * 500);
      const delay = baseDelay + jitter;
      this.reconnectAttempt += 1;
      console.warn(
        `[ws] Closed (code=${code}, reason=${reason.toString() || 'none'}). Reconnecting in ${delay}ms...`
      );
      this.reconnectTimer = setTimeout(() => this.connect(), delay);
    });
  }

  private handleRawMessage(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    if (msg.type === 'confirm_subscription' && typeof msg.identifier === 'string') {
      try {
        const idObj = JSON.parse(msg.identifier) as { channel?: string };
        if (idObj.channel === 'OnchainTrade') {
          const poolIds = [...this.poolsByAddr.keys()].map((addr) => `solana:${addr}`);
          this.ws?.send(
            JSON.stringify({
              command: 'message',
              identifier: msg.identifier,
              data: JSON.stringify({
                'network_id:pool_addresses': poolIds,
                action: 'set_pools',
              }),
            })
          );
        } else if (idObj.channel === 'OnchainSimpleTokenPrice') {
          const tokenIds = [...this.poolsByMint.keys()].map((mint) => `solana:${mint}`);
          this.ws?.send(
            JSON.stringify({
              command: 'message',
              identifier: msg.identifier,
              data: JSON.stringify({
                'network_id:token_addresses': tokenIds,
                action: 'set_tokens',
              }),
            })
          );
        }
      } catch {}
      return;
    }

    if (msg.type === 'ping' || msg.type === 'welcome' || msg.code === 3000 || msg.code === 2000) {
      return;
    }

    // Channel G2: OnchainTrade
    // Verified live payload: { bn, c:"G2", n:"solana", pa, pc, pu, t (ms!), to, toq, tx, txf, ty ("b"|"s"), vo }
    if (msg.c === 'G2' && typeof msg.pa === 'string') {
      this.db.recordTelemetry('ws', 1, 0.1, 0);
      const pool = this.poolsByAddr.get(msg.pa);
      if (!pool) return;

      const priceUsd = Number(msg.pu);
      const volumeUsd = Number(msg.vo);
      const rawT = Number(msg.t);
      if (!Number.isFinite(priceUsd) || priceUsd <= 0 || !Number.isFinite(volumeUsd)) return;

      const ts = Number.isFinite(rawT)
        ? rawT > 1e12
          ? Math.floor(rawT / 1000)
          : Math.floor(rawT)
        : Math.floor(Date.now() / 1000);
      const side: 'buy' | 'sell' = msg.ty === 's' || msg.ty === 'sell' ? 'sell' : 'buy';
      const refClose = this.callbacks.getRefCloseUsd(pool.ticker);
      const driftBps = refClose
        ? Math.round(computeDriftBps(priceUsd, refClose) * 100) / 100
        : null;

      const print: SwapPrint = {
        txHash:
          typeof msg.tx === 'string'
            ? msg.tx
            : `ws-${ts}-${Math.random().toString(36).slice(2, 8)}`,
        poolAddress: pool.pool_address,
        ticker: pool.ticker,
        issuer: pool.issuer,
        tokenSymbol: pool.token_symbol,
        ts,
        side,
        priceUsd,
        volumeUsd,
        tokenAmount: Number.isFinite(Number(msg.to)) ? Number(msg.to) : null,
        makerAddress: typeof msg.txf === 'string' ? msg.txf : null,
        driftBps,
        source: 'ws',
      };

      const inserted = this.db.insertSwapPrint(print);
      const existing = this.liveQuotes.get(pool.pool_address);
      this.liveQuotes.set(pool.pool_address, {
        poolAddress: pool.pool_address,
        ticker: pool.ticker,
        issuer: pool.issuer,
        priceUsd,
        reserveUsd: existing?.reserveUsd ?? null,
        ts,
      });

      if (inserted) {
        this.callbacks.onEvent({ type: 'swap_print', print });
      }
      this.callbacks.onEvent({
        type: 'price_tick',
        poolAddress: pool.pool_address,
        ticker: pool.ticker,
        issuer: pool.issuer,
        priceUsd,
        driftBps,
        reserveUsd: existing?.reserveUsd ?? null,
        ts,
      });
      return;
    }

    // Channel G1: OnchainSimpleTokenPrice
    // Verified live payload: { c:"G1", m, n:"solana", p, pa, pp, r, t (sec!), ta, tr, v }
    // Note: G1 `msg.r` is token-wide aggregate liquidity across all pools, NOT single-pool TVL,
    // so never overwrite pool reserveUsd from G1 (authoritative pool TVL comes from /pools/multi).
    if (msg.c === 'G1' && typeof msg.ta === 'string') {
      this.db.recordTelemetry('ws', 1, 0.1, 0);
      // Only accept G1 ticks whose pool address strictly matches one of our tracked pools
      const pool = matchG1TrackedPool(this.poolsByAddr, msg.pa);
      if (!pool) return;

      const priceUsd = Number(msg.p);
      const rawT = Number(msg.t);
      const ts = Number.isFinite(rawT)
        ? rawT > 1e12
          ? Math.floor(rawT / 1000)
          : Math.floor(rawT)
        : Math.floor(Date.now() / 1000);

      if (!Number.isFinite(priceUsd) || priceUsd <= 0) return;

      const existing = this.liveQuotes.get(pool.pool_address);
      this.liveQuotes.set(pool.pool_address, {
        poolAddress: pool.pool_address,
        ticker: pool.ticker,
        issuer: pool.issuer,
        priceUsd,
        reserveUsd: existing?.reserveUsd ?? null,
        ts,
      });

      const refClose = this.callbacks.getRefCloseUsd(pool.ticker);
      const driftBps = refClose
        ? Math.round(computeDriftBps(priceUsd, refClose) * 100) / 100
        : null;
      this.callbacks.onEvent({
        type: 'price_tick',
        poolAddress: pool.pool_address,
        ticker: pool.ticker,
        issuer: pool.issuer,
        priceUsd,
        driftBps,
        reserveUsd: existing?.reserveUsd ?? null,
        ts,
      });
    }
  }
}
