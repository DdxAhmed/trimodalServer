# Tri-Modal backend API

Base URL: `http://<host>:3000` (`HTTP_PORT`). All bodies and responses are JSON unless noted.
All timestamps (`ts`, `from`, `to`, `started_at`, ...) are **epoch milliseconds** (UTC) in responses.
In requests, a time may be epoch ms, epoch seconds (any number below `1e11`), or an ISO-8601 string.

Errors always look like:

```json
{ "error": "validation_error", "issues": [{ "path": "confirm", "message": "must be true for cmd 'R'" }] }
{ "error": "not_found", "message": "blackbox 9 not found" }
```

Status codes: `401` bad/missing API key, `400` validation, `404` not found, `409` conflict (already recording, wrong source), `503` device not connected.

**Authentication:** if `API_KEY` is set, every `POST` request must send `X-API-Key: <key>`; otherwise it gets `401 { "error": "unauthorized" }`. `GET` endpoints and the WebSocket are open. If `API_KEY` is empty, auth is disabled (the backend logs a warning). The TCP fan-out has no key; it is bound to loopback.

Static pages: the web dashboard is served at `/` and the API test page at `/test`.

CORS allows the origins in `CORS_ORIGINS` (default: localhost dev ports).

---

## Input formats

Current firmware sends `amps` and `temp`. Older firmware (460800 baud) sends `temperature`, `amps_adc`, `hall` and `ir`; the backend normalizes it: `temperature` becomes `temp` (only if `temp` is absent), and if `amps` is missing it is derived as
`amps = (amps_adc - ACS_ZERO_ADC) * 3.3 / 4095 / ACS_V_PER_A` (env `ACS_ZERO_ADC`, default 2600; `ACS_V_PER_A`, default 0.040). Both formats can be mixed. The TCP fan-out still forwards the raw line unchanged.

## Firmware profiles

`FIRMWARE_PROFILE=json` (default) is the format described everywhere below. `aug4a` is a CSV firmware at 230400 baud, ~500 Hz, acceleration in g (converted to m/s² by the backend), started by an `S` the backend sends, accepting no commands, with no `mic`, `temp`, `lock` or `rsn`. In that profile:
- `mic`, `temp`, `lock`, `rsn` are `null` in every message and row (live samples, WS `telemetry`/`agg`, `/api/history` rows, `/api/status` `motor`). A channel's stats object is `null` when the channel was never sent. `lock: null` means "relay state unknown": no `trip`/`reset` events are created.
- `POST /api/command` always returns `409 { "ok": false, "error": "not_supported_by_firmware" }` and nothing is sent. `SEND_HEARTBEAT` is ignored.
- `POST /api/sim/fault` with `overheat` returns `409 not_supported_by_firmware` (no temperature channel).
- `GET /api/status` has `profile` and `quality.expected_rate_hz` (see below).

## Concepts

| Field | Meaning |
|---|---|
| `lock` | 1 = relay latched, motor cut. `null` = the firmware does not report it |
| `rsn` | trip reason: 0 none, 1 overcurrent, 2 cross-domain vote, 3 stop from Jetson, 4 heartbeat lost |
| `vib` | per-sample `\|acc\| - 9.81` in m/s² (signed) |
| `hall`, `ir`, `amps_adc` | optional, only present with older firmware. `hall`/`ir` are passed through (live samples, recordings for `hall`) and never used for trips; `amps_adc` is the raw ADC value `amps` was derived from |
| channels | `acc_x acc_y acc_z mic amps rpm temp` (+ `vib` in aggregates/history) |

Event `type`: `trip | reset | status | serial | prediction_alert | command`.
Event `severity`: `info | warning | error | critical`.

---

## REST

### `GET /api/health`
```json
{ "ok": true, "uptime_s": 312, "version": "0.1.0", "time": 1797339540260 }
```

