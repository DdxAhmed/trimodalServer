export const CHANNELS = ['acc_x', 'acc_y', 'acc_z', 'mic', 'amps', 'rpm', 'temp'] as const;
export type Channel = (typeof CHANNELS)[number];
export const HISTORY_CHANNELS = [...CHANNELS, 'vib'] as const;
export type HistoryChannel = (typeof HISTORY_CHANNELS)[number];
export const GRAVITY = 9.81;

export interface ChannelStats {
  mean: number;
  min: number;
  max: number;
  rms: number;
}

export interface Aggregate {
  /** epoch ms, end of the 1 s window */
  ts: number;
  n: number;
  /** null = the firmware does not report the relay */
  lock: 0 | 1 | null;
  rsn: number | null;
  /** null for a channel the firmware never sent in this window (mic, temp) */
  channels: Record<Channel, ChannelStats | null>;
  /** RMS of (|acc| - 9.81) */
  vib: { rms: number };
}

type S = Record<Channel, number | null> & { lock: 0 | 1 | null; rsn: number | null };

/** Pure: aggregate a window of samples. Returns null for an empty window. Null values are skipped per channel. */
export function computeAggregate(samples: readonly S[], ts: number): Aggregate | null {
  const n = samples.length;
  if (n === 0) return null;
  const acc = {} as Record<Channel, { sum: number; sq: number; min: number; max: number; n: number }>;
  for (const c of CHANNELS) acc[c] = { sum: 0, sq: 0, min: Infinity, max: -Infinity, n: 0 };
  let vibSq = 0;
  let lock: 0 | 1 | null = null;
  let rsn: number | null = null;
  for (const s of samples) {
    for (const c of CHANNELS) {
      const v = s[c];
      if (v === null) continue;
      const a = acc[c];
      a.n++;
      a.sum += v;
      a.sq += v * v;
      if (v < a.min) a.min = v;
      if (v > a.max) a.max = v;
    }
    const ax = s.acc_x as number, ay = s.acc_y as number, az = s.acc_z as number;
    const vib = Math.sqrt(ax * ax + ay * ay + az * az) - GRAVITY;
    vibSq += vib * vib;
    if (s.lock !== null) lock = s.lock || lock === 1 ? 1 : 0;
    if (s.rsn) rsn = s.rsn;
    else if (s.rsn === 0 && rsn === null) rsn = 0;
  }
  const channels = {} as Record<Channel, ChannelStats | null>;
  for (const c of CHANNELS) {
    const a = acc[c];
    channels[c] = a.n === 0 ? null : { mean: a.sum / a.n, min: a.min, max: a.max, rms: Math.sqrt(a.sq / a.n) };
  }
  return { ts, n, lock, rsn, channels, vib: { rms: Math.sqrt(vibSq / n) } };
}
