import type { Db } from './index';
import { CHANNELS, HISTORY_CHANNELS, type Aggregate, type HistoryChannel } from '../processing/aggregate';
import type { EventRow, EventType, PredictionRow, PredictionState, Sample, Severity } from '../types';

export const RETENTION_MS = 30 * 24 * 3600 * 1000;
const STATS = ['mean', 'min', 'max', 'rms'] as const;
const MAX_HISTORY_ROWS = 5000;

export interface RecordingRow {
  id: number;
  label: string;
  started_at: number;
  stopped_at: number | null;
  file_path: string;
  samples: number;
}

const parseJson = (s: string | null): unknown => {
  if (s === null) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

const telemetryColumns = ['ts', 'n', 'lock', 'rsn', ...CHANNELS.flatMap((c) => STATS.map((s) => `${c}_${s}`)), 'vib_rms'];

export class Repo {
  private st;
  constructor(readonly db: Db) {
    this.st = {
      insTelemetry: db.prepare(
        `INSERT OR REPLACE INTO telemetry_1s (${telemetryColumns.join(',')}) VALUES (${telemetryColumns.map((c) => '@' + c).join(',')})`,
      ),
      insEvent: db.prepare('INSERT INTO events (ts,type,severity,message,data_json) VALUES (?,?,?,?,?)'),
      getEvent: db.prepare('SELECT * FROM events WHERE id = ?'),
      insBlackbox: db.prepare('INSERT INTO blackbox (trip_event_id,ts,samples_json) VALUES (?,?,?)'),
      getBlackbox: db.prepare('SELECT * FROM blackbox WHERE id = ?'),
      insPrediction: db.prepare('INSERT INTO predictions (ts,motor_id,score,state,label,data_json) VALUES (?,?,?,?,?,?)'),
      latestPredictionByMotor: db.prepare('SELECT * FROM predictions WHERE motor_id = ? ORDER BY id DESC LIMIT 1'),
      latestPrediction: db.prepare('SELECT * FROM predictions ORDER BY id DESC LIMIT 1'),
      insRecording: db.prepare('INSERT INTO recordings (label,started_at,file_path,samples) VALUES (?,?,?,0)'),
      updRecordingSamples: db.prepare('UPDATE recordings SET samples = ? WHERE id = ?'),
      stopRecording: db.prepare('UPDATE recordings SET stopped_at = ?, samples = ? WHERE id = ?'),
      closeDangling: db.prepare('UPDATE recordings SET stopped_at = ? WHERE stopped_at IS NULL'),
      listRecordings: db.prepare('SELECT * FROM recordings ORDER BY id DESC'),
      purge: db.prepare('DELETE FROM telemetry_1s WHERE ts < ?'),
    };
  }

  // ---- telemetry_1s
  insertAggregate(a: Aggregate): void {
    const row: Record<string, number | null> = { ts: a.ts, n: a.n, lock: a.lock, rsn: a.rsn, vib_rms: a.vib.rms };
    for (const c of CHANNELS) for (const s of STATS) row[`${c}_${s}`] = a.channels[c]?.[s] ?? null;
    this.st.insTelemetry.run(row);
  }

  purgeTelemetry(now = Date.now()): number {
    return this.st.purge.run(now - RETENTION_MS).changes;
  }

  history(from: number, to: number, channels: HistoryChannel[], stepS?: number) {
    const span = Math.max(0, to - from) / 1000;
    let step = stepS && stepS > 1 ? Math.ceil(stepS) : 1;
    if (span / step > MAX_HISTORY_ROWS) step = Math.ceil(span / MAX_HISTORY_ROWS);
    const cols: string[] = [];
    for (const c of channels) {
      if (c === 'vib') {
        cols.push(step > 1 ? 'SQRT(AVG(vib_rms*vib_rms)) AS vib_rms' : 'vib_rms');
        continue;
      }
      if (step > 1) {
        cols.push(
          `AVG(${c}_mean) AS ${c}_mean`,
          `MIN(${c}_min) AS ${c}_min`,
          `MAX(${c}_max) AS ${c}_max`,
          `SQRT(AVG(${c}_rms*${c}_rms)) AS ${c}_rms`,
        );
      } else cols.push(...STATS.map((s) => `${c}_${s}`));
    }
    const sql =
      step > 1
        ? `SELECT MIN(ts) AS ts, SUM(n) AS n, MAX(lock) AS lock, MAX(rsn) AS rsn, ${cols.join(', ')}
           FROM telemetry_1s WHERE ts >= ? AND ts <= ? GROUP BY CAST(ts / ${step * 1000} AS INTEGER) ORDER BY ts LIMIT ${MAX_HISTORY_ROWS + 1}`
        : `SELECT ts, n, lock, rsn, ${cols.join(', ')} FROM telemetry_1s WHERE ts >= ? AND ts <= ? ORDER BY ts LIMIT ${MAX_HISTORY_ROWS + 1}`;
    const raw = this.db.prepare(sql).all(from, to) as Record<string, number | null>[];
    const rows = raw.map((r) => {
      const o: Record<string, unknown> = { ts: r.ts, n: r.n, lock: r.lock, rsn: r.rsn };
      for (const c of channels) {
        o[c] = c === 'vib' ? { rms: r.vib_rms } : r[`${c}_mean`] === null ? null : Object.fromEntries(STATS.map((s) => [s, r[`${c}_${s}`]]));
      }
      return o;
    });
    return { step_s: step, rows };
  }

  // ---- events
  insertEvent(e: { ts: number; type: EventType; severity: Severity; message: string; data?: unknown }): EventRow {
    const info = this.st.insEvent.run(e.ts, e.type, e.severity, e.message, e.data === undefined ? null : JSON.stringify(e.data));
    return this.getEvent(Number(info.lastInsertRowid))!;
  }

  private toEvent(r: any): EventRow {
    return { id: r.id, ts: r.ts, type: r.type, severity: r.severity, message: r.message, data: parseJson(r.data_json) };
  }

  getEvent(id: number): EventRow | null {
    const r = this.st.getEvent.get(id);
    return r ? this.toEvent(r) : null;
  }

  listEvents(opts: { type?: EventType; limit: number; beforeId?: number }): EventRow[] {
    const where: string[] = [];
    const args: unknown[] = [];
    if (opts.type) (where.push('type = ?'), args.push(opts.type));
    if (opts.beforeId) (where.push('id < ?'), args.push(opts.beforeId));
    const sql = `SELECT * FROM events ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`;
    return this.db.prepare(sql).all(...args, opts.limit).map((r) => this.toEvent(r));
  }

  // ---- blackbox
  insertBlackbox(tripEventId: number | null, ts: number, samples: Sample[]): number {
    return Number(this.st.insBlackbox.run(tripEventId, ts, JSON.stringify(samples)).lastInsertRowid);
  }

  getBlackbox(id: number) {
    const r = this.st.getBlackbox.get(id) as any;
    if (!r) return null;
    return { id: r.id, trip_event_id: r.trip_event_id, ts: r.ts, samples: parseJson(r.samples_json) as Sample[] };
  }

  listBlackbox(opts: { tripEventId?: number; limit: number }) {
    const rows = this.db
      .prepare(
        `SELECT id, trip_event_id, ts, json_array_length(samples_json) AS n FROM blackbox
         ${opts.tripEventId ? 'WHERE trip_event_id = ?' : ''} ORDER BY id DESC LIMIT ?`,
      )
      .all(...(opts.tripEventId ? [opts.tripEventId] : []), opts.limit);
    return rows as { id: number; trip_event_id: number | null; ts: number; n: number }[];
  }

  // ---- predictions
  private toPrediction(r: any): PredictionRow {
    return { id: r.id, ts: r.ts, motor_id: r.motor_id, score: r.score, state: r.state, label: r.label, data: parseJson(r.data_json) as any };
  }

  insertPrediction(p: PredictionRow): void {
    this.st.insPrediction.run(p.ts, p.motor_id, p.score, p.state, p.label, p.data ? JSON.stringify(p.data) : null);
  }

  latestPrediction(motorId?: string): PredictionRow | null {
    const r = motorId ? this.st.latestPredictionByMotor.get(motorId) : this.st.latestPrediction.get();
    return r ? this.toPrediction(r) : null;
  }

  listPredictions(opts: { from: number; to: number; motorId?: string; limit: number }): PredictionRow[] {
    const sql = `SELECT * FROM predictions WHERE ts >= ? AND ts <= ? ${opts.motorId ? 'AND motor_id = ?' : ''} ORDER BY ts DESC, id DESC LIMIT ?`;
    const args = [opts.from, opts.to, ...(opts.motorId ? [opts.motorId] : []), opts.limit];
    return this.db.prepare(sql).all(...args).map((r) => this.toPrediction(r));
  }

  // ---- recordings
  createRecording(label: string, startedAt: number, filePath: string): number {
    return Number(this.st.insRecording.run(label, startedAt, filePath).lastInsertRowid);
  }
  updateRecordingSamples(id: number, samples: number): void {
    this.st.updRecordingSamples.run(samples, id);
  }
  finishRecording(id: number, stoppedAt: number, samples: number): void {
    this.st.stopRecording.run(stoppedAt, samples, id);
  }
  closeDanglingRecordings(now: number): number {
    return this.st.closeDangling.run(now).changes;
  }
  listRecordings(): RecordingRow[] {
    return this.st.listRecordings.all() as RecordingRow[];
  }
}

export { HISTORY_CHANNELS };
export type { PredictionState };
