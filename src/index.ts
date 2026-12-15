import pino from 'pino';
import { buildServer } from './api/server';
import { createContext, startContext, stopContext } from './app';
import { loadConfig } from './config';

function makeLogger(level: string) {
  let pretty = false;
  if (process.env.NODE_ENV !== 'production') {
    try {
      require.resolve('pino-pretty');
      pretty = true;
    } catch {
      /* not installed */
    }
  }
  return pino({
    level,
    ...(pretty ? { transport: { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss.l', ignore: 'pid,hostname' } } } : {}),
  });
}

async function main() {
  const cfg = loadConfig();
  const log = makeLogger(cfg.logLevel);
  log.info({ source: cfg.source, serial: cfg.serialPort, http: cfg.httpPort, tcp: cfg.tcpPort }, 'Tri-Modal backend starting');

  const ctx = await createContext(cfg, log);
  const app = await buildServer(ctx);
  await startContext(ctx);
  await app.listen({ host: cfg.httpHost, port: cfg.httpPort });
  log.info(`Test page: http://localhost:${cfg.httpPort}/   API docs: docs/API.md`);

  let closing = false;
  const shutdown = async (sig: string) => {
    if (closing) return;
    closing = true;
    log.info({ sig }, 'shutting down');
    try {
      await app.close();
      await stopContext(ctx);
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
