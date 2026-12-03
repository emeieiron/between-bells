import { DurableObject } from 'cloudflare:workers';
import { getMarketClockState, type SseEvent, type SwapPrint } from '@between-bells/shared';
import { computeDriftBps, matchG1TrackedPool } from '@between-bells/analytics';
import { D1Store, type DbPool } from './d1-store.js';
import type { LiveQuoteSnapshot } from './metrics-service.js';

type WorkerEnv = Env & { COINGECKO_PRO_API_KEY: string };

/**
 * On-Demand Live Stream Durable Object:
 * - Opens a single upstream CoinGecko WebSocket ONLY while >= 1 browser SSE viewer is connected.
 * - Fans out sub-second OnchainTrade (G2) & OnchainSimpleTokenPrice (G1) events to all viewers.
 * - Flushes captured live swap prints to D1 in small batches.
 * - Automatically disconnects upstream WS 30s after the last viewer leaves (0 GB-s idle cost).
 */
export class LiveTapeDO extends DurableObject<WorkerEnv> {
  private readonly clients = new Map<string, WritableStreamDefaultWriter<Uint8Array>>();
  private readonly encoder = new TextEncoder();

  private upstreamWs: WebSocket | null = null;
  private upstreamConnected = false;
  private lastMessageTs: number | null = null;
  private connecting = false;

  private poolsByAddr = new Map<string, DbPool>();
  private poolsByMint = new Map<string, DbPool>();
  private refCloseByTicker = new Map<string, number>();
  private liveQuotes = new Map<string, LiveQuoteSnapshot>();

  private printBuffer: SwapPrint[] = [];
  private wsMsgCountSinceFlush = 0;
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
    if (this.clients.size === 0) {
      await this.flushBuffers();
      this.closeUpstream();
      console.log(JSON.stringify({ event: 'do_idle_disconnect' }));
    }
  }

  private async handleSseSubscribe(request: Request): Promise<Response> {
    const clientId = crypto.randomUUID();
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    this.clients.set(clientId, writer);

    // Cancel any idle shutdown alarm while a viewer is connected
    await this.ctx.storage.deleteAlarm();

    // Send initial heartbeat immediately
    const initial: SseEvent = {
      type: 'heartbeat',
      ts: Math.floor(Date.now() / 1000),
      clock: getMarketClockState(),
    };
    this.ctx.waitUntil(
      writer
        .write(this.encoder.encode(`event: heartbeat\ndata: ${JSON.stringify(initial)}\n\n`))
        .catch(() => this.removeClient(clientId))
    );

    // Ensure upstream CoinGecko WebSocket is open on-demand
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
        'Access-Control-Allow-Origin': '*',
      },
    });
  }

  private removeClient(clientId: string): void {
    const writer = this.clients.get(clientId);
    if (!writer) return;
    this.clients.delete(clientId);
    writer.close().catch(() => {});

    if (this.clients.size === 0) {
      // Grace period of 30s before closing upstream WS so page navigations stay hot
      this.ctx.waitUntil(this.ctx.storage.setAlarm(Date.now() + 30_000));
    }
  }

  private ensureTimers(): void {
    if (!this.heartbeatTimer) {
      this.heartbeatTimer = setInterval(() => {
        if (this.clients.size === 0) return;
        this.broadcast({
          type: 'heartbeat',
          ts: Math.floor(Date.now() / 1000),
          clock: getMarketClockState(),
        });
      }, 15_000);
    }
    if (!this.flushTimer) {
      this.flushTimer = setInterval(() => {
        this.ctx.waitUntil(this.flushBuffers());
      }, 5_000);
    }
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
    const targetSessionId =
      clock.activeClosure?.sessionId ?? clock.lastCompletedClosure.sessionId;
    const refs = await store.getReferencePrices(targetSessionId);
    this.refCloseByTicker.clear();
    for (const r of refs) {
      this.refCloseByTicker.set(r.ticker, r.close_usd);
    }
  }

  private async ensureUpstreamConnected(): Promise<void> {
    if (this.upstreamConnected || this.connecting) return;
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
        return;
      }

      ws.accept();
      this.upstreamWs = ws;
      this.upstreamConnected = true;

      ws.addEventListener('message', (ev) => {
        this.lastMessageTs = Math.floor(Date.now() / 1000);
        if (typeof ev.data === 'string') {
          this.handleUpstreamMessage(ev.data, ws);
        }
      });

      ws.addEventListener('close', () => {
        this.upstreamConnected = false;
        this.upstreamWs = null;
        if (this.clients.size > 0) {
          setTimeout(() => {
            this.ctx.waitUntil(this.ensureUpstreamConnected());
          }, 2000);
        }
      });

      ws.addEventListener('error', () => {
        this.upstreamConnected = false;
      });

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
        if (idObj.channel === 'OnchainTrade') {
          ws.send(
            JSON.stringify({
              command: 'message',
              identifier: msg.identifier,
              data: JSON.stringify({
                'network_id:pool_addresses': [...this.poolsByAddr.keys()].map((a) => `solana:${a}`),
                action: 'set_pools',
              }),
            })
          );
        } else if (idObj.channel === 'OnchainSimpleTokenPrice') {
          ws.send(
            JSON.stringify({
              command: 'message',
              identifier: msg.identifier,
              data: JSON.stringify({
                'network_id:token_addresses': [...this.poolsByMint.keys()].map((m) => `solana:${m}`),
                action: 'set_tokens',
              }),
            })
          );
        }
      } catch {}
      return;
    }

    if (msg.c === 'G2' && typeof msg.pa === 'string') {
      this.wsMsgCountSinceFlush += 1;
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
      const refClose = this.refCloseByTicker.get(pool.ticker) ?? null;
      const driftBps = refClose ? Math.round(computeDriftBps(priceUsd, refClose) * 100) / 100 : null;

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

      this.printBuffer.push(print);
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
      // Only accept G1 ticks whose pool address strictly matches one of our tracked pools.
      // Note: CoinGecko G1 `msg.r` reports token-wide aggregate liquidity across ALL Solana pools
      // (e.g. $1.96M for SPYx vs $213K in our tracked pool), so never overwrite single-pool
      // reserveUsd from G1 — authoritative pool TVL comes from 1-minute /pools/multi snapshots.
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
      const driftBps = refClose ? Math.round(computeDriftBps(priceUsd, refClose) * 100) / 100 : null;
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
    }
  }

  private broadcast(event: SseEvent): void {
    if (this.clients.size === 0) return;
    const chunk = this.encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    for (const [id, writer] of this.clients.entries()) {
      writer.write(chunk).catch(() => this.removeClient(id));
    }
  }

  private async flushBuffers(): Promise<void> {
    const store = new D1Store(this.env.DB);
    if (this.printBuffer.length > 0) {
      const batch = this.printBuffer.splice(0, this.printBuffer.length);
      try {
        await store.insertSwapPrintsBatch(batch);
      } catch (err) {
        console.error(
          JSON.stringify({ event: 'do_flush_error', error: err instanceof Error ? err.message : String(err) })
        );
      }
    }
    if (this.wsMsgCountSinceFlush > 0) {
      const n = this.wsMsgCountSinceFlush;
      this.wsMsgCountSinceFlush = 0;
      try {
        await store.recordTelemetry('ws', n, Math.round(n * 0.1 * 10) / 10, 0);
      } catch {}
    }
  }

  private closeUpstream(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.upstreamWs) {
      try {
        this.upstreamWs.close(1000, 'idle');
      } catch {}
      this.upstreamWs = null;
    }
    this.upstreamConnected = false;
  }
}
