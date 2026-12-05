import { DurableObject } from 'cloudflare:workers';
import { computeDriftBps, matchG1TrackedPool } from '@between-bells/analytics';
import {
  getMarketClockState,
  type PoolWindowStats,
  type SseEvent,
  type SwapPrint,
} from '@between-bells/shared';
import { D1Store, type DbPool } from './d1-store.js';
import type { LiveQuoteSnapshot } from './metrics-service.js';

type WorkerEnv = Env & { COINGECKO_PRO_API_KEY: string };

const MAX_SSE_CLIENTS = 250;
const MAX_PRINT_BUFFER = 2000;
const SILENCE_WATCHDOG_MS = 35_000;

/**
 * Hardened On-Demand Live Stream Durable Object:
 * - Opens a single upstream CoinGecko WebSocket ONLY while >= 1 browser SSE viewer is connected.
 * - Enforces SSE viewer cap + writer.desiredSize backpressure protection (prevents slow-client OOM).
 * - Exponential backoff + jitter on all upstream WS failure paths + 35s silent-socket watchdog.
 * - Re-checks viewer count after D1 flushes in alarm() (no TOCTOU race) and re-queues prints on D1 error.
 * - Refreshes session reference closes across 16:00 ET / 09:30 ET rollovers and emits wsConnected in heartbeats.
 */
export class LiveTapeDO extends DurableObject<WorkerEnv> {
  private readonly clients = new Map<string, WritableStreamDefaultWriter<Uint8Array>>();
  private readonly clientIps = new Map<string, string>();
  private readonly clientsPerIp = new Map<string, number>();
  private readonly encoder = new TextEncoder();

  private upstreamWs: WebSocket | null = null;
  private upstreamConnected = false;
  private lastMessageTs: number | null = null;
  private lastFrameMs = 0;
  private connecting = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  private poolsByAddr = new Map<string, DbPool>();
  private poolsByMint = new Map<string, DbPool>();
  private refCloseByTicker = new Map<string, number>();
  private loadedSessionId: string | null = null;
  private liveQuotes = new Map<string, LiveQuoteSnapshot>();
  private livePoolStats = new Map<
    string,
    {
      poolAddress: string;
      ticker: string;
      issuer: string;
      ts: number;
      m5: PoolWindowStats;
      h1: PoolWindowStats;
    }
  >();

