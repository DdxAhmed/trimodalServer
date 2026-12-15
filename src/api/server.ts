import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ZodError } from 'zod';
import type { AppContext } from '../app';
import { WsHub } from '../ws/hub';
import { registerRoutes } from './routes';

export async function buildServer(ctx: AppContext): Promise<FastifyInstance> {
  const app: FastifyInstance = Fastify({ loggerInstance: ctx.log.child({ mod: 'http' }) as FastifyBaseLogger });

  await app.register(cors, { origin: ctx.cfg.corsOrigins, methods: ['GET', 'POST', 'OPTIONS'] });

  const key = ctx.cfg.apiKey ? Buffer.from(ctx.cfg.apiKey) : null;
  if (!key) ctx.log.warn('API_KEY is not set: POST endpoints are UNAUTHENTICATED');
  app.addHook('onRequest', async (req, reply) => {
    if (!key || req.method !== 'POST') return;
    const given = Buffer.from(String(req.headers['x-api-key'] ?? ''));
    if (given.length !== key.length || !timingSafeEqual(given, key)) {
      return reply.code(401).send({ error: 'unauthorized', message: 'missing or invalid X-API-Key header' });
    }
  });

  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: 'validation_error',
        issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    const status = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
    if (status >= 500) ctx.log.error({ err }, 'request failed');
    return reply.code(status).send({ error: err.code ?? (status === 500 ? 'internal_error' : 'bad_request'), message: err.message });
  });

  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not_found', message: `${req.method} ${req.url.split('?')[0]}` });
    return reply.code(404).send('Not found');
  });

  await registerRoutes(app, ctx);
  // dashboard (built by `npm run build` in dashboard/) at /, the old API test page at /test
  const hasDashboard = fs.existsSync(path.join(ctx.cfg.dashboardDir, 'index.html'));
  if (!hasDashboard) ctx.log.warn({ dir: ctx.cfg.dashboardDir }, 'dashboard is not built (cd dashboard && npm ci && npm run build): serving the API test page at / instead');
  await app.register(fastifyStatic, { root: hasDashboard ? ctx.cfg.dashboardDir : ctx.cfg.publicDir, index: 'index.html' });
  app.get('/test', (_req, reply) =>
    reply.type('text/html; charset=utf-8').send(fs.createReadStream(path.join(ctx.cfg.publicDir, 'index.html'))),
  );

  ctx.hub = new WsHub(ctx);
  ctx.hub.attach(app.server);
  return app;
}
