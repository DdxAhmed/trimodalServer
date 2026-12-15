export interface GapResult {
  /** time_ms went backwards: the device rebooted */
  reset: boolean;
  gap: boolean;
  dt: number | null;
  /** estimated number of missing samples */
  missed: number;
}

function median(a: number[]): number {
  const b = [...a].sort((x, y) => x - y);
  const m = b.length >> 1;
  return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
}

/**
 * Detects drops from time_ms. The expected period is the median of recent
 * normal deltas; a delta above `factor` x expected is a gap.
 */
export class GapDetector {
  private last: number | null = null;
  private dts: number[] = [];
  private consecutiveGaps = 0;

  constructor(
    private readonly windowSize = 64,
    private readonly factor = 2,
    private readonly rateChangeAfter = 50,
  ) {}

  get expectedPeriodMs(): number | null {
    return this.dts.length ? median(this.dts) : null;
  }

  reset(): void {
    this.last = null;
    this.dts = [];
    this.consecutiveGaps = 0;
  }

  push(timeMs: number): GapResult {
    const prev = this.last;
    this.last = timeMs;
    if (prev === null) return { reset: false, gap: false, dt: null, missed: 0 };
    const dt = timeMs - prev;
    if (dt < 0) {
      // device rebooted (time_ms restarted): not a drop
      this.dts = [];
      this.consecutiveGaps = 0;
      return { reset: true, gap: false, dt, missed: 0 };
    }
    if (dt === 0) return { reset: false, gap: false, dt, missed: 0 };

    const expected = this.expectedPeriodMs;
    if (expected !== null && dt > this.factor * expected) {
      this.consecutiveGaps++;
      if (this.consecutiveGaps >= this.rateChangeAfter) {
        // the device really slowed down: relearn the period
        this.dts = [dt];
        this.consecutiveGaps = 0;
        return { reset: false, gap: false, dt, missed: 0 };
      }
      return { reset: false, gap: true, dt, missed: Math.max(1, Math.round(dt / expected) - 1) };
    }
    this.consecutiveGaps = 0;
    this.dts.push(dt);
    if (this.dts.length > this.windowSize) this.dts.shift();
    return { reset: false, gap: false, dt, missed: 0 };
  }
}

export interface QualitySnapshot {
  connected: boolean;
  /** true when a line arrived within the last 2 s */
  receiving: boolean;
  last_line_at: number | null;
  last_sample_at: number | null;
  /** nominal rate of the firmware profile (aug4a: 500), null when the profile has none */
  expected_rate_hz: number | null;
  /** real device rate, from the median time_ms delta */
  sample_rate_hz: number | null;
  /** samples actually received per second of device time (lower than sample_rate_hz when dropping) */
  effective_rate_hz: number | null;
  expected_period_ms: number | null;
  lines_total: number;
  samples_total: number;
  bad_lines: number;
  gaps: number;
  samples_dropped: number;
  device_resets: number;
  last_gap: { at: number; dt_ms: number; missed: number } | null;
}

export class DataQuality {
  readonly detector = new GapDetector();
  constructor(private readonly expectedRateHz: number | null = null) {}
  connected = false;
  linesTotal = 0;
  samplesTotal = 0;
  badLines = 0;
  gaps = 0;
  samplesDropped = 0;
  deviceResets = 0;
  lastLineAt: number | null = null;
  lastSampleAt: number | null = null;
  lastGap: QualitySnapshot['last_gap'] = null;
  private recent: number[] = [];
  private recentHead = 0;

  onLine(rx: number): void {
    this.linesTotal++;
    this.lastLineAt = rx;
  }

  onBadLine(): void {
    this.badLines++;
  }

  onSample(timeMs: number, rx: number): GapResult {
    this.samplesTotal++;
    this.lastSampleAt = rx;
    const r = this.detector.push(timeMs);
    if (r.reset) {
      this.deviceResets++;
      this.recent = [];
      this.recentHead = 0;
    }
    if (r.gap) {
      this.gaps++;
      this.samplesDropped += r.missed;
      this.lastGap = { at: rx, dt_ms: r.dt ?? 0, missed: r.missed };
    }
    this.recent.push(timeMs);
    while (this.recent.length - this.recentHead > 400) this.recentHead++;
    if (this.recentHead > 1000) {
      this.recent = this.recent.slice(this.recentHead);
      this.recentHead = 0;
    }
    return r;
  }

  snapshot(now = Date.now()): QualitySnapshot {
    const exp = this.detector.expectedPeriodMs;
    const n = this.recent.length - this.recentHead;
    let eff: number | null = null;
    if (n >= 2) {
      const span = this.recent[this.recent.length - 1] - this.recent[this.recentHead];
      if (span > 0) eff = ((n - 1) * 1000) / span;
    }
    const round = (v: number | null, d = 1) => (v === null ? null : Math.round(v * 10 ** d) / 10 ** d);
    return {
      connected: this.connected,
      receiving: this.lastLineAt !== null && now - this.lastLineAt < 2000,
      last_line_at: this.lastLineAt,
      last_sample_at: this.lastSampleAt,
      expected_rate_hz: this.expectedRateHz,
      sample_rate_hz: exp ? round(1000 / exp) : null,
      effective_rate_hz: round(eff),
      expected_period_ms: exp ? round(exp, 3) : null,
      lines_total: this.linesTotal,
      samples_total: this.samplesTotal,
      bad_lines: this.badLines,
      gaps: this.gaps,
      samples_dropped: this.samplesDropped,
      device_resets: this.deviceResets,
      last_gap: this.lastGap,
    };
  }
}
