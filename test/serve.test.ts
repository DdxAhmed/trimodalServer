import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pino from 'pino';
import { afterAll, describe, expect, it } from 'vitest';
import { buildServer } from '../src/api/server';
import { createContext, stopContext } from '../src/app';
import { loadConfig } from '../src/config';

const dirs: string[] = [];
async function start(dashboardDir: string) {
  const cfg = loadConfig({ SOURCE: 'synthetic', DB_PATH: ':memory:', RECORDINGS_DIR: path.join(os.tmpdir(), 'trimodal-serve-rec'), TCP_FANOUT_PORT: '0', DASHBOARD_DIR: dashboardDir } as any);
  const ctx = await createContext(cfg, pino({ level: 'silent' }));
  const app = await buildServer(ctx);
  await app.ready();
  return { app, ctx };
}
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

describe('static serving', () => {
  it('serves the built dashboard at / and the API test page at /test', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-'));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, 'index.html'), '<html>DASHBOARD-MARKER</html>');
    const { app, ctx } = await start(dir);
    expect((await app.inject('/')).body).toContain('DASHBOARD-MARKER');
    const t = await app.inject('/test');
    expect(t.statusCode).toBe(200);
    expect(t.body).toContain('API test page');
    expect((await app.inject('/api/nope')).statusCode).toBe(404);
    await app.close();
    await stopContext(ctx);
  });

  it('falls back to the test page at / when the dashboard is not built', async () => {
    const { app, ctx } = await start(path.join(os.tmpdir(), 'no-such-dashboard-dir'));
    expect((await app.inject('/')).body).toContain('API test page');
    await app.close();
    await stopContext(ctx);
  });
});
