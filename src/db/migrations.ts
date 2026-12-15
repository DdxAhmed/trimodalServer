import { CHANNELS } from '../processing/aggregate';

const telemetryCols = [
  ...CHANNELS.flatMap((c) => [`${c}_mean REAL`, `${c}_min REAL`, `${c}_max REAL`, `${c}_rms REAL`]),
  'vib_rms REAL',
].join(',\n  ');

export const migrations: { id: number; sql: string }[] = [
  {
    id: 1,
    sql: `
CREATE TABLE telemetry_1s (
  ts INTEGER PRIMARY KEY,
  n INTEGER NOT NULL,
  lock INTEGER NOT NULL,
  rsn INTEGER NOT NULL,
  ${telemetryCols}
);

CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('trip','reset','status','serial','prediction_alert','command')),
  severity TEXT NOT NULL,
  message TEXT NOT NULL,
  data_json TEXT
);
CREATE INDEX idx_events_type_id ON events(type, id);
CREATE INDEX idx_events_ts ON events(ts);

CREATE TABLE blackbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trip_event_id INTEGER REFERENCES events(id),
  ts INTEGER NOT NULL,
  samples_json TEXT NOT NULL
);
CREATE INDEX idx_blackbox_trip ON blackbox(trip_event_id);

CREATE TABLE predictions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  motor_id TEXT NOT NULL,
  score REAL NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('normal','warning','stop')),
  label TEXT NOT NULL,
  data_json TEXT
);
CREATE INDEX idx_predictions_ts ON predictions(ts);
CREATE INDEX idx_predictions_motor ON predictions(motor_id, ts);

CREATE TABLE recordings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  stopped_at INTEGER,
  file_path TEXT NOT NULL,
  samples INTEGER NOT NULL DEFAULT 0
);
`,
  },
];
