import { z } from 'zod';
import { HISTORY_CHANNELS } from '../processing/aggregate';

/** epoch ms, epoch seconds (values < 1e11), or an ISO-8601 string */
export function parseTime(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? (v < 1e11 ? Math.round(v * 1000) : Math.round(v)) : null;
  if (typeof v === 'string' && v.trim() !== '') {
    if (/^-?\d+(\.\d+)?$/.test(v.trim())) return parseTime(Number(v));
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

export const zTime = z.union([z.number(), z.string()]).transform((v, ctx) => {
  const t = parseTime(v);
  if (t === null) {
    ctx.addIssue({ code: 'custom', message: 'expected epoch ms/seconds or ISO-8601 date' });
    return z.NEVER;
  }
  return t;
});

export const labelSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, 'letters, digits, _ and - only (max 64)');

export const commandBody = z
  .object({
    cmd: z.enum(['H', 'S', 'R']),
    confirm: z.boolean().optional(),
    by: z.string().trim().min(1).max(64).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.cmd === 'R') {
      if (v.confirm !== true) ctx.addIssue({ code: 'custom', path: ['confirm'], message: "must be true for cmd 'R'" });
      if (!v.by) ctx.addIssue({ code: 'custom', path: ['by'], message: "required for cmd 'R'" });
    }
  });

export const faultBody = z.object({ type: z.enum(['vibration', 'overcurrent', 'overheat']) });
export const recordingStartBody = z.object({ label: labelSchema });

export const predictionBody = z
  .object({
    ts: zTime.optional(),
    motor_id: z.union([z.string().min(1).max(64), z.number()]).transform(String).default('motor1'),
    score: z.number().finite(),
    state: z.enum(['normal', 'warning', 'stop']),
    label: z.string().max(128).default(''),
  })
  .passthrough();

const csv = (allowed: readonly string[]) =>
  z
    .string()
    .transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean))
    .pipe(z.array(z.enum(allowed as [string, ...string[]])).min(1));

export const historyQuery = z.object({
  from: zTime.optional(),
  to: zTime.optional(),
  channels: csv(HISTORY_CHANNELS).optional(),
  step: z.coerce.number().int().min(1).max(86400).optional(),
});

export const eventsQuery = z.object({
  type: z.enum(['trip', 'reset', 'status', 'serial', 'prediction_alert', 'command']).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
  before_id: z.coerce.number().int().positive().optional(),
});

export const predictionsQuery = z.object({
  from: zTime.optional(),
  to: zTime.optional(),
  motor_id: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(500),
});

export const liveQuery = z.object({ points: z.coerce.number().int().min(10).max(2000).default(200) });
export const idParam = z.object({ id: z.coerce.number().int().positive() });
export const blackboxListQuery = z.object({
  trip_event_id: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
});
