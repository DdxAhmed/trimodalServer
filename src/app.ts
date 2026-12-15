import type { Logger } from 'pino';
import type { Config } from './config';
import { openDb, type Db } from './db';
import { Repo } from './db/repo';
import { Pipeline } from './processing/pipeline';
import { reasonText } from './processing/reasons';
import { RecordingManager } from './recordings/manager';
import { CommandService } from './serial/commands';
import { TcpFanout } from './serial/tcpFanout';
import { createSource, type Source } from './sources';
import type { WsHub } from './ws/hub';

export interface AppContext {
  cfg: Config;
  log: Logger;
  db: Db;
  repo: Repo;
  pipeline: Pipeline;
  source: Source;
  commands: CommandService;
  fanout: TcpFanout;
  recorder: RecordingManager;
  startedAt: number;
  hub?: WsHub;
  stopHeartbeat?: () => void;
}

/** Wires source -> (fan-out, pipeline) and everything the API needs. Does not listen on HTTP. */
export async function createContext(cfg: Config, log: Logger): Promise<AppContext> {
  const db = openDb(cfg.dbPath);
  const repo = new Repo(db);
  const pipeline = new Pipeline(repo, log.child({ mod: 'pipeline' }), { acsZeroAdc: cfg.acsZeroAdc, acsVPerA: cfg.acsVPerA });
  const source = createSource(cfg, log);
  const commands = new CommandService(source, pipeline, log.child({ mod: 'cmd' }));
  const recorder = new RecordingManager(cfg.recordingsDir, repo, pipeline, log.child({ mod: 'rec' }));

  const fanout = new TcpFanout(
    cfg.tcpHost,
    cfg.tcpPort,
    (cmd, client) => void commands.send(cmd, { via: cmd === 'H' ? 'heartbeat' : 'tcp', by: `tcp:${client}` }),
    log.child({ mod: 'tcp' }),
  );

  source.on('line', (raw: string) => {
    fanout.broadcast(raw);
    pipeline.handleLine(raw);
  });
  source.on('state', (connected: boolean, detail?: string) => pipeline.onSourceState(connected, detail));

  return { cfg, log, db, repo, pipeline, source, commands, fanout, recorder, startedAt: Date.now() };
}

export function buildStatus(ctx: AppContext) {
  const now = Date.now();
  const info = ctx.source.info();
  const last = ctx.pipeline.ring.latest();
  return {
    time: now,
    uptime_s: Math.round((now - ctx.startedAt) / 1000),
    version: ctx.cfg.version,
    source: info,
    serial:
      info.kind === 'serial'
        ? { port: info.port, baud: info.baud, connected: info.connected, last_error: info.last_error, reconnect_attempts: info.reconnect_attempts }
        : null,
    quality: ctx.pipeline.quality.snapshot(now),
    motor: last
      ? { lock: last.lock, rsn: last.rsn, reason: reasonText(last.rsn), age_ms: now - last.rx }
      : { lock: null, rsn: null, reason: null, age_ms: null },
    recording: ctx.recorder.current,
    clients: { ws: ctx.hub?.clientCount ?? 0, tcp: ctx.fanout.clientCount },
  };
}

export async function startContext(ctx: AppContext): Promise<void> {
  await ctx.fanout.start();
  ctx.pipeline.start();
  await ctx.source.start();
  if (ctx.cfg.sendHeartbeat) {
    ctx.stopHeartbeat = ctx.commands.startHeartbeat();
  }
}

export async function stopContext(ctx: AppContext): Promise<void> {
  ctx.stopHeartbeat?.();
  ctx.recorder.close();
  await ctx.source.stop();
  await ctx.fanout.stop();
  ctx.pipeline.stop();
  ctx.hub?.close();
  ctx.db.close();
}
