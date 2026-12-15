import type { Logger } from 'pino';

const BOOT_RE = /"status"\s*:\s*"boot"/;

/**
 * aug4a firmware streams nothing until it receives 'S' (start streaming).
 * Sends 'S' once the port opens, after every boot status line, and again when no data
 * line has arrived for `idleMs`. 'S' here is NOT the stop-motor command.
 */
export class StreamStarter {
  private connected = false;
  private lastData = 0;
  private lastSent = -Infinity;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly send: (c: string) => Promise<boolean>,
    private readonly log: Logger,
    private readonly idleMs = 3000,
    private readonly now: () => number = Date.now,
  ) {}

  start(): void {
    this.timer = setInterval(() => this.tick(), 500);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.connected = false;
  }

  onConnected(): void {
    this.connected = true;
    this.lastData = this.now();
    this.trigger('port opened');
  }

  onDisconnected(): void {
    this.connected = false;
  }

  /** feed every raw line */
  onLine(raw: string): void {
    if (raw.startsWith('{')) {
      if (BOOT_RE.test(raw)) this.trigger('boot message');
      return; // status lines are not data
    }
    this.lastData = this.now();
  }

  tick(): void {
    if (!this.connected) return;
    const t = this.now();
    if (t - this.lastData >= this.idleMs && t - this.lastSent >= this.idleMs) this.trigger(`no data for ${this.idleMs} ms`);
  }

  private trigger(reason: string): void {
    const t = this.now();
    if (t - this.lastSent < 300) return; // collapse bursts (open + boot arriving together)
    this.lastSent = t;
    this.log.info({ reason }, "sending 'S' (start streaming)");
    void this.send('S').catch(() => undefined);
  }
}
