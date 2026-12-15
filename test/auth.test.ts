import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from '../src/api/server';
import { createContext, stopContext } from '../src/app';
import { loadConfig } from '../src/config';

const env = { SOURCE: 'synthetic', API_KEY: 's3cret', DB_PATH: ':memory:', RECORDINGS_DIR: './data/test-rec', TCP_FANOUT_PORT: '0' };
let ctx: Awaited<ReturnType<typeof createContext>>;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  ctx = await createContext(loadConfig(env as any), pino({ level: 'silent' }));
  app = await buildServer(ctx);
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await stopContext(ctx);
});

const post = (headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url: '/api/recordings/stop', headers });

describe('API key', () => {
  it('rejects a POST without the key', async () => {
    const r = await post();
    expect(r.statusCode).toBe(401);
    expect(r.json().error).toBe('unauthorized');
  });
  it('rejects a wrong key', async () => {
    expect((await post({ 'x-api-key': 'nope' })).statusCode).toBe(401);
  });
  it('accepts the right key (reaches the handler: 409 not recording)', async () => {
    expect((await post({ 'x-api-key': 's3cret' })).statusCode).toBe(409);
  });
  it('leaves GET open', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
  });
});
