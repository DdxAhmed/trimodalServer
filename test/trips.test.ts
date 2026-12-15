import { describe, expect, it } from 'vitest';
import { BlackboxGrouper, TripDetector } from '../src/processing/trips';
import type { Sample } from '../src/types';

const smp = (t: number): Sample => ({ time_ms: t, acc_x: 0, acc_y: 0, acc_z: 9.81, mic: 0, amps: 0, rpm: 0, temp: 0, lock: 1, rsn: 1 });

describe('TripDetector', () => {
  it('detects 0->1 only, and ignores the very first sample', () => {
    const d = new TripDetector();
    expect(d.push(1)).toBeNull(); // started while latched
    expect(d.push(1)).toBeNull();
    expect(d.push(0)).toBe('reset');
    expect(d.push(0)).toBeNull();
    expect(d.push(1)).toBe('trip');
    expect(d.push(1)).toBeNull();
  });
});

describe('BlackboxGrouper', () => {
  it('groups lines arriving within 300 ms and flushes after silence', () => {
    const g = new BlackboxGrouper(300);
    for (let i = 0; i < 100; i++) expect(g.push(smp(i), 1000 + i)).toBeNull();
    expect(g.poll(1099 + 300)).toBeNull();
    const done = g.poll(1099 + 301)!;
    expect(done.samples).toHaveLength(100);
    expect(done.startedAt).toBe(1000);
    expect(g.poll(5000)).toBeNull();
  });

  it('splits two bursts that are more than 300 ms apart', () => {
    const g = new BlackboxGrouper(300);
    g.push(smp(1), 1000);
    g.push(smp(2), 1100);
    const first = g.push(smp(3), 2000)!;
    expect(first.samples).toHaveLength(2);
    expect(g.flush()!.samples).toHaveLength(1);
  });
});
