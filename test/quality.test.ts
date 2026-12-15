import { describe, expect, it } from 'vitest';
import { DataQuality, GapDetector } from '../src/processing/quality';

function feed(d: GapDetector, times: number[]) {
  return times.map((t) => d.push(t));
}

describe('GapDetector', () => {
  const steady = Array.from({ length: 20 }, (_, i) => 1000 + i * 5);

  it('reports no gaps on a steady 200 Hz stream', () => {
    const r = feed(new GapDetector(), steady);
    expect(r.some((x) => x.gap)).toBe(false);
  });

  it('learns the period (5 ms)', () => {
    const d = new GapDetector();
    feed(d, steady);
    expect(d.expectedPeriodMs).toBe(5);
  });

  it('flags a jump of more than 2x the period and estimates the missing samples', () => {
    const d = new GapDetector();
    feed(d, steady);
    const last = steady[steady.length - 1];
    const r = d.push(last + 30); // 6 periods
    expect(r.gap).toBe(true);
    expect(r.missed).toBe(5);
  });

  it('does not flag exactly 2x the period', () => {
    const d = new GapDetector();
    feed(d, steady);
    expect(d.push(steady[steady.length - 1] + 10).gap).toBe(false);
  });

  it('flags a single dropped sample (10 ms jump + 1 ms) but not jitter', () => {
    const d = new GapDetector();
    feed(d, steady);
    const last = steady[steady.length - 1];
    expect(d.push(last + 6).gap).toBe(false);
    expect(d.push(last + 6 + 11).gap).toBe(true);
  });

  it('treats time_ms going backwards as a device reset, not a gap', () => {
    const d = new GapDetector();
    feed(d, steady);
    const r = d.push(12);
    expect(r).toMatchObject({ reset: true, gap: false });
    // and relearns afterwards
    expect(feed(d, [17, 22, 27, 32]).some((x) => x.gap)).toBe(false);
  });

  it('relearns when the device genuinely slows down', () => {
    const d = new GapDetector();
    feed(d, steady);
    let t = steady[steady.length - 1];
    const res = [];
    for (let i = 0; i < 80; i++) res.push(d.push((t += 20)));
    expect(res.slice(-10).some((x) => x.gap)).toBe(false);
    expect(d.expectedPeriodMs).toBe(20);
  });
});

describe('DataQuality', () => {
  it('counts gaps, dropped samples, bad lines and resets', () => {
    const q = new DataQuality();
    let t = 0;
    for (let i = 0; i < 30; i++) q.onSample((t += 5), 1000 + i);
    q.onSample((t += 25), 2000); // 4 missing
    q.onBadLine();
    q.onBadLine();
    q.onSample(3, 2100); // reboot
    const s = q.snapshot(2100);
    expect(s.gaps).toBe(1);
    expect(s.samples_dropped).toBe(4);
    expect(s.bad_lines).toBe(2);
    expect(s.device_resets).toBe(1);
    expect(s.last_gap).toMatchObject({ dt_ms: 25, missed: 4 });
  });

  it('reports the real sample rate from time_ms', () => {
    const q = new DataQuality();
    for (let i = 0; i < 100; i++) q.onSample(i * 5, 1000 + i);
    const s = q.snapshot(1100);
    expect(s.sample_rate_hz).toBe(200);
    expect(s.effective_rate_hz).toBe(200);
  });

  it('effective rate drops when samples are lost', () => {
    const q = new DataQuality();
    for (let i = 0; i < 100; i++) if (i % 10 !== 5) q.onSample(i * 5, 1000 + i);
    const s = q.snapshot(1100);
    expect(s.sample_rate_hz).toBe(200);
    expect(s.effective_rate_hz!).toBeLessThan(190);
  });

  it('flags receiving=false when lines stop', () => {
    const q = new DataQuality();
    q.onLine(1000);
    expect(q.snapshot(1500).receiving).toBe(true);
    expect(q.snapshot(4000).receiving).toBe(false);
  });
});
