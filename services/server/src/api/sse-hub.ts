import type { SseEvent } from '@between-bells/shared';
import { getMarketClockState } from '@between-bells/shared';

type Subscriber = (chunk: string) => void;

export class SseHub {
  private readonly clients = new Set<Subscriber>();
  private heartbeatTimer: NodeJS.Timeout | null = null;

  public start(): void {
    this.heartbeatTimer = setInterval(() => {
      if (this.clients.size === 0) return;
      this.broadcast({
        type: 'heartbeat',
        ts: Math.floor(Date.now() / 1000),
        clock: getMarketClockState(),
      });
    }, 15_000);
  }

  public stop(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.clients.clear();
  }

  public subscribe(send: Subscriber): () => void {
    this.clients.add(send);
    return () => {
      this.clients.delete(send);
    };
  }

  public broadcast(event: SseEvent): void {
    if (this.clients.size === 0) return;
    const payload = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const send of this.clients) {
      try {
        send(payload);
      } catch {
        this.clients.delete(send);
      }
    }
  }

  public get clientCount(): number {
    return this.clients.size;
  }
}
