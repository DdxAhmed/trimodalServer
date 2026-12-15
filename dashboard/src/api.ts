import { settings } from './config';
import { store } from './store';
import type { Blackbox, BlackboxMeta, ApiEvent, HistoryResponse, LiveResponse, Prediction, RecordingRow, ActiveRecording, Status } from './types';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (method === 'POST' && settings.apiKey) headers['X-API-Key'] = settings.apiKey;
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, 'network', 'Cannot reach the backend');
  }
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* not json */
  }
  if (!res.ok) {
    const issues = Array.isArray(json?.issues) ? json.issues.map((i: any) => `${i.path}: ${i.message}`).join('; ') : '';
    if (res.status === 401 && method === 'POST') {
      store.authProblem = true;
      authHook?.();
    }
    throw new ApiError(res.status, json?.error ?? 'error', issues || json?.message || json?.error || `HTTP ${res.status}`);
  }
  return json as T;
}

let authHook: (() => void) | null = null;
export const onUnauthorized = (fn: () => void): void => {
  authHook = fn;
};

const qs = (o: Record<string, string | number | undefined>): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

export const api = {
  status: () => request<Status>('GET', '/api/status'),
  live: (points = 200) => request<LiveResponse>('GET', `/api/live${qs({ points })}`),
  events: (o: { type?: string; limit?: number; before_id?: number } = {}) =>
    request<{ events: ApiEvent[] }>('GET', `/api/events${qs(o)}`),
  predictions: (limit = 50) => request<{ predictions: Prediction[] }>('GET', `/api/predictions${qs({ limit })}`),
  history: (o: { from: number; to: number; channels: string[] }) =>
    request<HistoryResponse>('GET', `/api/history${qs({ from: o.from, to: o.to, channels: o.channels.join(',') })}`),
  blackboxFor: (tripEventId: number) =>
    request<{ blackbox: BlackboxMeta[] }>('GET', `/api/blackbox${qs({ trip_event_id: tripEventId, limit: 1 })}`),
  blackbox: (id: number) => request<Blackbox>('GET', `/api/blackbox/${id}`),
  recordings: () => request<{ active: ActiveRecording | null; recordings: RecordingRow[] }>('GET', '/api/recordings'),
  command: (cmd: 'S' | 'R', by: string) =>
    request<{ ok: true }>('POST', '/api/command', cmd === 'R' ? { cmd, confirm: true, by } : { cmd, by }),
  fault: (type: string) => request<{ ok: true }>('POST', '/api/sim/fault', { type }),
  startRecording: (label: string) => request<ActiveRecording>('POST', '/api/recordings/start', { label }),
  stopRecording: () => request<ActiveRecording>('POST', '/api/recordings/stop'),
  /** a POST with an empty body: 401 = bad key, 400 = key accepted (validation fails, nothing happens) */
  probeKey: () => request<unknown>('POST', '/api/sim/fault', {}),
};
