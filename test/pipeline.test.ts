import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db';
import { Repo } from '../src/db/repo';
import { Pipeline } from '../src/processing/pipeline';

const line = (t: number, o: Record<string, number> = {}) =>
  JSON.stringify({ time_ms: t, acc_x: 0, acc_y: 0, acc_z: 9.81, mic: 400, amps: 2.3, rpm: 1480, temp: 31, lock: 0, rsn: 0, ...o });

function setup() {
  const repo = new Repo(openDb(':memory:'));
  const p = new Pipeline(repo, pino({ level: 'silent' }));
  return { repo, p };
}

describe('Pipeline', () => {
  it('stores a trip event with the reason on lock 0->1', () => {
    const { repo, p } = setup();
    p.handleLine(line(0));
    p.handleLine(line(5));
    p.handleLine(line(10, { lock: 1, rsn: 1 }));
    p.handleLine(line(15, { lock: 1, rsn: 1 }));
    const trips = repo.listEvents({ type: 'trip', limit: 10 });
    expect(trips).toHaveLength(1);
    expect(trips[0].message).toContain('overcurrent');
    expect(trips[0].severity).toBe('critical');
  });

  it('links one blackbox record to the trip and keeps bb lines out of the live buffer', () => {
    const { repo, p } = setup();
    p.handleLine(line(1000));
    p.handleLine(line(1005, { lock: 1, rsn: 3 }));
    for (let i = 0; i < 100; i++) p.handleLine(line(500 + i * 5, { bb: 1 }), Date.now());
    p.stop(); // flushes the open blackbox group
    const bbs = repo.listBlackbox({ limit: 10 });
    expect(bbs).toHaveLength(1);
    expect(bbs[0].n).toBe(100);
    const trip = repo.listEvents({ type: 'trip', limit: 1 })[0];
    expect(bbs[0].trip_event_id).toBe(trip.id);
    expect(p.ring.size).toBe(2);
    expect(p.quality.snapshot().gaps).toBe(0);
  });

  it('counts bad lines and never throws', () => {
    const { p } = setup();
    expect(() => ['', 'junk', '{', '{"a":1}', '\u0000\u0001'].forEach((l) => p.handleLine(l))).not.toThrow();
    expect(p.quality.snapshot().bad_lines).toBe(4); // empty line ignored
  });

  it('stores 1 s aggregates', () => {
    const { repo, p } = setup();
    for (let i = 0; i < 200; i++) p.handleLine(line(i * 5, { amps: 2 + (i % 2) }));
    const agg = p.tickAggregate(5_000_000)!;
    expect(agg.n).toBe(200);
    expect(agg.channels.amps!.mean).toBeCloseTo(2.5);
    const h = repo.history(0, 9e12, ['amps', 'vib']);
    expect(h.rows).toHaveLength(1);
    expect((h.rows[0] as any).amps.max).toBe(3);
    expect(p.tickAggregate(6_000_000)).toBeNull(); // nothing new
  });

  it('creates an event only when the prediction state changes to warning/stop', () => {
    const { repo, p } = setup();
    const pred = (state: 'normal' | 'warning' | 'stop') => ({ ts: Date.now(), motor_id: 'm1', score: 0.9, state, label: 'imbalance', data: null });
    p.addPrediction(pred('normal'));
    p.addPrediction(pred('warning'));
    p.addPrediction(pred('warning'));
    p.addPrediction(pred('stop'));
    p.addPrediction(pred('normal'));
    const alerts = repo.listEvents({ type: 'prediction_alert', limit: 10 });
    expect(alerts.map((a) => a.severity).reverse()).toEqual(['warning', 'critical']);
    expect(repo.listPredictions({ from: 0, to: 9e12, limit: 10 })).toHaveLength(5);
  });
});

describe('Pipeline with old firmware', () => {
  it('recording rows are normalized CSV: amps/temp/hall, no lock/rsn/ir/amps_adc', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { RecordingManager } = await import('../src/recordings/manager');
    const repo = new Repo(openDb(':memory:'));
    const log = pino({ level: 'silent' });
    const p = new Pipeline(repo, log);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-'));
    const rec = new RecordingManager(dir, repo, p, log);
    const r = rec.start('normal');
    p.handleLine('{"time_ms":81863,"acc_x":1.113,"acc_y":-0.113,"acc_z":10.937,"mic":679,"hall":1506,"amps_adc":2494,"rpm":0.0,"ir":1,"temperature":19.5,"lock":0,"rsn":0}');
    rec.stop();
    expect(r.file_path.endsWith('.csv')).toBe(true);
    const [head, row] = fs.readFileSync(path.join(dir, r.file_path), 'utf8').trim().split('\n');
    expect(head).toBe('time_ms,acc_x,acc_y,acc_z,hall,amps,rpm,mic,temp');
    const f = row.split(',');
    expect(f[0]).toBe('81863');
    expect(f[4]).toBe('1506');
    expect(f[8]).toBe('19.5');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