### `GET /api/status`
Source, serial link, data quality, motor state, recording, client counts. Same object as the WS `status` message.
```json
{
  "time": 1797339540594, "uptime_s": 2, "version": "0.1.0",
  "profile": { "name": "json", "expected_rate_hz": null, "commands_supported": true, "relay_reported": true, "missing_channels": [], "acc_unit": "m/s^2" },
  "source": { "kind": "serial", "connected": true, "accepts_commands": true, "port": "COM5", "baud": 921600, "reconnect_attempts": 1, "last_error": null },
  "serial": { "port": "COM5", "baud": 921600, "connected": true, "last_error": null, "reconnect_attempts": 1 },
  "quality": {
    "connected": true, "receiving": true,
    "last_line_at": 1797339540592, "last_sample_at": 1797339540592,
    "expected_rate_hz": null, "sample_rate_hz": 200, "effective_rate_hz": 199.4, "expected_period_ms": 5,
    "lines_total": 88, "samples_total": 87, "bad_lines": 0,
    "gaps": 1, "samples_dropped": 3, "device_resets": 0,
    "last_gap": { "at": 1797339530000, "dt_ms": 20, "missed": 3 }
  },
  "motor": { "lock": 0, "rsn": 0, "reason": "none", "age_ms": 2 },
  "recording": null,
  "clients": { "ws": 1, "tcp": 1 }
}
```
- `serial` is `null` unless `SOURCE=serial`. `source` carries kind-specific extras (`file`, `loops` for replay; `fault` for synthetic).
- `sample_rate_hz` is the real device rate from the median `time_ms` delta. `effective_rate_hz` is samples actually received per second of device time; it falls below `sample_rate_hz` when samples are lost.
- A **gap** is a `time_ms` jump of more than 2x the expected period. `time_ms` going backwards counts as a device reset, not a gap.
- `profile`: the firmware profile. For `aug4a`: `{ "name": "aug4a", "expected_rate_hz": 500, "commands_supported": false, "relay_reported": false, "missing_channels": ["mic","temp","lock","rsn"], "acc_unit": "g" }`. `quality.expected_rate_hz` is the profile's nominal rate (`null` for `json`).
- `receiving` is false when no line arrived for 2 s. Show "no data" from this, not from `connected`.

### `GET /api/serial/ports`
```json
{ "configured": "COM5", "ports": [ { "path": "COM5", "manufacturer": "Silicon Labs", "serial_number": null, "vendor_id": "10C4", "product_id": "EA60", "pnp_id": "...", "friendly_name": "Silicon Labs CP210x (COM5)" } ] }
```

### `GET /api/live?points=200`
Latest sample plus the last 10 s, evenly downsampled to at most `points` (10–2000, default 200), and the latest AI prediction.
```json
{
  "now": 1797339540983,
  "latest": { "ts": 1797339540980, "time_ms": 80820, "acc_x": 0.104, "acc_y": -0.061, "acc_z": 10.25, "vib": 0.44, "mic": 431.2, "amps": 2.29, "rpm": 1480.6, "temp": 31.3, "lock": 0, "rsn": 0 },
  "latest_age_ms": 3,
  "last_10s": [ { "...": "same shape as latest" } ],
  "raw_count_10s": 1998,
  "prediction": { "ts": 1797339557000, "motor_id": "m1", "score": 0.82, "state": "warning", "label": "imbalance", "data": null }
}
```
`latest` is `null` when nothing was received yet. `ts` is the backend receive time; `time_ms` is the ESP32 clock.

### `GET /api/history?from&to&channels&step`
1 s aggregates from SQLite (kept 30 days).
- `from`, `to`: default last hour. `channels`: comma list of `acc_x,acc_y,acc_z,mic,amps,rpm,temp,vib` (default all).
- `step` (seconds, optional): bucket rows (mean of means, min of mins, max of maxes, rms of rms). If the range would return more than 5000 rows the server picks a step itself; `step_s` in the response says what was used.
```
GET /api/history?channels=amps,vib&from=2026-12-15T10:00:00Z&to=2026-12-15T10:05:00Z
```
```json
{
  "from": 1797328800000, "to": 1797329100000, "channels": ["amps", "vib"], "step_s": 1, "count": 2,
  "rows": [
    { "ts": 1797328801000, "n": 200, "lock": 0, "rsn": 0,
      "amps": { "mean": 2.31, "min": 2.2, "max": 2.4, "rms": 2.31 }, "vib": { "rms": 0.28 } }
  ]
}
```
`n` = raw samples in that second (≈200; lower means drops). `vib` only has `rms`. `ts` is the end of the 1 s window.

