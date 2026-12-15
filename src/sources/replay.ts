import fs from 'node:fs';
import type { Logger } from 'pino';
import type { FirmwareProfile } from '../profile';
import { Source, type SourceInfo } from './base';

interface Entry {
  t: number | null;
  raw: string;
}

/** Plays a .jsonl file at its original timing (from time_ms) and loops it. Commands are not accepted. */
export class ReplaySource extends Source {
  readonly kind = 'replay' as const;
  private entries: Entry[] = [];
  private idx = 0;
  private timer: NodeJS.Timeout | null = null;
  private startedAt = 0;
  private baseT = 0;
  private loops = 0;
  private running = false;

  constructor(
    private readonly file: string,
    private readonly log: Logger,
    private readonly profile: FirmwareProfile = 'json',
  ) {
    super();
  }

  start(): void {
    const text = fs.readFileSync(this.file, 'utf8');
    this.entries = [];
    for (const raw of text.split(/\r?\n/)) {
      if (!raw.trim()) continue;
      if (this.profile === 'aug4a' && /^time_ms\b/.test(raw)) continue; // CSV header of a recording
      let t: number | null = null;
      if (this.profile === 'aug4a' && !raw.startsWith('{')) {
        const first = Number(raw.split(',', 1)[0]);
        if (Number.isFinite(first)) t = first;
      } else {
        try {
          const o = JSON.parse(raw);
          if (typeof o?.time_ms === 'number') t = o.time_ms;
        } catch {
          /* bad lines are replayed as-is, like the real device would send them */
        }
      }
      this.entries.push({ t, raw });
    }
    if (!this.entries.some((e) => e.t !== null)) throw new Error(`replay file has no telemetry lines: ${this.file}`);
    this.log.info({ file: this.file, lines: this.entries.length }, 'replay loaded');
    this.running = true;
    this.beginLoop();
    this.timer = setInterval(() => this.pump(), 10);
    this.emit('state', true, `replay ${this.file}`);
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.emit('state', false, 'stopped');
  }

  async write(): Promise<boolean> {
    return false;
  }

  info(): SourceInfo {
    return { kind: 'replay', connected: this.running, accepts_commands: false, profile: this.profile, file: this.file, lines: this.entries.length, loops: this.loops };
  }

  private beginLoop(): void {
    this.idx = 0;
    this.startedAt = Date.now();
    this.baseT = this.entries.find((e) => e.t !== null)!.t!;
  }

  private pump(): void {
    const elapsed = Date.now() - this.startedAt;
    let lastT = this.baseT;
    while (this.idx < this.entries.length) {
      const e = this.entries[this.idx];
      const rel = (e.t ?? lastT) - this.baseT;
      if (rel > elapsed) return;
      if (e.t !== null) lastT = e.t;
      this.idx++;
      this.emit('line', e.raw);
    }
    this.loops++;
    this.beginLoop();
  }
}
