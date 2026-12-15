import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { FirmwareProfile } from '../profile';

const bool = (def: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? def : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

const schema = z
  .object({
    SOURCE: z.enum(['serial', 'replay', 'synthetic']).default('synthetic'),
    SERIAL_PORT: z.string().optional(),
    FIRMWARE_PROFILE: z.enum(['json', 'aug4a']).default('json'),
    BAUD: z.coerce.number().int().positive().optional(),
    SEND_HEARTBEAT: bool(true),
    REPLAY_FILE: z.string().optional(),
    HTTP_HOST: z.string().default('0.0.0.0'),
    HTTP_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    CORS_ORIGINS: z
      .string()
      .default('http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://localhost:3000,http://127.0.0.1:3000'),
    TCP_FANOUT_HOST: z.string().default('127.0.0.1'),
    TCP_FANOUT_PORT: z.coerce.number().int().min(0).max(65535).default(7000),
    DB_PATH: z.string().default('./data/trimodal.db'),
    RECORDINGS_DIR: z.string().default('./data/recordings'),
    ACS_ZERO_ADC: z.coerce.number().finite().default(2600),
    ACS_V_PER_A: z.coerce.number().positive().default(0.04),
    API_KEY: z.string().optional(),
    LOG_LEVEL: z.string().default('info'),
  })
  .superRefine((v, ctx) => {
    if (v.SOURCE === 'replay' && !v.REPLAY_FILE) {
      ctx.addIssue({ code: 'custom', path: ['REPLAY_FILE'], message: 'required when SOURCE=replay' });
    }
  });

export interface Config {
  source: 'serial' | 'replay' | 'synthetic';
  serialPort?: string;
  profile: FirmwareProfile;
  baud: number;
  sendHeartbeat: boolean;
  replayFile?: string;
  httpHost: string;
  httpPort: number;
  corsOrigins: string[] | true;
  tcpHost: string;
  tcpPort: number;
  dbPath: string;
  recordingsDir: string;
  acsZeroAdc: number;
  acsVPerA: number;
  apiKey?: string;
  logLevel: string;
  rootDir: string;
  publicDir: string;
  dashboardDir: string;
  version: string;
}

function findRoot(start: string): string {
  let dir = start;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    dir = path.dirname(dir);
  }
  return process.cwd();
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${msg}`);
  }
  const v = parsed.data;
  const rootDir = findRoot(__dirname);
  let version = '0.0.0';
  try {
    version = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')).version;
  } catch {
    /* ignore */
  }
  const origins = v.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
  return {
    source: v.SOURCE,
    serialPort: v.SERIAL_PORT?.trim() || undefined,
    profile: v.FIRMWARE_PROFILE,
    baud: v.BAUD ?? (v.FIRMWARE_PROFILE === 'aug4a' ? 230400 : 921600),
    // aug4a understands no heartbeat: ignored there
    sendHeartbeat: v.SEND_HEARTBEAT && v.FIRMWARE_PROFILE === 'json',
    replayFile: v.REPLAY_FILE ? path.resolve(v.REPLAY_FILE) : undefined,
    httpHost: v.HTTP_HOST,
    httpPort: v.HTTP_PORT,
    corsOrigins: origins.includes('*') ? true : origins,
    tcpHost: v.TCP_FANOUT_HOST,
    tcpPort: v.TCP_FANOUT_PORT,
    dbPath: v.DB_PATH === ':memory:' ? v.DB_PATH : path.resolve(v.DB_PATH),
    recordingsDir: path.resolve(v.RECORDINGS_DIR),
    acsZeroAdc: v.ACS_ZERO_ADC,
    acsVPerA: v.ACS_V_PER_A,
    apiKey: v.API_KEY?.trim() || undefined,
    logLevel: v.LOG_LEVEL,
    rootDir,
    publicDir: path.join(rootDir, 'public'),
    dashboardDir: path.resolve(env.DASHBOARD_DIR || path.join(rootDir, 'dashboard', 'dist')),
    version,
  };
}