### `GET /api/events?type&limit&before_id`
Newest first. `limit` 1–1000 (default 100). Page back with `before_id`.
```json
{ "events": [
  { "id": 3, "ts": 1797339541874, "type": "trip", "severity": "critical", "message": "Motor trip: overcurrent",
    "data": { "rsn": 1, "reason": "overcurrent", "sample": { "time_ms": 81705, "amps": 8.82, "lock": 1, "rsn": 1 } } },
  { "id": 4, "ts": 1797339542204, "type": "status", "severity": "info", "message": "Blackbox recorded (99 samples)",
    "data": { "blackbox_id": 1, "trip_event_id": 3, "samples": 99 } }
] }
```
Event `data` by type:
- `trip`: `rsn`, `reason`, `sample` (the line that carried `lock=1`)
- `reset`: `sample` (lock went 1 → 0; the relay was released)
- `command`: `cmd`, `by`, `via` (`api|tcp`), `ok`, `error`
- `serial`: `connected`, `detail`
- `status`: ESP32 `boot`/`error` lines (`status`, `message`) and "Blackbox recorded" (`blackbox_id`, `trip_event_id`)
- `prediction_alert`: the prediction plus `previous_state`

### `GET /api/blackbox?trip_event_id&limit`
Summaries, newest first: `{ "blackbox": [ { "id": 1, "trip_event_id": 3, "ts": 1797339541875, "n": 99 } ] }`

### `GET /api/blackbox/:id`
The ~500 ms before a trip, raw samples at full rate (no `bb` flag).
```json
{ "id": 1, "trip_event_id": 3, "ts": 1797339541875,
  "samples": [ { "time_ms": 81210, "acc_x": 0.086, "acc_y": 0.222, "acc_z": 9.396, "mic": 419.2, "amps": 4.04, "rpm": 1480.8, "temp": 31.3, "lock": 0, "rsn": 0 } ] }
```
`trip_event_id` is `null` if no trip was seen in the 30 s before the dump. To find a trip's blackbox: `GET /api/blackbox?trip_event_id=3`.

### `GET /api/predictions?from&to&motor_id&limit`
Newest first, default last hour, `limit` ≤ 5000 (default 500).
```json
{ "from": 1797335958789, "to": 1797339558789,
  "predictions": [ { "id": 1, "ts": 1797339557000, "motor_id": "m1", "score": 0.82, "state": "warning", "label": "imbalance", "data": { "probs": { "imbalance": 0.82 } } } ] }
```

### `POST /api/predictions`  (used by the AI engine)
```json
{ "ts": 1797339557000, "motor_id": "m1", "score": 0.82, "state": "warning", "label": "imbalance", "probs": { "imbalance": 0.82 } }
```
- `state`: `normal | warning | stop`. `ts` optional (default now). `motor_id` optional (default `motor1`). Any extra fields are kept in `data`.
- Stored and broadcast on every call. When `state` *changes* to `warning` or `stop`, a `prediction_alert` event is created (warning → `warning`, stop → `critical`).
- Response `201 { "ok": true }`. The backend does **not** stop the motor on `stop`; the AI engine sends `S` over the TCP fan-out.

### `POST /api/command`
```json
{ "cmd": "S", "by": "alice" }
{ "cmd": "R", "confirm": true, "by": "alice" }
```
- `cmd`: `H` heartbeat, `S` stop motor, `R` reset latch. `R` **requires** `confirm: true` and `by`.
- Every `S` and `R` (also failed attempts) is stored as a `command` event.
- `200 { "ok": true, "cmd": "R" }`; `503` if the device is not connected; `409` if the source cannot take commands (replay).
- The reset only takes effect on the device; watch `lock` return to 0 (a `reset` event follows).

