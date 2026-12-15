export interface Sample {
  time_ms: number;
  acc_x: number;
  acc_y: number;
  acc_z: number;
  /** null = the firmware does not send it */
  mic: number | null;
  amps: number;
  rpm: number;
  temp: number | null;
  /** null = relay state unknown (firmware does not report it) */
  lock: 0 | 1 | null;
  rsn: number | null;
  /** hall sensor (older firmware, aug4a) */
  hall?: number;
  /** older firmware only; informational, never used in trip logic */
  ir?: number;
  /** raw ADC reading when `amps` was derived from it */
  amps_adc?: number;
}

/** A sample as kept in memory: receive time, monotonic sequence, derived vibration. */
export interface StoredSample extends Sample {
  seq: number;
  /** wall-clock receive time (epoch ms) */
  rx: number;
  /** |acc| - 9.81 (m/s^2) */
  vib: number;
}

export type ParsedLine =
  | { kind: 'telemetry'; sample: Sample }
  | { kind: 'blackbox'; sample: Sample }
  | { kind: 'status'; status: 'boot' | 'error'; message: string }
  | { kind: 'bad'; reason: string };

export type EventType = 'trip' | 'reset' | 'status' | 'serial' | 'prediction_alert' | 'command';
export type Severity = 'info' | 'warning' | 'error' | 'critical';

export interface EventRow {
  id: number;
  ts: number;
  type: EventType;
  severity: Severity;
  message: string;
  data: unknown;
}

export type PredictionState = 'normal' | 'warning' | 'stop';

export interface PredictionRow {
  id?: number;
  ts: number;
  motor_id: string;
  score: number;
  state: PredictionState;
  label: string;
  data: Record<string, unknown> | null;
}

export type Cmd = 'H' | 'S' | 'R';
