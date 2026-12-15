import type { Logger } from 'pino';
import { Source, type SourceInfo } from './base';

export type FaultType = 'vibration' | 'overcurrent' | 'overheat';
const FAULT_MS = 5000;
const HZ = 200;
const PERIOD = 1000 / HZ;

function gauss(): number {
  const u = 1 - Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random());
}

interface Line {
  time_ms: number;
  acc_x: number;
  acc_y: number;
  acc_z: number;
  mic: number;
  amps: number;
  rpm: number;
  temp: number;
  lock: 0 | 1;
  rsn: number;
}

/**
 * Fake ESP32 at 200 Hz. Understands H/S/R: S latches (rsn 3), R releases, an overcurrent
 * fault latches (rsn 1), lost heartbeats latch (rsn 4). A trip is followed by 100 "bb" lines.
 */
export class SyntheticSource extends Source {
  readonly kind = 'synthetic' as const;
  private timer: NodeJS.Timeout | null = null;
  private t0 = 0;
  private emitted = 0;
  private readonly timeOffset = 80_000;
  private phase = 0;
  private rpm = 1480;
  private temp = 31.2;
  private lock: 0 | 1 = 0;
  private rsn = 0;
  private fault: { type: FaultType; until: number } | null = null;
  private overcurrentSince: number | null = null;
  private lastHb = 0;
  private hbSeen = false;
  private history: Line[] = [];

  constructor(
    private readonly log: Logger,
    private readonly heartbeatTimeoutMs = 3000,
  ) {
    super();
  }

  start(): void {
    this.t0 = Date.now();
    this.emitted = 0;
    this.timer = setInterval(() => this.pump(), 10);
    this.emit('state', true, 'synthetic 200 Hz');
    this.emit('line', JSON.stringify({ status: 'boot', message: 'synthetic ESP32 ready' }));
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.emit('state', false, 'stopped');
  }

  async write(cmd: string): Promise<boolean> {
    if (!this.timer) return false;
    if (cmd === 'H') {
      this.lastHb = Date.now();
      this.hbSeen = true;
    } else if (cmd === 'S') {
      this.trip(3);
    } else if (cmd === 'R') {
      this.lock = 0;
      this.rsn = 0;
      this.overcurrentSince = null;
      this.fault = this.fault?.type === 'overcurrent' ? null : this.fault;
      this.lastHb = Date.now();
    }
    return true;
  }

  injectFault(type: FaultType): void {
    this.fault = { type, until: Date.now() + FAULT_MS };
    this.log.info({ type }, 'synthetic fault injected');
  }

  info(): SourceInfo {
    return {
      kind: 'synthetic',
      connected: this.timer !== null,
      accepts_commands: true,
      rate_hz: HZ,
      fault: this.fault ? { type: this.fault.type, remaining_ms: Math.max(0, this.fault.until - Date.now()) } : null,
    };
  }

  private pump(): void {
    const now = Date.now();
    const due = Math.floor(((now - this.t0) * HZ) / 1000);
    while (this.emitted < due) {
      this.emitted++;
      this.step(this.t0 + this.emitted * PERIOD, now);
    }
  }

  private trip(rsn: number): void {
    if (this.lock) return;
    this.lock = 1;
    this.rsn = rsn;
    // the line carrying lock=1 is produced by the next step(); blackbox follows it
    this.pendingBlackbox = true;
  }
  private pendingBlackbox = false;

  private step(wall: number, now: number): void {
    const dt = PERIOD / 1000;
    if (this.fault && now > this.fault.until) {
      this.fault = null;
      this.overcurrentSince = null;
    }
    const f = this.fault?.type;
    const env = this.fault ? Math.min(1, (this.fault.until - now) / 300, (now - (this.fault.until - FAULT_MS)) / 300 + 0.05) : 0;

    if (this.hbSeen && !this.lock && now - this.lastHb > this.heartbeatTimeoutMs) this.trip(4);

    // motor state
    const target = this.lock ? 0 : 1480;
    this.rpm += (target - this.rpm) * (this.lock ? 1.2 : 2.5) * dt;
    const rpm = Math.max(0, this.rpm + (this.lock ? 0 : gauss() * 1.5));
    this.phase += 2 * Math.PI * (rpm / 60) * dt;

    let vibAmp = this.lock ? 0.02 : 0.4;
    let amps = this.lock ? 0 : 2.31;
    if (!this.lock && f === 'vibration') vibAmp = 0.4 + 3.2 * env;
    if (!this.lock && f === 'overcurrent') amps = 2.31 + 6.5 * env;
    if (f === 'overheat') this.temp += 12 * dt * env;
    else this.temp += (31.2 - this.temp) * 0.1 * dt;

    if (!this.lock && amps > 8) {
      this.overcurrentSince ??= now;
      if (now - this.overcurrentSince > 300) this.trip(1);
    }

    const harm = f === 'vibration' ? 0.35 * vibAmp * Math.sin(2 * this.phase + 0.7) : 0;
    const line: Line = {
      time_ms: Math.round(this.timeOffset + this.emitted * PERIOD),
      acc_x: round(vibAmp * 0.6 * Math.sin(this.phase + 1.1) + harm + gauss() * 0.06, 3),
      acc_y: round(vibAmp * 0.5 * Math.sin(this.phase + 2.3) + gauss() * 0.06, 3),
      acc_z: round(9.81 + vibAmp * Math.sin(this.phase) + harm + gauss() * 0.06, 3),
      mic: round(420 + vibAmp * 25 + gauss() * 6 + (this.lock ? -300 : 0), 1),
      amps: round(Math.max(0, amps + gauss() * 0.03), 2),
      rpm: round(rpm, 1),
      temp: round(this.temp + gauss() * 0.03, 1),
      lock: this.lock,
      rsn: this.rsn,
    };
    this.emit('line', JSON.stringify(line));
    this.history.push(line);
    if (this.history.length > 100) this.history.shift();

    if (this.pendingBlackbox) {
      this.pendingBlackbox = false;
      for (const h of this.history.slice(0, -1)) this.emit('line', JSON.stringify({ ...h, bb: 1 }));
    }
  }
}

function round(v: number, d: number): number {
  const m = 10 ** d;
  return Math.round(v * m) / m;
}
