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
  lock: 0 | 1;
  rsn: number;
  channels: Record<Channel, ChannelStats>;
  /** RMS of (|acc| - 9.81) */
  vib: { rms: number };
}

type S = Record<Channel, number> & { lock: 0 | 1; rsn: number };

/** Pure: aggregate a window of samples. Returns null for an empty window. */
export function computeAggregate(samples: readonly S[], ts: number): Aggregate | null {
  const n = samples.length;
  if (n === 0) return null;
  const acc = {} as Record<Channel, { sum: number; sq: number; min: number; max: number }>;
  for (const c of CHANNELS) acc[c] = { sum: 0, sq: 0, min: Infinity, max: -Infinity };
  let vibSq = 0;
  let lock: 0 | 1 = 0;
  let rsn = 0;
  for (const s of samples) {
    for (const c of CHANNELS) {
      const v = s[c];
      const a = acc[c];
      a.sum += v;
      a.sq += v * v;
      if (v < a.min) a.min = v;
      if (v > a.max) a.max = v;
    }
    const vib = Math.sqrt(s.acc_x * s.acc_x + s.acc_y * s.acc_y + s.acc_z * s.acc_z) - GRAVITY;
    vibSq += vib * vib;
    if (s.lock) lock = 1;
    if (s.rsn) rsn = s.rsn;
  }
  const channels = {} as Record<Channel, ChannelStats>;
  for (const c of CHANNELS) {
    const a = acc[c];
    channels[c] = { mean: a.sum / n, min: a.min, max: a.max, rms: Math.sqrt(a.sq / n) };
  }
  return { ts, n, lock, rsn, channels, vib: { rms: Math.sqrt(vibSq / n) } };
}
