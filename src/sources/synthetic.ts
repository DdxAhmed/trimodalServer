import type { Logger } from 'pino';
import { StreamStarter } from '../serial/streamStarter';
import { G_TO_MS2, type FirmwareProfile } from '../profile';
import { Source, type SourceInfo } from './base';

export type FaultType = 'vibration' | 'overcurrent' | 'overheat';
const FAULT_MS = 5000;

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
 * Fake ESP32. json profile: 200 Hz, understands H/S/R (S latches rsn 3, R releases, overcurrent latches
 * rsn 1, lost heartbeats latch rsn 4, a trip is followed by 100 "bb" lines).
 * aug4a profile: 500 Hz CSV in g, silent until it receives 'S' (start streaming), no other command, no relay.
 */
export class SyntheticSource extends Source {
  readonly kind = 'synthetic' as const;
  private readonly aug: boolean;
  private readonly hz: number;
  private readonly period: number;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private streaming = false;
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
  private pendingBlackbox = false;
  private readonly starter: StreamStarter | null;

  constructor(
    private readonly log: Logger,
    private readonly profile: FirmwareProfile = 'json',
    private readonly heartbeatTimeoutMs = 3000,
  ) {
    super();
    this.aug = profile === 'aug4a';
    this.hz = this.aug ? 500 : 200;
    this.period = 1000 / this.hz;
    this.starter = this.aug ? new StreamStarter((c) => this.deviceReceive(c), log) : null;
  }

  private out(raw: string): void {
    this.starter?.onLine(raw);
    this.emit('line', raw);
  }

  start(): void {
    this.running = true;
    this.timer = setInterval(() => this.pump(), 10);
    if (this.aug) {
      this.streaming = false;
      this.starter!.start();
    } else {
      this.beginStream();
    }
    this.emit('state', true, this.aug ? 'synthetic aug4a 500 Hz' : 'synthetic 200 Hz');
    this.starter?.onConnected();
    this.out(JSON.stringify({ status: 'boot', message: this.aug ? 'System ready' : 'synthetic ESP32 ready' }));
  }

  async stop(): Promise<void> {
    this.running = false;
    this.starter?.stop();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.emit('state', false, 'stopped');
  }

  private beginStream(): void {
    this.streaming = true;
    this.t0 = Date.now();
    this.emitted = 0;
    this.history = [];
  }

  /** what the device itself does with a received character */
  private async deviceReceive(cmd: string): Promise<boolean> {
    if (!this.running) return false;
    if (this.aug) {
      if (cmd === 'S') this.beginStream(); // time_ms restarts from 0
      return true; // understands nothing else
    }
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

  /** public command path (CommandService): not available with the aug4a firmware */
  async write(cmd: string): Promise<boolean> {
    if (this.aug) return false;
    return this.deviceReceive(cmd);
  }

  supportsFault(type: FaultType): boolean {
    return !(this.aug && type === 'overheat'); // aug4a has no temperature channel
  }

  injectFault(type: FaultType): void {
    this.fault = { type, until: Date.now() + FAULT_MS };
    this.log.info({ type }, 'synthetic fault injected');
  }

  info(): SourceInfo {
    return {
      kind: 'synthetic',
      connected: this.running,
      accepts_commands: !this.aug,
      profile: this.profile,
      streaming: this.streaming,
      rate_hz: this.hz,
      fault: this.fault ? { type: this.fault.type, remaining_ms: Math.max(0, this.fault.until - Date.now()) } : null,
    };
  }

  private pump(): void {
    if (!this.streaming) return;
    const now = Date.now();
    const due = Math.floor(((now - this.t0) * this.hz) / 1000);
    while (this.emitted < due) {
      this.emitted++;
      this.step(now);
    }
  }

  private trip(rsn: number): void {
    if (this.lock) return;
    this.lock = 1;
    this.rsn = rsn;
    // the line carrying lock=1 is produced by the next step(); blackbox follows it
    this.pendingBlackbox = true;
  }

  private step(now: number): void {
    const dt = this.period / 1000;
    if (this.fault && now > this.fault.until) {
      this.fault = null;
      this.overcurrentSince = null;
    }
    const f = this.fault?.type;
    const env = this.fault ? Math.min(1, (this.fault.until - now) / 300, (now - (this.fault.until - FAULT_MS)) / 300 + 0.05) : 0;

    if (!this.aug && this.hbSeen && !this.lock && now - this.lastHb > this.heartbeatTimeoutMs) this.trip(4);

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

    if (!this.aug && !this.lock && amps > 8) {
      this.overcurrentSince ??= now;
      if (now - this.overcurrentSince > 300) this.trip(1);
    }

    const harm = f === 'vibration' ? 0.35 * vibAmp * Math.sin(2 * this.phase + 0.7) : 0;
    const line: Line = {
      time_ms: Math.round((this.aug ? 0 : this.timeOffset) + this.emitted * this.period),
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

    if (this.aug) {
      // time_ms,acc_x,acc_y,acc_z,hall,amps,rpm  (acc in g)
      const g = (v: number) => round(v / G_TO_MS2, 4);
      this.out(`${line.time_ms},${g(line.acc_x)},${g(line.acc_y)},${g(line.acc_z)},${Math.round(1535 + gauss() * 4)},${round(line.amps, 3)},${Math.round(line.rpm)}`);
      return;
    }

    this.out(JSON.stringify(line));
    this.history.push(line);
    if (this.history.length > 100) this.history.shift();

    if (this.pendingBlackbox) {
      this.pendingBlackbox = false;
      for (const h of this.history.slice(0, -1)) this.out(JSON.stringify({ ...h, bb: 1 }));
    }
  }
}

function round(v: number, d: number): number {
  const m = 10 ** d;
  return Math.round(v * m) / m;
}
