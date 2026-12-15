import type { Aggregate, ApiEvent, ConnState, HistoryRow, LiveSample, Prediction, Status } from './types';

/** Compact point kept for the live charts. x is the device clock (ms). */
export interface LivePoint { t: number; vib: number; amps: number; rpm: number; temp: number | null; mic: number | null }

/** 1 Hz point for the tile sparklines: vib is the RMS, the others are means */
export interface AggPoint { ts: number; vib: number; amps: number; rpm: number; temp: number | null; mic: number | null }

type Handler = () => void;
export type StoreEvent = 'status' | 'telemetry' | 'agg' | 'event' | 'prediction' | 'conn' | 'loaded';

const LIVE_WINDOW_MS = 60_000;
const KEEP_EVERY_MS = 9; // ~100 Hz is plenty for the charts (the backend sends up to 200 Hz)

class Store {
  status: Status | null = null;
  statusAt = 0;
  /** server clock minus local clock, so ages are right even if this device's clock is off */
  clockOffset = 0;
  conn: ConnState = 'connecting';
  loaded = false;
  loadError: string | null = null;
  latest: LiveSample | null = null;
  live: LivePoint[] = [];
  aggs: AggPoint[] = [];
  events: ApiEvent[] = [];
  predictions: Prediction[] = [];
  authProblem = false;
  private handlers = new Map<StoreEvent, Set<Handler>>();
  private lastKept = -Infinity;

  on(ev: StoreEvent, fn: Handler): () => void {
    let set = this.handlers.get(ev);
    if (!set) this.handlers.set(ev, (set = new Set()));
    set.add(fn);
    return () => set!.delete(fn);
  }
  emit(ev: StoreEvent): void {
    this.handlers.get(ev)?.forEach((fn) => fn());
  }

  serverNow(): number {
    return Date.now() + this.clockOffset;
  }

  setStatus(s: Status): void {
    this.status = s;
    this.statusAt = Date.now();
    this.clockOffset = s.time - Date.now();
    this.emit('status');
  }

  setConn(c: ConnState): void {
    this.conn = c;
    this.emit('conn');
  }

  addTelemetry(samples: LiveSample[]): void {
    for (const s of samples) {
      const prev = this.live[this.live.length - 1];
      if (prev && s.time_ms < prev.t) {
        this.live = []; // device rebooted: clock restarted
        this.lastKept = -Infinity;
      }
      this.latest = s;
      if (s.time_ms - this.lastKept >= KEEP_EVERY_MS) {
        this.lastKept = s.time_ms;
        this.live.push({ t: s.time_ms, vib: s.vib, amps: s.amps, rpm: s.rpm, temp: s.temp, mic: s.mic });
      }
    }
    const last = this.live[this.live.length - 1];
    if (last) {
      const cutoff = last.t - LIVE_WINDOW_MS;
      let k = 0;
      while (k < this.live.length && this.live[k].t < cutoff) k++;
      if (k > 0) this.live.splice(0, k);
    }
    this.emit('telemetry');
  }

  setLiveHistory(samples: LiveSample[]): void {
    this.live = [];
    this.lastKept = -Infinity;
    this.addTelemetry(samples);
  }

  addAgg(a: Aggregate): void {
    this.aggs.push({ ts: a.ts, vib: a.vib.rms, amps: a.channels.amps?.mean ?? 0, rpm: a.channels.rpm?.mean ?? 0, temp: a.channels.temp?.mean ?? null, mic: a.channels.mic?.mean ?? null });
    if (this.aggs.length > 60) this.aggs.splice(0, this.aggs.length - 60);
    this.emit('agg');
  }

  setAggHistory(rows: HistoryRow[]): void {
    this.aggs = rows
      .filter((r) => r.amps && r.rpm && r.vib)
      .map((r) => ({ ts: r.ts, vib: r.vib!.rms, amps: r.amps!.mean, rpm: r.rpm!.mean, temp: r.temp?.mean ?? null, mic: r.mic?.mean ?? null }))
      .slice(-60);
    this.emit('agg');
  }

  addEvent(e: ApiEvent): void {
    if (this.events.some((x) => x.id === e.id)) return;
    this.events.unshift(e);
    if (this.events.length > 200) this.events.length = 200;
    this.emit('event');
  }

  addPrediction(p: Prediction): void {
    this.predictions.unshift(p);
    if (this.predictions.length > 100) this.predictions.length = 100;
    this.emit('prediction');
  }

  get prediction(): Prediction | null {
    return this.predictions[0] ?? null;
  }

  /** motor card ids: from predictions, default motor1 (more motors can be added later) */
  get motorIds(): string[] {
    const ids = new Set<string>(this.predictions.map((p) => p.motor_id));
    if (ids.size === 0) ids.add('motor1');
    return [...ids];
  }

  /** lock/reason from the freshest source: the live sample, else /api/status */
  get motor(): { lock: 0 | 1 | null; rsn: number | null } {
    if (this.latest) return { lock: this.latest.lock, rsn: this.latest.rsn };
    return { lock: this.status?.motor.lock ?? null, rsn: this.status?.motor.rsn ?? null };
  }

  get profile() {
    return this.status?.profile ?? null;
  }

  get receiving(): boolean {
    return this.status?.quality.receiving ?? false;
  }
}

export const store = new Store();
