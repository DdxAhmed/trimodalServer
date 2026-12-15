import { store } from './store';
import type { WsMessage } from './types';

let ws: WebSocket | null = null;
let attempt = 0;
let timer: number | undefined;
let onOpenHook: (() => void) | null = null;

export const onSocketOpen = (fn: () => void): void => {
  onOpenHook = fn;
};

export function connectWs(): void {
  clearTimeout(timer);
  const url = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`;
  store.setConn(attempt === 0 ? 'connecting' : 'reconnecting');
  const sock = new WebSocket(url);
  ws = sock;
  sock.onopen = () => {
    const wasReconnect = attempt > 0;
    attempt = 0;
    store.setConn('open');
    if (wasReconnect) onOpenHook?.(); // reload snapshot: we missed messages
  };
  sock.onmessage = (m) => {
    let msg: WsMessage;
    try {
      msg = JSON.parse(m.data as string) as WsMessage;
    } catch {
      return;
    }
    switch (msg.type) {
      case 'telemetry': store.addTelemetry(msg.data); break;
      case 'agg': store.addAgg(msg.data); break;
      case 'event': store.addEvent(msg.data); break;
      case 'prediction': store.addPrediction(msg.data); break;
      case 'status': store.setStatus(msg.data); break;
    }
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    attempt++;
    store.setConn('reconnecting');
    const delay = Math.min(10_000, 500 * 2 ** Math.min(attempt, 5)) + Math.random() * 300;
    timer = window.setTimeout(connectWs, delay);
  };
  sock.onerror = () => sock.close();
}
