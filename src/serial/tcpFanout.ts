import net from 'node:net';
import type { Logger } from 'pino';
import type { Cmd } from '../types';

const MAX_BACKLOG = 1 << 20;

/**
 * Forwards every raw line to every client. Clients may send 'S' or 'H' (one per line);
 * 'R' is never accepted here.
 */
export class TcpFanout {
  private server: net.Server | null = null;
  private clients = new Set<net.Socket>();
  rejectedReset = 0;

  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly onCommand: (cmd: Cmd, client: string) => void,
    private readonly log: Logger,
    /** first line sent to every new client (e.g. the CSV header), without the newline */
    private readonly greeting?: string,
  ) {}

  get clientCount(): number {
    return this.clients.size;
  }

  get address(): net.AddressInfo | null {
    const a = this.server?.address();
    return a && typeof a === 'object' ? a : null;
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = net.createServer((sock) => this.onClient(sock));
      server.once('error', reject);
      server.listen(this.port, this.host, () => {
        server.off('error', reject);
        server.on('error', (err) => this.log.error({ err }, 'tcp fan-out error'));
        this.server = server;
        this.log.info({ host: this.host, port: this.address?.port }, 'tcp fan-out listening');
        resolve();
      });
    });
  }

  broadcast(raw: string): void {
    if (this.clients.size === 0) return;
    const buf = raw + '\n';
    for (const c of this.clients) {
      if (c.destroyed) continue;
      if (c.writableLength > MAX_BACKLOG) {
        this.log.warn('tcp fan-out client too slow, dropping it');
        c.destroy();
        continue;
      }
      c.write(buf);
    }
  }

  private onClient(sock: net.Socket): void {
    const who = `${sock.remoteAddress}:${sock.remotePort}`;
    this.clients.add(sock);
    sock.setNoDelay(true);
    if (this.greeting) sock.write(this.greeting + '\n');
    this.log.info({ client: who }, 'tcp client connected');
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', (chunk: string) => {
      const standalone = buf === '' && chunk.length === 1; // a bare "S" without newline
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        this.handle(buf.slice(0, i).trim(), who);
        buf = buf.slice(i + 1);
      }
      if (standalone && buf.length === 1) {
        this.handle(buf, who);
        buf = '';
      }
      if (buf.length > 64) buf = ''; // garbage without newlines
    });
    const drop = () => {
      if (this.clients.delete(sock)) this.log.info({ client: who }, 'tcp client disconnected');
    };
    sock.on('close', drop);
    sock.on('error', () => sock.destroy());
  }

  private handle(line: string, who: string): void {
    if (line === 'S' || line === 'H') this.onCommand(line, who);
    else if (line === 'R') {
      this.rejectedReset++;
      this.log.warn({ client: who }, "rejected 'R' from tcp client (reset is only allowed via POST /api/command)");
    }
  }

  async stop(): Promise<void> {
    for (const c of this.clients) c.destroy();
    this.clients.clear();
    const s = this.server;
    this.server = null;
    if (s) await new Promise<void>((res) => s.close(() => res()));
  }
}
