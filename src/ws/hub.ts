import type http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { buildStatus, type AppContext } from '../app';
import type { StoredSample } from '../types';

const MAX_PER_PUSH = 10;
const MAX_BUFFERED = 1 << 20;

export function downsample<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  const out: T[] = [];
  for (let i = 0; i < max; i++) out.push(items[Math.floor((i * items.length) / max)]);
  return out;
}

export function wireSample(s: StoredSample) {
  return {
    ts: s.rx,
    time_ms: s.time_ms,
    acc_x: s.acc_x,
    acc_y: s.acc_y,
    acc_z: s.acc_z,
    vib: s.vib,
    mic: s.mic,
    amps: s.amps,
    rpm: s.rpm,
    temp: s.temp,
    lock: s.lock,
    rsn: s.rsn,
    ...(s.hall !== undefined && { hall: s.hall }),
    ...(s.ir !== undefined && { ir: s.ir }),
    ...(s.amps_adc !== undefined && { amps_adc: s.amps_adc }),
  };
}

export class WsHub {
  private wss = new WebSocketServer({ noServer: true });
  private cursor = 0;
  private timers: NodeJS.Timeout[] = [];
  private alive = new WeakSet<WebSocket>();

  constructor(private readonly ctx: AppContext) {
    const { pipeline } = ctx;
    this.cursor = pipeline.ring.latest()?.seq ?? 0;
    pipeline.on('agg', (data) => this.broadcast({ type: 'agg', data }));
    pipeline.on('event', (data) => this.broadcast({ type: 'event', data }));
    pipeline.on('prediction', (data) => this.broadcast({ type: 'prediction', data }));
    this.timers.push(setInterval(() => this.pushTelemetry(), 50));
    this.timers.push(setInterval(() => this.broadcast({ type: 'status', data: buildStatus(ctx) }), 2000));
    this.timers.push(
      setInterval(() => {
        for (const c of this.wss.clients) {
          if (!this.alive.has(c)) {
            c.terminate();
            continue;
          }
          this.alive.delete(c);
          c.ping();
        }
      }, 20_000),
    );
    for (const t of this.timers) t.unref();
  }

  get clientCount(): number {
    return this.wss.clients.size;
  }

  attach(server: http.Server): void {
    server.on('upgrade', (req, socket, head) => {
      const path = (req.url ?? '').split('?')[0];
      if (path !== '/ws') {
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.alive.add(ws);
        ws.on('pong', () => this.alive.add(ws));
        ws.on('error', () => ws.terminate());
        ws.on('message', () => undefined); // read-only channel: inbound messages are ignored
        this.send(ws, { type: 'status', data: buildStatus(this.ctx) });
      });
    });
  }

  private pushTelemetry(): void {
    const fresh = this.ctx.pipeline.ring.since(this.cursor);
    if (fresh.length === 0) return;
    this.cursor = fresh[fresh.length - 1].seq;
    if (this.wss.clients.size === 0) return;
    this.broadcast({ type: 'telemetry', data: downsample(fresh, MAX_PER_PUSH).map(wireSample) });
  }

  private send(ws: WebSocket, msg: unknown): void {
    if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > MAX_BUFFERED) return;
    ws.send(JSON.stringify(msg));
  }

  broadcast(msg: unknown): void {
    if (this.wss.clients.size === 0) return;
    const text = JSON.stringify(msg);
    for (const c of this.wss.clients) {
      if (c.readyState === WebSocket.OPEN && c.bufferedAmount <= MAX_BUFFERED) c.send(text);
    }
  }

  close(): void {
    for (const t of this.timers) clearInterval(t);
    for (const c of this.wss.clients) c.terminate();
    this.wss.close();
  }
}
