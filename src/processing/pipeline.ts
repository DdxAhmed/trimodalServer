import { EventEmitter } from 'node:events';
import type { Logger } from 'pino';
import type { Repo } from '../db/repo';
import { DEFAULT_PARSE_OPTIONS, parseLine, type ParseOptions } from '../parser';
import { profileInfo } from '../profile';
import type { EventRow, EventType, PredictionRow, PredictionState, Sample, Severity, StoredSample } from '../types';
import { computeAggregate, GRAVITY, type Aggregate } from './aggregate';
import { DataQuality } from './quality';
import { reasonText } from './reasons';
import { RingBuffer } from './ring';
import { BlackboxGrouper, TripDetector, type BlackboxGroup } from './trips';

/**
 * Everything after the source: parse -> ring buffer, quality, trips, blackbox,
 * 1 s aggregation, predictions. Emits: 'sample', 'agg', 'event', 'prediction'.
 */
export class Pipeline extends EventEmitter {
  readonly ring = new RingBuffer(60_000);
  readonly quality: DataQuality;
  private readonly trips = new TripDetector();
  private readonly bb = new BlackboxGrouper(300);
  private seq = 0;
  private lastAggSeq = 0;
  private lastAggTs = 0;
  private lastTrip: { eventId: number; at: number } | null = null;
  private lastGapLog = 0;
  private readonly predState = new Map<string, PredictionState>();
  private latestPred: PredictionRow | null = null;
  private timers: NodeJS.Timeout[] = [];

  constructor(
    private readonly repo: Repo,
    private readonly log: Logger,
    private readonly parseOpts: ParseOptions = DEFAULT_PARSE_OPTIONS,
  ) {
    super();
    this.quality = new DataQuality(profileInfo(parseOpts.profile).expected_rate_hz);
    this.latestPred = repo.latestPrediction();
  }

  start(): void {
    this.timers.push(setInterval(() => this.tickAggregate(), 1000));
    this.timers.push(setInterval(() => this.pollBlackbox(), 100));
    const purge = () => {
      try {
        const n = this.repo.purgeTelemetry();
        if (n) this.log.info({ deleted: n }, 'telemetry_1s retention purge');
      } catch (err) {
        this.log.error({ err }, 'retention purge failed');
      }
    };
    purge();
    this.timers.push(setInterval(purge, 3600_000));
    for (const t of this.timers) t.unref();
  }

  stop(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    const g = this.bb.flush();
    if (g) this.saveBlackbox(g);
  }

  // ---------------------------------------------------------------- lines
  handleLine(raw: string, rx = Date.now()): void {
    if (raw.trim().length === 0) return;
    this.quality.onLine(rx);
    const p = parseLine(raw, this.parseOpts);
    switch (p.kind) {
      case 'telemetry':
        this.onTelemetry(p.sample, rx);
        break;
      case 'blackbox': {
        const done = this.bb.push(p.sample, rx);
        if (done) this.saveBlackbox(done);
        break;
      }
      case 'status':
        if (p.status === 'boot') {
          this.trips.reset();
          this.quality.detector.reset();
        }
        this.addEvent({
          type: 'status',
          severity: p.status === 'error' ? 'error' : 'info',
          message: `ESP32 ${p.status}: ${p.message}`,
          data: { status: p.status, message: p.message },
        });
        break;
      case 'bad':
        this.quality.onBadLine();
        this.log.debug({ reason: p.reason, line: raw.length > 200 ? raw.slice(0, 200) + '…' : raw }, 'bad line');
        break;
    }
  }

