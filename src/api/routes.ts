import type { FastifyInstance } from 'fastify';
import { buildStatus, type AppContext } from '../app';
import { listPorts } from '../serial/serialSource';
import { SyntheticSource } from '../sources/synthetic';
import { downsample, wireSample } from '../ws/hub';
import { HISTORY_CHANNELS } from '../processing/aggregate';
import {
  blackboxListQuery,
  commandBody,
  eventsQuery,
  faultBody,
  historyQuery,
  idParam,
  liveQuery,
  predictionBody,
  predictionsQuery,
  recordingStartBody,
} from './schemas';

const httpError = (statusCode: number, code: string, message: string) => Object.assign(new Error(message), { statusCode, code });

export async function registerRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { repo, pipeline } = ctx;

  app.get('/api/health', async () => {
    ctx.db.prepare('SELECT 1').get();
    return { ok: true, uptime_s: Math.round((Date.now() - ctx.startedAt) / 1000), version: ctx.cfg.version, time: Date.now() };
  });

  app.get('/api/status', async () => buildStatus(ctx));

  app.get('/api/serial/ports', async () => ({ configured: ctx.cfg.serialPort ?? null, ports: await listPorts() }));

  app.get('/api/live', async (req) => {
    const q = liveQuery.parse(req.query);
    const now = Date.now();
    const last10 = pipeline.ring.lastMs(10_000, now);
    const latest = pipeline.ring.latest();
    return {
      now,
      latest: latest ? wireSample(latest) : null,
      latest_age_ms: latest ? now - latest.rx : null,
      last_10s: downsample(last10, q.points).map(wireSample),
      raw_count_10s: last10.length,
      prediction: pipeline.latestPrediction,
    };
  });

  app.get('/api/history', async (req) => {
    const q = historyQuery.parse(req.query);
    const to = q.to ?? Date.now();
    const from = q.from ?? to - 3600_000;
    const channels = (q.channels ?? [...HISTORY_CHANNELS]) as (typeof HISTORY_CHANNELS)[number][];
    const h = repo.history(from, to, channels, q.step);
    return { from, to, channels, step_s: h.step_s, count: h.rows.length, rows: h.rows };
  });

  app.get('/api/events', async (req) => {
    const q = eventsQuery.parse(req.query);
    return { events: repo.listEvents({ type: q.type, limit: q.limit, beforeId: q.before_id }) };
  });

  app.get('/api/blackbox', async (req) => {
    const q = blackboxListQuery.parse(req.query);
    return { blackbox: repo.listBlackbox({ tripEventId: q.trip_event_id, limit: q.limit }) };
  });

  app.get('/api/blackbox/:id', async (req) => {
    const { id } = idParam.parse(req.params);
    const bb = repo.getBlackbox(id);
    if (!bb) throw httpError(404, 'not_found', `blackbox ${id} not found`);
    return bb;
  });

  app.get('/api/predictions', async (req) => {
    const q = predictionsQuery.parse(req.query);
    const to = q.to ?? Date.now();
    const from = q.from ?? to - 3600_000;
    return { from, to, predictions: repo.listPredictions({ from, to, motorId: q.motor_id, limit: q.limit }) };
  });

  app.post('/api/predictions', async (req, reply) => {
    const body = predictionBody.parse(req.body);
    const { ts, motor_id, score, state, label, ...extra } = body;
    pipeline.addPrediction({
      ts: ts ?? Date.now(),
      motor_id,
      score,
      state,
      label,
      data: Object.keys(extra).length ? extra : null,
    });
    return reply.code(201).send({ ok: true });
  });

  app.post('/api/command', async (req, reply) => {
    const body = commandBody.parse(req.body);
    const r = await ctx.commands.send(body.cmd, { via: 'api', by: body.by ?? 'api' });
    if (!r.ok) {
      const message = r.error === 'not_supported_by_firmware' ? `Firmware profile '${ctx.cfg.profile}' accepts no commands from the Jetson` : undefined;
      return reply.code(r.status ?? 503).send({ ok: false, error: r.error, message });
    }
    return { ok: true, cmd: body.cmd };
  });

  // ---- recordings
  app.post('/api/recordings/start', async (req, reply) => {
    const { label } = recordingStartBody.parse(req.body);
    return reply.code(201).send(ctx.recorder.start(label));
  });

  app.post('/api/recordings/stop', async () => {
    const r = ctx.recorder.stop();
    if (!r) throw httpError(409, 'not_recording', 'no recording is active');
    return r;
  });

  app.get('/api/recordings', async () => ({ active: ctx.recorder.current, recordings: ctx.recorder.list() }));

  app.get('/api/recordings/export.zip', async (req, reply) => {
    const label = (req.query as { label?: string }).label;
    const zip = ctx.recorder.exportZip(label);
    if (!zip) throw httpError(404, 'no_recordings', 'nothing to export');
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    return reply
      .header('Content-Type', 'application/zip')
      .header('Content-Disposition', `attachment; filename="trimodal_dataset_${stamp}.zip"`)
      .send(zip);
  });

  // ---- simulator
  app.post('/api/sim/fault', async (req) => {
    const { type } = faultBody.parse(req.body);
    if (!(ctx.source instanceof SyntheticSource)) throw httpError(409, 'not_synthetic', `SOURCE is '${ctx.source.kind}', not 'synthetic'`);
    if (!ctx.source.supportsFault(type)) throw httpError(409, 'not_supported_by_firmware', `fault '${type}' needs a channel the '${ctx.cfg.profile}' profile does not have`);
    ctx.source.injectFault(type);
    return { ok: true, type, duration_ms: 5000 };
  });
}