  private printBuffer: SwapPrint[] = [];
  private wsMsgCountSinceFlush = 0;
  private flushing = false;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private flushTimer: ReturnType<typeof setInterval> | null = null;

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
  }

  public async getLiveStatus(): Promise<{
    connected: boolean;
    lastMessageTs: number | null;
    subscribedPools: number;
    subscribedTokens: number;
    activeClients: number;
    quotes: Record<string, LiveQuoteSnapshot>;
  }> {
    return {
      connected: this.upstreamConnected,
      lastMessageTs: this.lastMessageTs,
      subscribedPools: this.poolsByAddr.size,
      subscribedTokens: this.poolsByMint.size,
      activeClients: this.clients.size,
      quotes: Object.fromEntries(this.liveQuotes.entries()),
    };
  }

  public override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.endsWith('/stream')) {
      return this.handleSseSubscribe(request);
    }
    return Response.json(await this.getLiveStatus());
  }

  public override async alarm(): Promise<void> {
    if (this.clients.size > 0) return;
    await this.flushBuffers();
    // Re-check after awaiting D1 I/O to avoid TOCTOU race if a viewer connected mid-flush
    if (this.clients.size > 0) return;
    this.closeUpstream();
    console.log(JSON.stringify({ event: 'do_idle_disconnect' }));
  }

  private async handleSseSubscribe(request: Request): Promise<Response> {
    if (this.clients.size >= MAX_SSE_CLIENTS) {
      return Response.json({ error: 'Live stream capacity reached' }, { status: 503 });
    }

    const ip = request.headers.get('cf-connecting-ip')?.trim() ?? '';
    if (ip) {
      const currentForIp = this.clientsPerIp.get(ip) ?? 0;
      if (currentForIp >= 6) {
        return Response.json(
          { error: 'Too many concurrent live stream connections' },
          { status: 429 }
        );
      }
      this.clientsPerIp.set(ip, currentForIp + 1);
    }

    const clientId = crypto.randomUUID();
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    this.clients.set(clientId, writer);
    if (ip) {
      this.clientIps.set(clientId, ip);
    }

    await this.ctx.storage.deleteAlarm();

    const clock = getMarketClockState();
    const initial: SseEvent = {
      type: 'heartbeat',
      ts: Math.floor(Date.now() / 1000),
      clock,
      wsConnected: this.upstreamConnected,
    };
    const initialChunks: string[] = [`event: heartbeat\ndata: ${JSON.stringify(initial)}\n\n`];

    // Push cached liveQuotes snapshot immediately so reconnecting clients don't start stale
    for (const q of this.liveQuotes.values()) {
      const refClose = this.refCloseByTicker.get(q.ticker) ?? null;
      const driftBps = refClose
        ? Math.round(computeDriftBps(q.priceUsd, refClose) * 100) / 100
        : null;
      const tick: SseEvent = {
        type: 'price_tick',
        poolAddress: q.poolAddress,
        ticker: q.ticker,
        issuer: q.issuer,
        priceUsd: q.priceUsd,
        driftBps,
        reserveUsd: null,
        ts: q.ts,
      };
      initialChunks.push(`event: price_tick\ndata: ${JSON.stringify(tick)}\n\n`);
    }

    for (const st of this.livePoolStats.values()) {
      const ev: SseEvent = { type: 'pool_stats', ...st };
      initialChunks.push(`event: pool_stats\ndata: ${JSON.stringify(ev)}\n\n`);
    }

    this.ctx.waitUntil(
      writer
        .write(this.encoder.encode(initialChunks.join('')))
        .catch(() => this.removeClient(clientId))
    );

    this.ctx.waitUntil(this.ensureUpstreamConnected());
    this.ensureTimers();

    request.signal.addEventListener('abort', () => {
      this.removeClient(clientId);
    });

    return new Response(readable, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  private removeClient(clientId: string): void {
    const writer = this.clients.get(clientId);
    if (!writer) return;
    this.clients.delete(clientId);
    const ip = this.clientIps.get(clientId);
    if (ip) {
      this.clientIps.delete(clientId);
      const nextCount = (this.clientsPerIp.get(ip) ?? 1) - 1;
      if (nextCount <= 0) this.clientsPerIp.delete(ip);
      else this.clientsPerIp.set(ip, nextCount);
    }
    writer.close().catch(() => {});

    if (this.clients.size === 0) {
      // Stop periodic timers immediately when idle; DO alarm handles final flush & WS close in 30s
      this.stopTimers();
      this.ctx.waitUntil(this.ctx.storage.setAlarm(Date.now() + 30_000));
    }
  }

  private ensureTimers(): void {
    if (!this.heartbeatTimer) {
      this.heartbeatTimer = setInterval(() => {
        if (this.clients.size === 0) {
          this.stopTimers();
          return;
        }
        const nowMs = Date.now();
        // Watchdog: force-reconnect silent upstream sockets
        if (
          this.upstreamConnected &&
          this.lastFrameMs > 0 &&
          nowMs - this.lastFrameMs > SILENCE_WATCHDOG_MS
        ) {
          console.warn(JSON.stringify({ event: 'do_ws_watchdog_timeout' }));
          try {
            this.upstreamWs?.close(1011, 'watchdog');
          } catch {}
          this.upstreamConnected = false;
          this.upstreamWs = null;
          this.scheduleReconnect();
        }
        const clock = getMarketClockState();
        const targetSession =
          clock.activeClosure?.sessionId ?? clock.lastCompletedClosure.sessionId;
        if (this.loadedSessionId && targetSession !== this.loadedSessionId) {
          this.ctx.waitUntil(this.loadPoolContext());
        }
        this.broadcast({
          type: 'heartbeat',
          ts: Math.floor(nowMs / 1000),
          clock,
          wsConnected: this.upstreamConnected,
        });
      }, 15_000);
    }
    if (!this.flushTimer) {
      this.flushTimer = setInterval(() => {
        this.ctx.waitUntil(this.flushBuffers());
      }, 15_000);
    }
  }

  private stopTimers(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.clients.size === 0 || this.reconnectTimer) return;
    const baseDelay = Math.min(30_000, 1500 * 2 ** this.reconnectAttempt);
    const jitter = Math.floor(Math.random() * 500);
    this.reconnectAttempt = Math.min(6, this.reconnectAttempt + 1);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.clients.size > 0) {
        this.ctx.waitUntil(this.ensureUpstreamConnected());
      }
    }, baseDelay + jitter);
  }

  private async loadPoolContext(): Promise<void> {
    const store = new D1Store(this.env.DB);
    const pools = await store.getActivePools();
    this.poolsByAddr.clear();
    this.poolsByMint.clear();
    for (const p of pools) {
      this.poolsByAddr.set(p.pool_address, p);
      this.poolsByMint.set(p.mint_address, p);
    }

    const clock = getMarketClockState();
    const targetSessionId = clock.activeClosure?.sessionId ?? clock.lastCompletedClosure.sessionId;
    const refs = await store.getReferencePrices(targetSessionId);
    this.refCloseByTicker.clear();
    for (const r of refs) {
      this.refCloseByTicker.set(r.ticker, r.close_usd);
    }
    this.loadedSessionId = targetSessionId;
  }

  private async ensureUpstreamConnected(): Promise<void> {
    if (this.upstreamConnected || this.connecting || this.clients.size === 0) return;
    if (!this.env.COINGECKO_PRO_API_KEY) return;
    this.connecting = true;

    try {
      await this.loadPoolContext();
      if (this.poolsByAddr.size === 0) return;

      const resp = await fetch(this.env.COINGECKO_WS_HTTP_URL, {
        headers: {
          Upgrade: 'websocket',
          'x-cg-pro-api-key': this.env.COINGECKO_PRO_API_KEY,
        },
      });
      const ws = resp.webSocket;
      if (!ws) {
        console.error(JSON.stringify({ event: 'do_ws_upgrade_failed', status: resp.status }));
        this.scheduleReconnect();
        return;
      }

      ws.accept();
      this.upstreamWs = ws;
      this.upstreamConnected = true;
      this.lastFrameMs = Date.now();
      this.reconnectAttempt = 0;

      // Immediately inform connected clients that upstream CoinGecko WS is live
      this.broadcast({
        type: 'heartbeat',
        ts: Math.floor(this.lastFrameMs / 1000),
        clock: getMarketClockState(),
        wsConnected: true,
      });

      ws.addEventListener('message', (ev) => {
        this.lastFrameMs = Date.now();
        this.lastMessageTs = Math.floor(this.lastFrameMs / 1000);
        if (typeof ev.data === 'string') {
          this.handleUpstreamMessage(ev.data, ws);
        }
      });

      ws.addEventListener('close', () => {
        this.upstreamConnected = false;
        this.upstreamWs = null;
        this.scheduleReconnect();
      });

      ws.addEventListener('error', () => {
        this.upstreamConnected = false;
        this.scheduleReconnect();
      });

      for (const channel of [
        'OnchainTrade',
        'OnchainSimpleTokenPrice',
        'OnchainPoolStats',
        'OnchainOHLCV',
      ]) {
        ws.send(
          JSON.stringify({
            command: 'subscribe',
            identifier: JSON.stringify({ channel }),
          })
        );
      }

      console.log(
        JSON.stringify({
          event: 'do_ws_connected',
          pools: this.poolsByAddr.size,
          tokens: this.poolsByMint.size,
        })
      );
    } catch (err) {
      console.error(
        JSON.stringify({
          event: 'do_ws_error',
          error: err instanceof Error ? err.message : String(err),
        })
      );
      this.scheduleReconnect();
    } finally {
      this.connecting = false;
    }
  }

  private handleUpstreamMessage(raw: string, ws: WebSocket): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    if (msg.type === 'confirm_subscription' && typeof msg.identifier === 'string') {
      try {
        const idObj = JSON.parse(msg.identifier) as { channel?: string };
        if (
          idObj.channel === 'OnchainTrade' ||
          idObj.channel === 'OnchainPoolStats' ||
          idObj.channel === 'OnchainOHLCV'
        ) {
          const payload: Record<string, unknown> = {
            'network_id:pool_addresses': [...this.poolsByAddr.keys()].map((a) => `solana:${a}`),
            action: 'set_pools',
          };
          if (idObj.channel === 'OnchainOHLCV') {
            payload.interval = '5m';
          }
          ws.send(
            JSON.stringify({
              command: 'message',
              identifier: msg.identifier,
              data: JSON.stringify(payload),
            })
          );
        } else if (idObj.channel === 'OnchainSimpleTokenPrice') {
          ws.send(
            JSON.stringify({
              command: 'message',
              identifier: msg.identifier,
              data: JSON.stringify({
                'network_id:token_addresses': [...this.poolsByMint.keys()].map(
                  (m) => `solana:${m}`
                ),
                action: 'set_tokens',
              }),
            })
          );
        }
      } catch (err) {
        console.error(JSON.stringify({ event: 'do_ws_sub_error', error: String(err) }));
      }
      return;
    }

    if (msg.c === 'G2' && typeof msg.pa === 'string') {
      this.wsMsgCountSinceFlush += 1;
      const pool = this.poolsByAddr.get(msg.pa);
      if (!pool) return;

      const priceUsd = Number(msg.pu);
      const volumeUsd = Number(msg.vo);
      const rawT = Number(msg.t);
      if (
        !Number.isFinite(priceUsd) ||
        priceUsd <= 0 ||
        !Number.isFinite(volumeUsd) ||
        volumeUsd <= 0
      ) {
        return;
      }

      const ts = Number.isFinite(rawT)
        ? rawT > 1e12
          ? Math.floor(rawT / 1000)
          : Math.floor(rawT)
        : Math.floor(Date.now() / 1000);
      const refClose = this.refCloseByTicker.get(pool.ticker) ?? null;
      const driftBps = refClose
        ? Math.round(computeDriftBps(priceUsd, refClose) * 100) / 100
        : null;

      const print: SwapPrint = {
        txHash: typeof msg.tx === 'string' ? msg.tx : `ws-${ts}-${crypto.randomUUID().slice(0, 8)}`,
        poolAddress: pool.pool_address,
        ticker: pool.ticker,
        issuer: pool.issuer,
        tokenSymbol: pool.token_symbol,
        ts,
        side: msg.ty === 's' || msg.ty === 'sell' ? 'sell' : 'buy',
        priceUsd,
        volumeUsd,
        tokenAmount: Number.isFinite(Number(msg.to)) ? Number(msg.to) : null,
        makerAddress: typeof msg.txf === 'string' ? msg.txf : null,
        driftBps,
        source: 'ws',
      };

      // Persist every >= $1 swap to D1 (filters sub-dollar Solana router dust while keeping all real retail trades)
      if (volumeUsd >= 1) {
        this.printBuffer.push(print);
        if (this.printBuffer.length > MAX_PRINT_BUFFER) {
          this.printBuffer.splice(0, this.printBuffer.length - MAX_PRINT_BUFFER);
        }
      }
      const prev = this.liveQuotes.get(pool.pool_address);
      this.liveQuotes.set(pool.pool_address, {
        poolAddress: pool.pool_address,
        ticker: pool.ticker,
        issuer: pool.issuer,
        priceUsd,
        reserveUsd: prev?.reserveUsd ?? null,
        ts,
      });

      this.broadcast({ type: 'swap_print', print });
      this.broadcast({
        type: 'price_tick',
        poolAddress: pool.pool_address,
        ticker: pool.ticker,
        issuer: pool.issuer,
        priceUsd,
        driftBps,
        reserveUsd: prev?.reserveUsd ?? null,
        ts,
      });
      return;
    }

    if (msg.c === 'G1' && typeof msg.ta === 'string') {
      this.wsMsgCountSinceFlush += 1;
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

      const prev = this.liveQuotes.get(pool.pool_address);
      this.liveQuotes.set(pool.pool_address, {
        poolAddress: pool.pool_address,
        ticker: pool.ticker,
        issuer: pool.issuer,
        priceUsd,
        reserveUsd: prev?.reserveUsd ?? null,
        ts,
      });

      const refClose = this.refCloseByTicker.get(pool.ticker) ?? null;
      const driftBps = refClose
        ? Math.round(computeDriftBps(priceUsd, refClose) * 100) / 100
        : null;
      this.broadcast({
        type: 'price_tick',
        poolAddress: pool.pool_address,
        ticker: pool.ticker,
        issuer: pool.issuer,
        priceUsd,
        driftBps,
        reserveUsd: prev?.reserveUsd ?? null,
        ts,
      });
      return;
    }

    // Channel G5: OnchainPoolStats (rolling 5m / 1h buy-vs-sell orderflow & participant counts)
    if (msg.c === 'G5' && typeof msg.pa === 'string') {
      this.wsMsgCountSinceFlush += 1;
      const pool = this.poolsByAddr.get(msg.pa);
      if (!pool) return;

      const parseWin = (raw: unknown): PoolWindowStats => {
        const w = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
        return {
          buys: Number(w.b ?? 0) || 0,
          sells: Number(w.s ?? 0) || 0,
          buyers: Number(w.by ?? 0) || 0,
          sellers: Number(w.sl ?? 0) || 0,
          buyVolUsd: Math.round(Number(w.bvo ?? 0) || 0),
          sellVolUsd: Math.round(Number(w.svo ?? 0) || 0),
        };
      };
      const rawT = Number(msg.t);
      const ts = Number.isFinite(rawT)
        ? rawT > 1e12
          ? Math.floor(rawT / 1000)
          : Math.floor(rawT)
        : Math.floor(Date.now() / 1000);
      const snap = {
        poolAddress: pool.pool_address,
        ticker: pool.ticker,
        issuer: pool.issuer,
        ts,
        m5: parseWin(msg.m5),
        h1: parseWin(msg.h1),
      };
      this.livePoolStats.set(pool.pool_address, snap);
      this.broadcast({ type: 'pool_stats', ...snap });
      return;
    }

    // Channel G3: OnchainOHLCV (real-time live candlestick tick for active 5m bar)
    if ((msg.c === 'G3' || msg.ch === 'G3') && typeof msg.pa === 'string') {
      this.wsMsgCountSinceFlush += 1;
      const pool = this.poolsByAddr.get(msg.pa);
      if (!pool) return;

      const open = Number(msg.o);
      const high = Number(msg.h);
      const low = Number(msg.l);
      const close = Number(msg.c === 'G3' ? (msg.cl ?? msg.cp ?? msg.p) : msg.c);
      const volumeUsd = Number(msg.v ?? 0);
      const rawT = Number(msg.t);
      if (!Number.isFinite(close) || close <= 0) return;

      const ts = Number.isFinite(rawT)
        ? rawT > 1e12
          ? Math.floor(rawT / 1000)
          : Math.floor(rawT)
        : Math.floor(Date.now() / 1000);

      this.broadcast({
        type: 'ohlcv_tick',
        poolAddress: pool.pool_address,
        ticker: pool.ticker,
        issuer: pool.issuer,
        interval: typeof msg.i === 'string' ? msg.i : '5m',
        ts,
        open: Number.isFinite(open) && open > 0 ? open : close,
        high: Number.isFinite(high) && high > 0 ? high : close,
        low: Number.isFinite(low) && low > 0 ? low : close,
        close,
        volumeUsd: Number.isFinite(volumeUsd) && volumeUsd >= 0 ? volumeUsd : 0,
      });
    }
  }

  private broadcast(event: SseEvent): void {
    if (this.clients.size === 0) return;
    const chunk = this.encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    for (const [id, writer] of this.clients.entries()) {
      // Drop backpressured / stalled SSE consumers rather than buffering unbounded chunks in DO RAM
      if (writer.desiredSize !== null && writer.desiredSize <= 0) {
        this.removeClient(id);
        continue;
      }
      writer.write(chunk).catch(() => this.removeClient(id));
    }
  }

  private async flushBuffers(): Promise<void> {
    if (this.flushing) return;
    if (this.printBuffer.length === 0 && this.wsMsgCountSinceFlush === 0) return;
    this.flushing = true;

    try {
      const store = new D1Store(this.env.DB);
      if (this.printBuffer.length > 0) {
        const batch = this.printBuffer.splice(0, this.printBuffer.length);
        try {
          await store.insertSwapPrintsBatch(batch);
        } catch (err) {
          // Re-queue failed prints (capped) instead of permanently losing them
          this.printBuffer = [...batch, ...this.printBuffer].slice(-MAX_PRINT_BUFFER);
          console.error(
            JSON.stringify({
              event: 'do_flush_error',
              error: err instanceof Error ? err.message : String(err),
            })
          );
        }
      }
      if (this.wsMsgCountSinceFlush > 0) {
        const n = this.wsMsgCountSinceFlush;
        this.wsMsgCountSinceFlush = 0;
        try {
          await store.recordTelemetry('ws', n, Math.round(n * 0.1 * 10) / 10, 0);
        } catch (err) {
          this.wsMsgCountSinceFlush += n;
          console.error(JSON.stringify({ event: 'do_telemetry_error', error: String(err) }));
        }
      }
    } finally {
      this.flushing = false;
    }
  }

  private closeUpstream(): void {
    this.stopTimers();
    if (this.upstreamWs) {
      try {
        this.upstreamWs.close(1000, 'idle');
      } catch {}
      this.upstreamWs = null;
    }
    this.upstreamConnected = false;
  }
}
