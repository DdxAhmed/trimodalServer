# Tri-Modal backend

Edge motor-monitoring backend. Reads the ESP32 JSON-lines stream (serial, replay file, or a built-in simulator), keeps live data in memory, stores 1 s aggregates, trips and blackbox dumps in SQLite, and serves a REST API + WebSocket + raw TCP fan-out. The AI engine and the dashboard are separate processes.

```
ESP32 ──serial──▶ backend ──┬─▶ WebSocket /ws, REST /api   (dashboard)
 ▲                          ├─▶ TCP 127.0.0.1:7000         (AI engine; sends S/H back)
 └──── H / S / R ◀──────────┴─▶ SQLite + recordings/*.jsonl
```

The backend is the **only** process that opens the serial port. Full endpoint and message reference: [docs/API.md](docs/API.md).

## Quick start (no hardware)

Needs Node.js 22+ (the Docker image uses Node 24).

```powershell
npm install
copy .env.example .env      # SOURCE=synthetic is the default
npm run dev
```

Build the dashboard once (see [Dashboard](#dashboard)), then open <http://localhost:3000/>. The old API test page is at <http://localhost:3000/test>. In the dashboard use **Simulate fault** in the top bar: an `overcurrent` fault trips the simulated motor, shows TRIPPED, and produces a blackbox under Events & trips.

## Dashboard

`dashboard/` is a Vite + vanilla TypeScript + Tailwind + Chart.js app (no React, no CDN: JS, CSS and fonts are bundled, so it works offline on the Jetson). Pages: Overview, Live, History, Events & trips (click a trip for its blackbox), Data collection, Settings. The top bar has Emergency stop, Reset latch (only while tripped) and, in synthetic mode, Simulate fault. It works on a phone (bottom navigation).

**How it is served:** `npm run build:dashboard` builds it into `dashboard/dist`; the backend serves that folder at `/` (same origin as `/api` and `/ws`, so no CORS) and the old API test page at `/test`. If `dashboard/dist` does not exist the backend logs a warning and serves the test page at `/`. Docker builds the dashboard in its own stage, so `docker compose up --build` needs no extra step.

```powershell
npm run build:dashboard     # once, and after dashboard changes
npm run dev                 # backend on :3000, serves the dashboard at /
```

**Dashboard development** (hot reload; proxies `/api` and `/ws` to the backend on :3000, override with `BACKEND_URL`):

```powershell
npm run dev                 # terminal 1: backend, e.g. SOURCE=synthetic
npm run dev:dashboard       # terminal 2: http://localhost:5173
```

**API key:** enter it once in Settings (saved in localStorage) and it is sent as `X-API-Key` on every POST. A 401 opens Settings with an explanation; "Test connection" checks the key without changing anything. The warning/stop levels of the risk gauge and the chart theme are also stored in the browser until the backend provides them.

## Windows with the real ESP32

1. Plug the ESP32 in, find its port: Device Manager → Ports, or `GET http://localhost:3000/api/serial/ports`.
2. Close the Arduino serial monitor/PlatformIO monitor. Only one program can hold the port.
3. In `.env`:
   ```
   SOURCE=serial
   SERIAL_PORT=COM5
   BAUD=921600
   ```
4. `npm run dev`. If the port is missing or unplugged the backend keeps retrying (0.5 s backing off to 10 s) and reconnects on its own. Watch `serial` in `GET /api/status`.

Replay a recorded file instead: `SOURCE=replay` and `REPLAY_FILE=./data/recordings/normal/run_....jsonl` (played at its original timing, looped, commands are refused).

## Jetson (Docker)

See [Deploy on Jetson](#deploy-on-jetson) below. The container runs as the non-root `node` user (in the `dialout` group), keeps data in `./data`, publishes the TCP fan-out on host `127.0.0.1:7000` only, and restarts with `unless-stopped`.

## Deploy on Jetson

Target: Jetson Orin Nano, Ubuntu 22.04 (JetPack), ARM64. Everything runs in one container; no Node install is needed on the host.

1. **Install Docker + Compose plugin** (JetPack usually has Docker; check `docker compose version`). Let your user run it: `sudo usermod -aG docker $USER`, then log out and in.
2. **Get the code**: `git clone https://github.com/DdxAhmed/trimodalServer.git && cd trimodalServer`
3. **Find the ESP32 device**: plug it in and run `ls -l /dev/ttyUSB* /dev/ttyACM*`. CP210x/CH340 boards appear as `/dev/ttyUSB0`; boards with native USB appear as `/dev/ttyACM0`. If it is ACM, swap the commented line in `docker-compose.yml` and set `SERIAL_PORT: /dev/ttyACM0`.
4. **Configure**:
   ```bash
   cp .env.example .env
   nano .env            # SOURCE=serial, SEND_HEARTBEAT=true, and a long random API_KEY
   mkdir -p data && sudo chown 1000:1000 data
   ```
   Generate a key with `openssl rand -hex 24`. Every `POST` needs it as the `X-API-Key` header (see [docs/API.md](docs/API.md)); the test page has a field for it.
5. **Build and start** (the first ARM64 build takes a few minutes):
   ```bash
   docker compose up -d --build
   docker compose logs -f trimodal
   curl http://localhost:3000/api/health
   curl http://localhost:3000/api/status      # quality.receiving should be true
   ```
6. **Open** `http://<jetson-ip>:3000/` from another machine. The AI engine on the Jetson reads the raw stream from `127.0.0.1:7000`.
7. **Update**: `git pull && docker compose up -d --build`. **Stop**: `docker compose down` (data stays in `./data`).

**Try it without the ESP32** (no device mapping, simulated data):
```bash
docker compose -f docker-compose.yml -f docker-compose.synthetic.yml up -d --build
```
Needs Docker Compose 2.24+ (the override uses `!reset` to drop the device list). Switch back by running the plain `docker compose up -d` again.

**Troubleshooting**
- `serial` shows `Opening /dev/ttyUSB0: Permission denied`: the `dialout` group name must exist in the image (it does in Debian) and the device must be group-readable; check `ls -l /dev/ttyUSB0`.
- `No such file or directory` for the device: the container will not start if the `devices` path is missing; plug the ESP32 in first (or use the synthetic override).
- Nothing in `./data` / SQLite errors: re-run the `chown 1000:1000 data` step.
- Another program (serial monitor, `screen`, ModemManager) holding the port: stop it. `sudo systemctl disable --now ModemManager` helps if it grabs the ESP32.

## Configuration (`.env`)

| Variable | Default | |
|---|---|---|
| `SOURCE` | `synthetic` | `serial`, `replay`, `synthetic` |
| `SERIAL_PORT` | – | `COM5` / `/dev/ttyUSB0` |
| `FIRMWARE_PROFILE` | `json` | `json` or `aug4a` (see below) |
| `BAUD` | `921600` / `230400` | default depends on the profile |
| `SEND_HEARTBEAT` | `true` | send `H` every 1 s |
| `REPLAY_FILE` | – | required for `SOURCE=replay` |
| `HTTP_HOST` / `HTTP_PORT` | `0.0.0.0` / `3000` | |
| `CORS_ORIGINS` | localhost dev ports | comma list, or `*` |
| `TCP_FANOUT_HOST` / `TCP_FANOUT_PORT` | `127.0.0.1` / `7000` | |
| `DB_PATH` | `./data/trimodal.db` | |
| `RECORDINGS_DIR` | `./data/recordings` | |
| `ACS_ZERO_ADC` | `2600` | old firmware: ADC counts at 0 A |
| `ACS_V_PER_A` | `0.040` | old firmware: sensor volts per ampere |
| `API_KEY` | – | required as `X-API-Key` on every POST; empty = auth off (warning logged) |
| `LOG_LEVEL` | `info` | `debug` shows every bad line |

## Scripts

| | |
|---|---|
| `npm run dev` | tsx watch mode |
| `npm run build` / `npm start` | compile to `dist/`, run it |
| `npm test` | vitest unit + pipeline tests |
| `npm run typecheck` | tsc |

## Firmware profiles

| | `json` (default) | `aug4a` (team sketch) |
|---|---|---|
| Line format | JSON per line (current, or older with `amps_adc`) | CSV, no header: `time_ms,acc_x,acc_y,acc_z,hall,amps,rpm` |
| Baud | 921600 | 230400 |
| Rate | ~200 Hz | ~500 Hz |
| Acceleration | m/s² | **g**, converted to m/s² (× 9.80665) in the backend |
| Streaming | always | **only after the Jetson sends `S`** |
| Commands | `H` heartbeat, `S` stop, `R` reset | **none**. `S` there means *start streaming* |
| mic / temp / lock / rsn | sent | not sent: `null` everywhere, shown as n/a |

`FIRMWARE_PROFILE=aug4a` changes this:
- **Start of streaming:** the backend sends `S` once after the port opens, again after every `{"status":"boot"}` line, and again when no data line has arrived for 3 s. `time_ms` going backwards (a restart) is counted as a device reset, not a gap.
- **Commands are off:** `POST /api/command` returns `409 not_supported_by_firmware`, `SEND_HEARTBEAT` is ignored, and the TCP fan-out never forwards anything to the ESP32. The dashboard hides Emergency stop and Reset and says so. **The relay protection runs inside the ESP32**; the Jetson cannot stop the motor with this firmware.
- **No relay info:** no trip or reset events are created from the stream (there is no `lock`). The dashboard shows "Relay state: unknown (firmware does not report it)".
- **TCP fan-out:** the first line every client receives is the header `time_ms,acc_x,acc_y,acc_z,hall,amps,rpm`, then the raw CSV lines unchanged (acceleration in g).
- **Recordings** are CSV (`<label>/run_*.csv`) with that same header, plus `mic,temp` columns when the firmware sends them (the `json` profile). Acceleration is written in the firmware's own unit (g for aug4a), so training data matches what the AI engine reads from the fan-out. The ZIP export contains only `.csv` files; older `.jsonl` runs stay on disk but are not exported.
- **Testing without the board:** `SOURCE=synthetic FIRMWARE_PROFILE=aug4a npm run dev` emulates the sketch (silent until it gets `S`).

## Notes and assumptions

- **Older firmware** (e.g. 460800 baud, ~100 lines/s) is accepted next to the current format: `temperature` is read as `temp`, and when `amps` is missing it is computed from `amps_adc` with `ACS_ZERO_ADC` / `ACS_V_PER_A`. Set `BAUD=460800` for it. With the default calibration, an idle motor reading `amps_adc` ≈ 2494 gives about -2.1 A: measure the real zero with the motor off and set `ACS_ZERO_ADC`. `hall` and `ir` are passed through but never used for trip logic.
- **Recordings** (json profile) are CSV: `time_ms, acc_x, acc_y, acc_z, [hall,] amps, rpm, [mic, temp]` (columns for what the firmware sends), normalized, never the raw line, and never `lock`, `rsn`, `ir` or `amps_adc`.
- **Commands** are written to the serial port as the bare character (`H`, `S`, `R`) with no newline. If the firmware waits for a newline, change `write()` in `src/serial/serialSource.ts`.
- On open the backend sets DTR/RTS low to avoid resetting boards with an auto-reset circuit. Some boards reset anyway when the port opens; a `boot` status event is logged then.
- **Safety:** CORS is restricted by default because `POST /api/command` can reset the motor latch. Set `API_KEY` so every `POST` needs the `X-API-Key` header. `GET` endpoints and the WebSocket are read-only and open, so keep the device on a trusted network.
- `R` is accepted only via `POST /api/command` with `confirm: true` and `by`. The TCP fan-out rejects it.
- `telemetry_1s` is purged after 30 days (hourly job). Predictions are kept forever, so size the AI engine's POST rate accordingly (10 Hz is roughly 860k rows per day).
- The backend does not act on `state: "stop"` predictions by itself. The AI engine decides and sends `S` over TCP.
- Recording files are written in whole lines every 250 ms, so a hard power cut loses at most that window.
