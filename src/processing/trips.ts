import type { Sample } from '../types';

export type LockTransition = 'trip' | 'reset' | null;

/** Detects lock 0->1 (trip) and 1->0 (reset). The first sample only sets the baseline. */
export class TripDetector {
  private prev: 0 | 1 | null = null;
  push(lock: 0 | 1): LockTransition {
    const p = this.prev;
    this.prev = lock;
    if (p === null) return null;
    if (p === 0 && lock === 1) return 'trip';
    if (p === 1 && lock === 0) return 'reset';
    return null;
  }
  reset(): void {
    this.prev = null;
  }
}

export interface BlackboxGroup {
  startedAt: number;
  samples: Sample[];
}

/**
 * Groups "bb" lines whose arrival times are within `gapMs` of each other.
 * Pure and clock-driven: the caller passes `now` and polls for stale groups.
 */
export class BlackboxGrouper {
  private cur: (BlackboxGroup & { lastAt: number }) | null = null;
  constructor(private readonly gapMs = 300) {}

  /** Returns the previous group if this line starts a new one. */
  push(sample: Sample, now: number): BlackboxGroup | null {
    let done: BlackboxGroup | null = null;
    if (this.cur && now - this.cur.lastAt > this.gapMs) {
      done = this.take();
    }
    if (!this.cur) this.cur = { startedAt: now, samples: [], lastAt: now };
    this.cur.samples.push(sample);
    this.cur.lastAt = now;
    return done;
  }

  /** Returns the open group if it has been quiet for more than gapMs. */
  poll(now: number): BlackboxGroup | null {
    if (this.cur && now - this.cur.lastAt > this.gapMs) return this.take();
    return null;
  }

  flush(): BlackboxGroup | null {
    return this.cur ? this.take() : null;
  }

  private take(): BlackboxGroup {
    const { startedAt, samples } = this.cur!;
    this.cur = null;
    return { startedAt, samples };
  }
}
