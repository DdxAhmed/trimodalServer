// Types mirror docs/API.md. Keep in sync with the backend contract.

export type Severity = 'info' | 'warning' | 'error' | 'critical';
export type EventType = 'trip' | 'reset' | 'status' | 'serial' | 'prediction_alert' | 'command';
export type PredState = 'normal' | 'warning' | 'stop';
export type ChannelKey = 'acc_x' | 'acc_y' | 'acc_z' | 'mic' | 'amps' | 'rpm' | 'temp' | 'vib';

/** Telemetry sample as sent by /api/live and the WS `telemetry` message. */
export interface LiveSample {
  ts: number;
  time_ms: number;
  acc_x: number;
  acc_y: number;
  acc_z: number;
  vib: number;
  /** null = the firmware does not send this channel */
  mic: number | null;
  amps: number;
  rpm: number;
  temp: number | null;
  /** null = relay state unknown (firmware does not report it) */
  lock: 0 | 1 | null;
  rsn: number | null;
  hall?: number;
  ir?: number;
  amps_adc?: number;
}

export interface Profile {
  name: 'json' | 'aug4a';
  expected_rate_hz: number | null;
  commands_supported: boolean;
  relay_reported: boolean;
  missing_channels: string[];
  acc_unit: 'm/s^2' | 'g';
}

export interface Quality {
  expected_rate_hz: number | null;
  connected: boolean;
  receiving: boolean;
  last_line_at: number | null;
  last_sample_at: number | null;
  sample_rate_hz: number | null;
  effective_rate_hz: number | null;
  expected_period_ms: number | null;
  lines_total: number;
  samples_total: number;
  bad_lines: number;
  gaps: number;
  samples_dropped: number;
  device_resets: number;
  last_gap: { at: number; dt_ms: number; missed: number } | null;
}

export interface SourceInfo {
  kind: 'serial' | 'replay' | 'synthetic';
  connected: boolean;
  accepts_commands: boolean;
  [k: string]: unknown;
}

export interface ActiveRecording {
  id: number;
  label: string;
  started_at: number;
  file_path: string;
  samples: number;
}

export interface Status {
  time: number;
  uptime_s: number;
  version: string;
  source: SourceInfo;
  profile: Profile;
  serial: { port: string | null; baud: number; connected: boolean; last_error: string | null; reconnect_attempts: number } | null;
  quality: Quality;
  motor: { lock: 0 | 1 | null; rsn: number | null; reason: string | null; age_ms: number | null };
  recording: ActiveRecording | null;
  clients: { ws: number; tcp: number };
}

export interface ChannelStats { mean: number; min: number; max: number; rms: number }

/** WS `agg` message and `/api/history` rows (history rows only include the requested channels). */
export interface Aggregate {
  ts: number;
  n: number;
  lock: 0 | 1 | null;
  rsn: number | null;
  channels: Record<Exclude<ChannelKey, 'vib'>, ChannelStats | null>;
  vib: { rms: number };
}

export type HistoryRow = {
  ts: number;
  n: number;
  lock: number | null;
  rsn: number | null;
} & Partial<Record<Exclude<ChannelKey, 'vib'>, ChannelStats | null>> & { vib?: { rms: number } };

export interface HistoryResponse {
  from: number;
  to: number;
  channels: ChannelKey[];
  step_s: number;
  count: number;
  rows: HistoryRow[];
}

export interface ApiEvent {
  id: number;
  ts: number;
  type: EventType;
  severity: Severity;
  message: string;
  data: unknown;
}

export interface Prediction {
  id?: number;
  ts: number;
  motor_id: string;
  score: number;
  state: PredState;
  label: string;
  data: Record<string, unknown> | null;
}

export interface LiveResponse {
  now: number;
  latest: LiveSample | null;
  latest_age_ms: number | null;
  last_10s: LiveSample[];
  raw_count_10s: number;
  prediction: Prediction | null;
}

export interface BlackboxSample {
  time_ms: number;
  acc_x: number;
  acc_y: number;
  acc_z: number;
  mic: number;
  amps: number;
  rpm: number;
  temp: number;
  lock: number;
  rsn: number;
}
export interface BlackboxMeta { id: number; trip_event_id: number | null; ts: number; n: number }
export interface Blackbox { id: number; trip_event_id: number | null; ts: number; samples: BlackboxSample[] }

export interface RecordingRow {
  id: number;
  label: string;
  started_at: number;
  stopped_at: number | null;
  file_path: string;
  samples: number;
  size_bytes: number | null;
  active: boolean;
}

export type WsMessage =
  | { type: 'telemetry'; data: LiveSample[] }
  | { type: 'agg'; data: Aggregate }
  | { type: 'event'; data: ApiEvent }
  | { type: 'prediction'; data: Prediction }
  | { type: 'status'; data: Status };

export type ConnState = 'connecting' | 'open' | 'reconnecting';
