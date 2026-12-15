import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import pino from 'pino';
import { afterAll, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { buildServer } from '../src/api/server';
import { createContext, stopContext } from '../src/app';
import { loadConfig } from '../src/config';
import { openDb, runMigrations } from '../src/db';
import { migrations } from '../src/db/migrations';
import { Repo } from '../src/db/repo';
import { Pipeline } from '../src/processing/pipeline';
import { RecordingManager } from '../src/recordings/manager';
import { StreamStarter } from '../src/serial/streamStarter';
import { SyntheticSource } from '../src/sources/synthetic';

const log = pino({ level: 'silent' });
const tmp: string[] = [];
const mk = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'aug-'));
  tmp.push(d);
  return d;
};
afterAll(() => tmp.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

describe('config', () => {
  const base = { SOURCE: 'synthetic', DB_PATH: ':memory:' } as any;
  it('defaults to the json profile at 921600 baud', () => {
    const c = loadConfig(base);
    expect([c.profile, c.baud, c.sendHeartbeat]).toEqual(['json', 921600, true]);
  });
  it('aug4a defaults BAUD to 230400 and ignores SEND_HEARTBEAT', () => {
    const c = loadConfig({ ...base, FIRMWARE_PROFILE: 'aug4a', SEND_HEARTBEAT: 'true' });
    expect([c.profile, c.baud, c.sendHeartbeat]).toEqual(['aug4a', 230400, false]);
  });
  it('an explicit BAUD wins', () => {
    expect(loadConfig({ ...base, FIRMWARE_PROFILE: 'aug4a', BAUD: '115200' }).baud).toBe(115200);
  });
});

describe('StreamStarter', () => {
  function setup() {
    let t = 10_000;
    const sent: number[] = [];
    const s = new StreamStarter(async () => (sent.push(t), true), log, 3000, () => t);
    return { s, sent, adv: (ms: number) => (t += ms) };
  }
  it("sends 'S' when the port opens", () => {
    const { s, sent } = setup();
    s.onConnected();
    expect(sent).toHaveLength(1);
  });
  it("sends 'S' again after every boot line", () => {
    const { s, sent, adv } = setup();
    s.onConnected();
    adv(5000);
    s.onLine('1,0,0,1,1500,0,0');
    s.onLine('{"status":"boot","message":"System ready"}');
    expect(sent).toHaveLength(2);
    adv(5000);
    s.onLine('{"status":"boot","message":"System ready"}');
    expect(sent).toHaveLength(3);
  });
  it('collapses open + boot arriving together', () => {
    const { s, sent, adv } = setup();
    s.onConnected();
    adv(50);
    s.onLine('{"status":"boot","message":"x"}');
    expect(sent).toHaveLength(1);
  });
  it("re-sends after 3 s without data, and not while data flows", () => {
    const { s, sent, adv } = setup();
    s.onConnected();
    for (let i = 0; i < 10; i++) {
      adv(1000);
      s.onLine('1,0,0,1,1500,0,0');
      s.tick();
    }
    expect(sent).toHaveLength(1);
    adv(3100);
    s.tick();
    expect(sent).toHaveLength(2);
    adv(1000);
    s.tick(); // still silent but not 3 s since the last 'S'
    expect(sent).toHaveLength(2);
    adv(2100);
    s.tick();
    expect(sent).toHaveLength(3);
  });
  it('status lines are not data', () => {
    const { s, sent, adv } = setup();
    s.onConnected();
    adv(2000);
    s.onLine('{"status":"error","message":"imu"}');
    adv(1100);
    s.tick();
    expect(sent).toHaveLength(2);
  });
  it('does nothing while disconnected', () => {
    const { s, sent, adv } = setup();
    s.onConnected();
    s.onDisconnected();
    adv(10_000);
    s.tick();
    expect(sent).toHaveLength(1);
  });
});

describe('synthetic aug4a device', () => {
  it('streams nothing until it gets S, then CSV from time 0, and understands no other command', async () => {
    const src = new SyntheticSource(log, 'aug4a');
    const lines: string[] = [];
    src.on('line', (l: string) => lines.push(l));
    src.start(); // emits boot; the starter sends 'S' on connect / boot
    await new Promise((r) => setTimeout(r, 400));
    const csv = lines.filter((l) => !l.startsWith('{'));
    expect(lines[0]).toContain('"boot"');
    expect(csv.length).toBeGreaterThan(100); // ~500 Hz
    expect(csv[0].split(',')).toHaveLength(7);
    expect(Number(csv[0].split(',')[0])).toBeLessThan(10);
    expect(await src.write('S')).toBe(false); // no public commands
    expect(src.info().accepts_commands).toBe(false);
    await src.stop();
  });
});

describe('API with the aug4a profile', () => {
  it('POST /api/command returns 409 not_supported_by_firmware and nothing is sent', async () => {
    const cfg = loadConfig({ SOURCE: 'synthetic', FIRMWARE_PROFILE: 'aug4a', DB_PATH: ':memory:', RECORDINGS_DIR: mk(), TCP_FANOUT_PORT: '0' } as any);
    const ctx = await createContext(cfg, log);
    const app = await buildServer(ctx);
    await app.ready();
    for (const body of [{ cmd: 'S' }, { cmd: 'R', confirm: true, by: 'x' }, { cmd: 'H' }]) {
      const r = await app.inject({ method: 'POST', url: '/api/command', payload: body });
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toBe('not_supported_by_firmware');
    }
    const st = (await app.inject('/api/status')).json();
    expect(st.profile).toMatchObject({ name: 'aug4a', expected_rate_hz: 500, commands_supported: false, relay_reported: false });
    expect(st.quality.expected_rate_hz).toBe(500);
    expect(st.motor.lock).toBeNull();
    expect((await app.inject({ method: 'POST', url: '/api/sim/fault', payload: { type: 'overheat' } })).statusCode).toBe(409);
    await app.close();
    await stopContext(ctx);
  });

  it('the TCP fan-out sends the CSV header first, forwards raw lines, and never forwards S to the device', async () => {
    const cfg = loadConfig({ SOURCE: 'synthetic', FIRMWARE_PROFILE: 'aug4a', DB_PATH: ':memory:', RECORDINGS_DIR: mk(), TCP_FANOUT_PORT: '0' } as any);
    const ctx = await createContext(cfg, log);
    await ctx.fanout.start();
    const port = ctx.fanout.address!.port;
    let writes = 0;
    ctx.source.write = async () => (writes++, true);
    const got: string[] = [];
    const sock = net.connect(port, '127.0.0.1');
    sock.setEncoding('utf8');
    let buf = '';
    sock.on('data', (d: string) => {
      buf += d;
      const parts = buf.split('\n');
      buf = parts.pop()!;
      got.push(...parts);
    });
    await new Promise((r) => sock.once('connect', r));
    await new Promise((r) => setTimeout(r, 50));
    ctx.fanout.broadcast('1,0.1,0.2,0.3,1500,0.5,10');
    sock.write('S\nH\nR\n');
    await new Promise((r) => setTimeout(r, 150));
    expect(got[0]).toBe('time_ms,acc_x,acc_y,acc_z,hall,amps,rpm');
    expect(got[1]).toBe('1,0.1,0.2,0.3,1500,0.5,10');
    expect(writes).toBe(0);
    sock.destroy();
    await ctx.fanout.stop();
    ctx.db.close();
  });
});

describe('aug4a recordings', () => {
  it('writes <label>/run_*.csv with the exact header, acc in g, no lock/rsn', () => {
    const repo = new Repo(openDb(':memory:'));
    const p = new Pipeline(repo, log, { acsZeroAdc: 2600, acsVPerA: 0.04, profile: 'aug4a' });
    const dir = mk();
    const rec = new RecordingManager(dir, repo, p, log, 'aug4a');
    const r = rec.start('imbalance');
    p.handleLine('{"status":"boot","message":"System ready"}');
    p.handleLine('123456,0.0123,-0.0056,1.0012,1535,0.123,0');
    p.handleLine('123458,0.0100,-0.0050,1.0000,1536,0.124,12');
    p.handleLine('garbage');
    rec.stop();
    expect(r.file_path).toMatch(/^imbalance\/run_.*\.csv$/);
    const lines = fs.readFileSync(path.join(dir, r.file_path), 'utf8').trim().split('\n');
    expect(lines).toEqual(['time_ms,acc_x,acc_y,acc_z,hall,amps,rpm', '123456,0.0123,-0.0056,1.0012,1535,0.123,0', '123458,0.01,-0.005,1,1536,0.124,12']);
  });

  it('exports only .csv files, one folder per label', async () => {
    const repo = new Repo(openDb(':memory:'));
    const p = new Pipeline(repo, log, { acsZeroAdc: 2600, acsVPerA: 0.04, profile: 'aug4a' });
    const dir = mk();
    fs.mkdirSync(path.join(dir, 'old'));
    fs.writeFileSync(path.join(dir, 'old', 'run_legacy.jsonl'), '{"a":1}\n');
    const rec = new RecordingManager(dir, repo, p, log, 'aug4a');
    rec.start('normal');
    p.handleLine('1,0,0,1,1500,0.1,0');
    rec.stop();
    const zip = rec.exportZip()!;
    const chunks: Buffer[] = [];
    await new Promise<void>((res) => (zip.on('data', (c: Buffer) => chunks.push(c)), zip.on('end', () => res())));
    const text = Buffer.concat(chunks).toString('latin1');
    expect(text).toMatch(/normal\/run_.*\.csv/);
    expect(text).not.toContain('.jsonl');
  });
});

describe('pipeline without relay information', () => {
  it('never creates trip/reset events when lock is null, and keeps resets out of gaps', () => {
    const repo = new Repo(openDb(':memory:'));
    const p = new Pipeline(repo, log, { acsZeroAdc: 2600, acsVPerA: 0.04, profile: 'aug4a' });
    for (let i = 0; i < 100; i++) p.handleLine(`${i * 2},0,0,1,1500,0.5,1000`);
    p.handleLine('0,0,0,1,1500,0.5,1000'); // 'S' again: time_ms restarts
    for (let i = 1; i < 50; i++) p.handleLine(`${i * 2},0,0,1,1500,0.5,1000`);
    const q = p.quality.snapshot();
    expect(q.device_resets).toBe(1);
    expect(q.gaps).toBe(0);
    expect(q.sample_rate_hz).toBe(500);
    expect(repo.listEvents({ type: 'trip', limit: 5 })).toHaveLength(0);
    const agg = p.tickAggregate(5_000_000)!;
    expect(agg.lock).toBeNull();
    expect(agg.channels.mic).toBeNull();
    expect(agg.channels.temp).toBeNull();
    expect(repo.history(0, 9e12, ['mic', 'amps']).rows[0]).toMatchObject({ mic: null, lock: null });
  });
});

describe('migration 2', () => {
  it('keeps existing telemetry rows and makes lock/rsn nullable', () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
    db.exec(migrations[0].sql);
    db.prepare('INSERT INTO schema_migrations VALUES (1, 0)').run();
    db.prepare('INSERT INTO telemetry_1s (ts,n,lock,rsn,amps_mean) VALUES (1000,200,0,0,2.5)').run();
    runMigrations(db);
    expect(db.prepare('SELECT ts,n,lock,amps_mean FROM telemetry_1s').get()).toEqual({ ts: 1000, n: 200, lock: 0, amps_mean: 2.5 });
    db.prepare('INSERT INTO telemetry_1s (ts,n,lock,rsn) VALUES (2000,1,NULL,NULL)').run();
    expect(db.prepare('SELECT lock FROM telemetry_1s WHERE ts=2000').get()).toEqual({ lock: null });
  });
});
