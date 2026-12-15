import { ReadlineParser } from '@serialport/parser-readline';
import type { Logger } from 'pino';
import { SerialPort } from 'serialport';
import { Source, type SourceInfo } from '../sources/base';
import { StreamStarter } from './streamStarter';

export async function listPorts() {
  const ports = await SerialPort.list();
  return ports.map((p) => ({
    path: p.path,
    manufacturer: p.manufacturer ?? null,
    serial_number: p.serialNumber ?? null,
    vendor_id: p.vendorId ?? null,
    product_id: p.productId ?? null,
    pnp_id: p.pnpId ?? null,
    friendly_name: (p as { friendlyName?: string }).friendlyName ?? null,
  }));
}

const MIN_BACKOFF = 500;
const MAX_BACKOFF = 10_000;

/** The only place that opens the serial port. Reconnects with exponential backoff. */
export class SerialSource extends Source {
  readonly kind = 'serial' as const;
  private port: SerialPort | null = null;
  private connected = false;
  private stopped = true;
  private retryTimer: NodeJS.Timeout | null = null;
  private backoff = MIN_BACKOFF;
  private attempts = 0;
  private lastError: string | null = null;
  private readonly starter: StreamStarter | null;

  /** startStreaming: aug4a firmware, which needs 'S' to begin and accepts no other command */
  constructor(
    private readonly path: string | undefined,
    private readonly baud: number,
    private readonly log: Logger,
    private readonly startStreaming = false,
  ) {
    super();
    this.starter = startStreaming ? new StreamStarter((c) => this.writeRaw(c), log) : null;
  }

  start(): void {
    this.stopped = false;
    this.starter?.start();
    this.open();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.starter?.stop();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const p = this.port;
    this.port = null;
    if (p?.isOpen) await new Promise<void>((res) => p.close(() => res()));
    this.setConnected(false, 'stopped');
  }

  private open(): void {
    if (this.stopped) return;
    if (!this.path) {
      this.fail('SERIAL_PORT is not set (see GET /api/serial/ports)');
      return;
    }
    this.attempts++;
    const port = new SerialPort({ path: this.path, baudRate: this.baud, autoOpen: false });
    this.port = port;
    const parser = port.pipe(new ReadlineParser({ delimiter: '\n' }));
    parser.on('data', (line: string) => {
      if (this.port !== port) return;
      const l = line.replace(/\r$/, '');
      this.starter?.onLine(l);
      this.emit('line', l);
    });
    port.on('error', (err) => {
      if (this.port === port) this.log.warn({ err: err.message }, 'serial error');
    });
    port.on('close', () => {
      if (this.port !== port) return;
      this.port = null;
      this.fail('port closed');
    });
    port.open((err) => {
      if (this.port !== port) return;
      if (err) {
        this.port = null;
        this.fail(err.message);
        return;
      }
      // avoid pulsing DTR/RTS (auto-reset circuit) while we hold the port
      port.set({ dtr: false, rts: false }, () => undefined);
      this.backoff = MIN_BACKOFF;
      this.lastError = null;
      this.log.info({ path: this.path, baud: this.baud }, 'serial port open');
      this.setConnected(true, `${this.path} @ ${this.baud}`);
    });
  }

  private fail(reason: string): void {
    this.lastError = reason;
    this.setConnected(false, reason);
    if (this.stopped || this.retryTimer) return;
    this.log.debug({ reason, retry_in_ms: this.backoff }, 'serial unavailable, will retry');
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.open();
    }, this.backoff);
    this.backoff = Math.min(MAX_BACKOFF, this.backoff * 2);
  }

  private setConnected(c: boolean, detail?: string): void {
    if (this.connected === c) return;
    this.connected = c;
    this.emit('state', c, detail);
    if (c) this.starter?.onConnected();
    else this.starter?.onDisconnected();
  }

  /** public command path (stop/reset/heartbeat): disabled for firmware that has no such commands */
  write(cmd: string): Promise<boolean> {
    if (this.startStreaming) return Promise.resolve(false);
    return this.writeRaw(cmd);
  }

  private writeRaw(cmd: string): Promise<boolean> {
    const p = this.port;
    if (!p || !p.isOpen) return Promise.resolve(false);
    return new Promise((resolve) => {
      p.write(cmd, (err) => {
        if (err) {
          this.log.warn({ err: err.message }, 'serial write failed');
          resolve(false);
        } else resolve(true);
      });
    });
  }

  info(): SourceInfo {
    return {
      kind: 'serial',
      connected: this.connected,
      accepts_commands: !this.startStreaming,
      profile: this.startStreaming ? 'aug4a' : 'json',
      port: this.path ?? null,
      baud: this.baud,
      reconnect_attempts: this.attempts,
      last_error: this.lastError,
    };
  }
}