### Recordings (training data)
**`POST /api/recordings/start`** `{ "label": "normal" }` → `201`
```json
{ "id": 1, "label": "normal", "started_at": 1797339554175, "file_path": "normal/run_20261215T125914Z.csv", "samples": 0 }
```
`label`: letters, digits, `_`, `-` (max 64). One recording at a time (`409` otherwise).
Files are CSV with a header row: `time_ms,acc_x,acc_y,acc_z,hall,amps,rpm` (aug4a), and for the json profile `time_ms,acc_x,acc_y,acc_z,[hall,]amps,rpm,[mic,temp]`, normalized. Acceleration is written in the firmware's own unit (g for aug4a, m/s² for json). No `bb`/status lines, no `lock`/`rsn`/`ir`/`amps_adc`, never the raw device line.

**`POST /api/recordings/stop`****`POST /api/recordings/stop`** → `{ "id": 1, "label": "normal", "samples": 574, "stopped_at": ..., ... }` (`409` if none active).

**`GET /api/recordings`**
```json
{ "active": null, "recordings": [ { "id": 1, "label": "normal", "started_at": 1797339554175, "stopped_at": 1797339557045, "file_path": "normal/run_20261215T125914Z.csv", "samples": 574, "size_bytes": 62848, "active": false } ] }
```

**`GET /api/recordings/export.zip[?label=normal]`** → `application/zip`, one folder per label (`normal/run_*.csv`, `imbalance/run_*.csv`); only `.csv` files are exported. `404 no_recordings` if empty.

### Simulator (`SOURCE=synthetic` only)
**`POST /api/sim/fault`** `{ "type": "vibration" | "overcurrent" | "overheat" }` → `{ "ok": true, "type": "vibration", "duration_ms": 5000 }`
- `vibration`: vibration amplitude rises ~9x for 5 s. `overheat`: temperature climbs ~+45 °C over 5 s then recovers slowly. `overcurrent`: current rises past 8 A and the simulated ESP32 trips (`rsn=1`) and sends a blackbox.
- Other sources reply `409 not_synthetic`.

---

## WebSocket `/ws`

`ws://<host>:3000/ws`. Server → client only (incoming messages are ignored). Every message is `{ "type": ..., "data": ... }`. On connect you immediately get a `status`. The socket does not replay history: load `GET /api/live` and `GET /api/events` first, then apply messages. Reconnect on close.

### `telemetry` — every 50 ms (only when new samples exist)
Samples since the previous push, at most 10 (evenly thinned if more arrived).
```json
{ "type": "telemetry", "data": [
  { "ts": 1797339540980, "time_ms": 80820, "acc_x": 0.104, "acc_y": -0.061, "acc_z": 10.25, "vib": 0.44, "mic": 431.2, "amps": 2.29, "rpm": 1480.6, "temp": 31.3, "lock": 0, "rsn": 0 }
] }
```
### `agg` — every 1 s (same shape as a `/api/history` row, all channels)
```json
{ "type": "agg", "data": { "ts": 1797339541000, "n": 200, "lock": 0, "rsn": 0,
  "channels": { "acc_x": { "mean": 0, "min": 0, "max": 0, "rms": 0 }, "acc_y": {}, "acc_z": {}, "mic": {}, "amps": {}, "rpm": {}, "temp": {} },
  "vib": { "rms": 0.28 } } }
```
### `event` — when an event is created (same shape as `/api/events` items)
```json
{ "type": "event", "data": { "id": 3, "ts": 1797339541874, "type": "trip", "severity": "critical", "message": "Motor trip: overcurrent", "data": { "rsn": 1 } } }
```
### `prediction` — on every `POST /api/predictions`
```json
{ "type": "prediction", "data": { "ts": 1797339557000, "motor_id": "m1", "score": 0.82, "state": "warning", "label": "imbalance", "data": null } }
```
### `status` — every 2 s and on connect (same as `GET /api/status`)

---

## TCP fan-out (for the AI engine)

`127.0.0.1:7000` (`TCP_FANOUT_PORT`). Newline-delimited. With `aug4a`, the first line each client receives is the CSV header `time_ms,acc_x,acc_y,acc_z,hall,amps,rpm`, and nothing a client sends is forwarded to the ESP32. **Every raw line** from the device (telemetry, `bb`, status, even bad lines) is forwarded unchanged.
Send `S\n` (stop) or `H\n` (heartbeat) back and they are forwarded to the ESP32. `R` is rejected and logged. Anything else is ignored. A client that stops reading is dropped after 1 MiB of backlog.
