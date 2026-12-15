import type { StoredSample } from '../types';

/** Time-bounded in-memory buffer (default 60 s of receive time). seq is strictly increasing. */
export class RingBuffer {
  private arr: StoredSample[] = [];
  private head = 0;
  constructor(private readonly maxAgeMs = 60_000) {}

  get size(): number {
    return this.arr.length - this.head;
  }

  push(s: StoredSample): void {
    this.arr.push(s);
    const cutoff = s.rx - this.maxAgeMs;
    while (this.head < this.arr.length - 1 && this.arr[this.head].rx < cutoff) this.head++;
    if (this.head > 4096 && this.head * 2 > this.arr.length) {
      this.arr = this.arr.slice(this.head);
      this.head = 0;
    }
  }

  latest(): StoredSample | null {
    return this.size ? this.arr[this.arr.length - 1] : null;
  }

  /** All samples with seq > cursor, oldest first. */
  since(seq: number): StoredSample[] {
    let lo = this.head;
    let hi = this.arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.arr[mid].seq > seq) hi = mid;
      else lo = mid + 1;
    }
    return this.arr.slice(lo);
  }

  /** Samples received within the last `ms` before `now`. */
  lastMs(ms: number, now = Date.now()): StoredSample[] {
    const cutoff = now - ms;
    let lo = this.head;
    let hi = this.arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.arr[mid].rx >= cutoff) hi = mid;
      else lo = mid + 1;
    }
    return this.arr.slice(lo);
  }
}
