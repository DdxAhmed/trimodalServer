import { describe, expect, it } from 'vitest';
import { computeAggregate } from '../src/processing/aggregate';

const s = (o: Partial<Record<string, number | null>> = {}) => ({
  acc_x: 0, acc_y: 0, acc_z: 9.81, mic: 400, amps: 2, rpm: 1500, temp: 30, lock: 0 as 0 | 1 | null, rsn: 0 as number | null, ...o,
} as any);

describe('computeAggregate', () => {
  it('returns null for an empty window', () => {
    expect(computeAggregate([], 1)).toBeNull();
  });

  it('computes mean, min, max and rms per channel', () => {
    const a = computeAggregate([s({ amps: 1 }), s({ amps: 2 }), s({ amps: 3 }), s({ amps: 4 })], 1000)!;
    expect(a.n).toBe(4);
    expect(a.channels.amps!.mean).toBeCloseTo(2.5);
    expect(a.channels.amps!.min).toBe(1);
    expect(a.channels.amps!.max).toBe(4);
    expect(a.channels.amps!.rms).toBeCloseTo(Math.sqrt((1 + 4 + 9 + 16) / 4));
  });

  it('vibration rms is the rms of |acc| - 9.81', () => {
    // |a| = 10.81 and 8.81 -> deviations +1 and -1 -> rms 1
    const a = computeAggregate([s({ acc_z: 10.81 }), s({ acc_z: 8.81 })], 1)!;
    expect(a.vib.rms).toBeCloseTo(1, 6);
  });

  it('vibration is ~0 for a motionless sensor at 1 g', () => {
    const a = computeAggregate([s(), s(), s()], 1)!;
    expect(a.vib.rms).toBeCloseTo(0, 6);
  });

  it('uses the full 3-axis magnitude', () => {
    const a = computeAggregate([s({ acc_x: 3, acc_y: 4, acc_z: 0 })], 1)!; // |a| = 5
    expect(a.vib.rms).toBeCloseTo(Math.abs(5 - 9.81), 6);
  });

  it('carries lock (any) and the last non-zero reason', () => {
    const a = computeAggregate([s(), s({ lock: 1, rsn: 2 }), s({ lock: 1, rsn: 0 })], 1)!;
    expect(a.lock).toBe(1);
    expect(a.rsn).toBe(2);
  });
});

describe('computeAggregate with missing channels (aug4a)', () => {
  it('reports null for mic/temp/lock/rsn when the firmware never sends them', () => {
    const a = computeAggregate([s({ mic: null, temp: null, lock: null, rsn: null }), s({ mic: null, temp: null, lock: null, rsn: null })], 1)!;
    expect(a.channels.mic).toBeNull();
    expect(a.channels.temp).toBeNull();
    expect(a.lock).toBeNull();
    expect(a.rsn).toBeNull();
    expect(a.channels.amps!.mean).toBe(2);
    expect(a.n).toBe(2);
  });

  it('skips null values within a channel instead of treating them as 0', () => {
    const a = computeAggregate([s({ mic: 100 }), s({ mic: null }), s({ mic: 300 })], 1)!;
    expect(a.channels.mic!.mean).toBe(200);
    expect(a.channels.mic!.min).toBe(100);
  });
});
