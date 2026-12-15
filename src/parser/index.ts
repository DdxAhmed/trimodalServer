import { z } from 'zod';
import type { ParsedLine, Sample } from '../types';

const MAX_LINE = 2048;

const num = z.number().finite();
const telemetrySchema = z.object({
  time_ms: num,
  acc_x: num,
  acc_y: num,
  acc_z: num,
  mic: num,
  amps: num,
  rpm: num,
  temp: num,
  // recordings drop lock/rsn, so they must be optional for replay
  lock: z.union([z.literal(0), z.literal(1)]).default(0),
  rsn: z.number().int().min(0).max(255).default(0),
  bb: z.union([z.literal(0), z.literal(1)]).optional(),
});

const statusSchema = z.object({
  status: z.enum(['boot', 'error']),
  message: z.string().default(''),
});

/** Parse one raw line from the ESP32. Never throws. */
export function parseLine(raw: string): ParsedLine {
  const line = raw.trim();
  if (line.length === 0) return { kind: 'bad', reason: 'empty' };
  if (line.length > MAX_LINE) return { kind: 'bad', reason: 'too_long' };
  if (line[0] !== '{') return { kind: 'bad', reason: 'not_json_object' };

  let obj: unknown;
  try {
    obj = JSON.parse(line);
  } catch {
    return { kind: 'bad', reason: 'invalid_json' };
  }
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return { kind: 'bad', reason: 'not_object' };

  if ('status' in obj) {
    const s = statusSchema.safeParse(obj);
    return s.success
      ? { kind: 'status', status: s.data.status, message: s.data.message }
      : { kind: 'bad', reason: 'invalid_status' };
  }

  const t = telemetrySchema.safeParse(obj);
  if (!t.success) return { kind: 'bad', reason: `invalid_telemetry:${t.error.issues[0]?.path.join('.') ?? ''}` };
  const { bb, ...sample } = t.data;
  return bb === 1
    ? { kind: 'blackbox', sample: sample as Sample }
    : { kind: 'telemetry', sample: sample as Sample };
}
