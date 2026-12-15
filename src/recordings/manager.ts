import fs from 'node:fs';
import path from 'node:path';
import archiver from 'archiver';
import type { Logger } from 'pino';
import type { Repo } from '../db/repo';
import type { Pipeline } from '../processing/pipeline';
import type { StoredSample } from '../types';

export interface ActiveRecording {
  id: number;
  label: string;
  started_at: number;
  file_path: string;
  samples: number;
}

/** Writes normalized telemetry (no bb/status, no lock/rsn/ir) to <dir>/<label>/run_<ts>.jsonl */
export class RecordingManager {
  private active: (ActiveRecording & { fd: number; buf: string[]; abs: string }) | null = null;
  private timer: NodeJS.Timeout | null = null;
  private flushes = 0;

  constructor(
    private readonly dir: string,
    private readonly repo: Repo,
    pipeline: Pipeline,
    private readonly log: Logger,
  ) {
    fs.mkdirSync(dir, { recursive: true });
    const n = repo.closeDanglingRecordings(Date.now());
    if (n) log.warn({ n }, 'closed recordings left open by a previous run');
    pipeline.on('sample', (s: StoredSample) => this.onSample(s));
  }

  get current(): ActiveRecording | null {
    const a = this.active;
    return a ? { id: a.id, label: a.label, started_at: a.started_at, file_path: a.file_path, samples: a.samples } : null;
  }

  start(label: string): ActiveRecording {
    if (this.active) throw Object.assign(new Error(`already recording '${this.active.label}'`), { statusCode: 409 });
    const startedAt = Date.now();
    const stamp = new Date(startedAt).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const labelDir = path.join(this.dir, label);
    fs.mkdirSync(labelDir, { recursive: true });
    let name = `run_${stamp}.jsonl`;
    for (let i = 1; fs.existsSync(path.join(labelDir, name)); i++) name = `run_${stamp}_${i}.jsonl`;
    const abs = path.join(labelDir, name);
    const rel = path.posix.join(label, name);
    const fd = fs.openSync(abs, 'a');
    const id = this.repo.createRecording(label, startedAt, rel);
    this.active = { id, label, started_at: startedAt, file_path: rel, samples: 0, fd, buf: [], abs };
    this.timer = setInterval(() => this.flush(), 250);
    this.timer.unref();
    this.log.info({ label, file: rel }, 'recording started');
    return this.current!;
  }

  stop(): (ActiveRecording & { stopped_at: number }) | null {
    const a = this.active;
    if (!a) return null;
    this.flush();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.active = null;
    fs.closeSync(a.fd);
    const stoppedAt = Date.now();
    this.repo.finishRecording(a.id, stoppedAt, a.samples);
    this.log.info({ label: a.label, samples: a.samples }, 'recording stopped');
    return { id: a.id, label: a.label, started_at: a.started_at, file_path: a.file_path, samples: a.samples, stopped_at: stoppedAt };
  }

  private onSample(s: StoredSample): void {
    const a = this.active;
    if (!a) return;
    // normalized sample, not the raw line; no lock/rsn/ir/amps_adc. hall only if the firmware sends it.
    const row: Record<string, number> = { time_ms: s.time_ms, acc_x: s.acc_x, acc_y: s.acc_y, acc_z: s.acc_z, mic: s.mic, amps: s.amps, rpm: s.rpm, temp: s.temp };
    if (s.hall !== undefined) row.hall = s.hall;
    a.buf.push(JSON.stringify(row));
    a.samples++;
  }

  /** Whole lines are written at once so readers (and the zip export) never see a torn line. */
  flush(): void {
    const a = this.active;
    if (!a || a.buf.length === 0) return;
    const text = a.buf.join('\n') + '\n';
    a.buf = [];
    try {
      fs.writeSync(a.fd, text);
      if (++this.flushes % 20 === 0) this.repo.updateRecordingSamples(a.id, a.samples);
    } catch (err) {
      this.log.error({ err }, 'recording write failed');
    }
  }

  list() {
    const act = this.current;
    return this.repo.listRecordings().map((r) => {
      let size: number | null = null;
      try {
        size = fs.statSync(path.join(this.dir, r.file_path)).size;
      } catch {
        /* file removed */
      }
      return { ...r, samples: act?.id === r.id ? act.samples : r.samples, size_bytes: size, active: act?.id === r.id };
    });
  }

  /** One folder per label, one .jsonl per run. Returns null if there is nothing to export. */
  exportZip(label?: string): archiver.Archiver | null {
    this.flush();
    const files: { abs: string; name: string }[] = [];
    for (const d of fs.readdirSync(this.dir, { withFileTypes: true })) {
      if (!d.isDirectory() || (label && d.name !== label)) continue;
      for (const f of fs.readdirSync(path.join(this.dir, d.name))) {
        const abs = path.join(this.dir, d.name, f);
        if (f.endsWith('.jsonl') && fs.statSync(abs).size > 0) files.push({ abs, name: `${d.name}/${f}` });
      }
    }
    if (files.length === 0) return null;
    const zip = archiver('zip', { zlib: { level: 6 } });
    zip.on('error', (err) => this.log.error({ err }, 'zip export failed'));
    for (const f of files) zip.file(f.abs, { name: f.name });
    void zip.finalize();
    return zip;
  }

  close(): void {
    this.stop();
  }
}
