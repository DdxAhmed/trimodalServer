import { z } from 'zod';
import type { ParsedLine, Sample } from '../types';

const MAX_LINE = 2048;

export interface ParseOptions {
  /** ADC counts at 0 A (older firmware reports amps_adc) */
  acsZeroAdc: number;
  /** sensor sensitivity in volts per ampere */
  acsVPerA: number;
}
export const DEFAULT_PARSE_OPTIONS: ParseOptions = { acsZeroAdc: 2600, acsVPerA: 0.04 };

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
  hall: num.optional(),
  ir: num.optional(),
  amps_adc: num.optional(),
  bb: z.union([z.literal(0), z.literal(1)]).optional(),
});

const statusSchema = z.object({
  status: z.enum(['boot', 'error']),
  message: z.string().default(''),
});

/**
 * Older firmware: "temperature" -> "temp"; "amps" derived from "amps_adc" when missing.
 * Mutates a fresh parsed object only, before validation.
 */
function normalize(o: Record<string, unknown>, opts: ParseOptions): void {
  if (o.temp === undefined && o.temperature !== undefined) o.temp = o.temperature;
  delete o.temperature;
  if (o.amps === undefined && typeof o.amps_adc === 'number' && Number.isFinite(o.amps_adc)) {
    const amps = ((o.amps_adc - opts.acsZeroAdc) * 3.3) / 4095 / opts.acsVPerA;
    o.amps = Math.round(amps * 1e4) / 1e4;
  }
}

/** Parse one raw line from the ESP32. Never throws. */
export function parseLine(raw: string, opts: ParseOptions = DEFAULT_PARSE_OPTIONS): ParsedLine {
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

  normalize(obj as Record<string, unknown>, opts);
  const t = telemetrySchema.safeParse(obj);
  if (!t.success) return { kind: 'bad', reason: `invalid_telemetry:${t.error.issues[0]?.path.join('.') ?? ''}` };
  const { bb, ...sample } = t.data;
  return bb === 1
    ? { kind: 'blackbox', sample: sample as Sample }
    : { kind: 'telemetry', sample: sample as Sample };
}
