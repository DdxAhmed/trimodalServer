# Tri-Modal backend

Edge motor-monitoring backend. Reads the ESP32 JSON-lines stream (serial, replay file, or a built-in simulator), keeps live data in memory, stores 1 s aggregates, trips and blackbox dumps in SQLite, and serves a REST API + WebSocket + raw TCP fan-out. The AI engine and the dashboard are separate processes.

```
ESP32 ──serial──▶ backend ──┬─▶ WebSocket /ws, REST /api   (dashboard)
 ▲                          ├─▶ TCP 127.0.0.1:7000         (AI engine; sends S/H back)
 └──── H / S / R ◀──────────┴─▶ SQLite + recordings/*.jsonl
```

The backend is the **only** process that opens the serial port. Full endpoint and message reference: [docs/API.md](docs/API.md).

## Quick start (no hardware)

Needs Node.js 20+.

```powershell
npm install
copy .env.example .env      # SOURCE=synthetic is the default
npm run dev
```

Open <http://localhost:3000/>. It is a test page, not the dashboard. Pick a fault and press **Simulate fault**. An `overcurrent` fault trips the simulated motor and produces a blackbox.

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

## Jetson Orin Nano (Ubuntu 22.04, ARM64) with Docker

```bash
git clone <repo> trimodal && cd trimodal
cp .env.example .env             # SOURCE=serial; SERIAL_PORT is forced to /dev/ttyUSB0 by compose
mkdir -p data && sudo chown 1000:1000 data
ls -l /dev/ttyUSB0               # check the device name; edit docker-compose.yml "devices" if different
docker compose up -d --build
docker compose logs -f
```

- The container runs as the non-root `node` user, added to the `dialout` group to open the tty.
- Data (SQLite, recordings) lives in `./data`.
- The TCP fan-out is published on the host as `127.0.0.1:7000` only, so an AI engine running on the Jetson can use `127.0.0.1:7000` unchanged.
- `restart: unless-stopped` brings it back after a reboot.

## Configuration (`.env`)

| Variable | Default | |
|---|---|---|
| `SOURCE` | `synthetic` | `serial`, `replay`, `synthetic` |
| `SERIAL_PORT` | – | `COM5` / `/dev/ttyUSB0` |
| `BAUD` | `921600` | |
| `SEND_HEARTBEAT` | `true` | send `H` every 1 s |
| `REPLAY_FILE` | – | required for `SOURCE=replay` |
| `HTTP_HOST` / `HTTP_PORT` | `0.0.0.0` / `3000` | |
| `CORS_ORIGINS` | localhost dev ports | comma list, or `*` |
| `TCP_FANOUT_HOST` / `TCP_FANOUT_PORT` | `127.0.0.1` / `7000` | |
| `DB_PATH` | `./data/trimodal.db` | |
| `RECORDINGS_DIR` | `./data/recordings` | |
| `LOG_LEVEL` | `info` | `debug` shows every bad line |

## Scripts

| | |
|---|---|
| `npm run dev` | tsx watch mode |
| `npm run build` / `npm start` | compile to `dist/`, run it |
| `npm test` | vitest unit + pipeline tests |
| `npm run typecheck` | tsc |

## Notes and assumptions

- **Commands** are written to the serial port as the bare character (`H`, `S`, `R`) with no newline. If the firmware waits for a newline, change `write()` in `src/serial/serialSource.ts`.
- On open the backend sets DTR/RTS low to avoid resetting boards with an auto-reset circuit. Some boards reset anyway when the port opens; a `boot` status event is logged then.
- **Safety:** CORS is restricted by default because `POST /api/command` can reset the motor latch. There is no authentication; keep the API on a trusted network, or put a proxy with auth in front of it.
- `R` is accepted only via `POST /api/command` with `confirm: true` and `by`. The TCP fan-out rejects it.
- `telemetry_1s` is purged after 30 days (hourly job). Predictions are kept forever, so size the AI engine's POST rate accordingly (10 Hz is roughly 860k rows per day).
- The backend does not act on `state: "stop"` predictions by itself. The AI engine decides and sends `S` over TCP.
- Recording files are written in whole lines every 250 ms, so a hard power cut loses at most that window.