  private onTelemetry(sample: Sample, rx: number): void {
    const g = this.quality.onSample(sample.time_ms, rx);
    if (g.gap && rx - this.lastGapLog > 10_000) {
      this.lastGapLog = rx;
      this.log.warn({ dt_ms: g.dt, missed: g.missed }, 'sample gap (further gaps within 10 s are only counted)');
    }
    const stored: StoredSample = {
      ...sample,
      seq: ++this.seq,
      rx,
      vib: Math.hypot(sample.acc_x, sample.acc_y, sample.acc_z) - GRAVITY,
    };
    this.ring.push(stored);

    // lock is null when the firmware does not report the relay: no trip/reset detection then
    const tr = sample.lock === null ? null : this.trips.push(sample.lock);
    if (tr === 'trip') {
      const ev = this.addEvent({
        type: 'trip',
        severity: 'critical',
        message: `Motor trip: ${reasonText(sample.rsn ?? 0)}`,
        data: { rsn: sample.rsn, reason: reasonText(sample.rsn ?? 0), sample },
      });
      this.lastTrip = { eventId: ev.id, at: rx };
    } else if (tr === 'reset') {
      this.addEvent({ type: 'reset', severity: 'info', message: 'Latch released (lock 1 -> 0)', data: { sample } });
    }
    this.emit('sample', stored);
  }

  // ------------------------------------------------------------ blackbox
  private pollBlackbox(): void {
    const g = this.bb.poll(Date.now());
    if (g) this.saveBlackbox(g);
  }

  private saveBlackbox(g: BlackboxGroup): void {
    try {
      const linked = this.lastTrip && g.startedAt - this.lastTrip.at < 30_000 ? this.lastTrip.eventId : null;
      const id = this.repo.insertBlackbox(linked, g.startedAt, g.samples);
      this.addEvent({
        type: 'status',
        severity: 'info',
        message: `Blackbox recorded (${g.samples.length} samples)`,
        data: { blackbox_id: id, trip_event_id: linked, samples: g.samples.length },
      });
    } catch (err) {
      this.log.error({ err }, 'saving blackbox failed');
    }
  }

  // --------------------------------------------------------- aggregation
  tickAggregate(now = Date.now()): Aggregate | null {
    const samples = this.ring.since(this.lastAggSeq);
    if (samples.length === 0) return null;
    this.lastAggSeq = samples[samples.length - 1].seq;
    let ts = Math.floor(now / 1000) * 1000;
    if (ts <= this.lastAggTs) ts = this.lastAggTs + 1000;
    this.lastAggTs = ts;
    const agg = computeAggregate(samples, ts);
    if (!agg) return null;
    try {
      this.repo.insertAggregate(agg);
    } catch (err) {
      this.log.error({ err }, 'storing aggregate failed');
    }
    this.emit('agg', agg);
    return agg;
  }

  // -------------------------------------------------------------- events
  addEvent(e: { type: EventType; severity: Severity; message: string; data?: unknown; ts?: number }): EventRow {
    const ev = this.repo.insertEvent({ ts: e.ts ?? Date.now(), ...e });
    this.log.info({ event: ev.type, severity: ev.severity }, ev.message);
    this.emit('event', ev);
    return ev;
  }

  onSourceState(connected: boolean, detail?: string): void {
    if (this.quality.connected === connected) return;
    this.quality.connected = connected;
    this.addEvent({
      type: 'serial',
      severity: connected ? 'info' : 'warning',
      message: connected ? `Source connected${detail ? `: ${detail}` : ''}` : `Source disconnected${detail ? `: ${detail}` : ''}`,
      data: { connected, detail },
    });
  }

  // --------------------------------------------------------- predictions
  addPrediction(p: PredictionRow): PredictionRow {
    const prev = this.predState.get(p.motor_id) ?? this.repo.latestPrediction(p.motor_id)?.state ?? 'normal';
    this.predState.set(p.motor_id, p.state);
    this.repo.insertPrediction(p);
    this.latestPred = p;
    this.emit('prediction', p);
    if (p.state !== prev && (p.state === 'warning' || p.state === 'stop')) {
      this.addEvent({
        type: 'prediction_alert',
        severity: p.state === 'stop' ? 'critical' : 'warning',
        message: `AI ${p.state.toUpperCase()} on ${p.motor_id}: ${p.label} (score ${p.score.toFixed(2)})`,
        data: { ...p, previous_state: prev },
        ts: p.ts,
      });
    }
    return p;
  }

  get latestPrediction(): PredictionRow | null {
    return this.latestPred;
  }
}
