import { settings } from './config';
import { store } from './store';
import { reasonText } from './util';

export type MotorKind = 'loading' | 'nodata' | 'running' | 'warning' | 'tripped';
export interface MotorState {
  kind: MotorKind;
  title: string;
  detail: string;
  text: string; // tailwind text color class
  border: string;
  bg: string;
}

export const PRED_FRESH_MS = 10_000;
export const RELAY_UNKNOWN = 'Relay state: unknown (firmware does not report it)';

export function predictionAgeMs(): number | null {
  const p = store.prediction;
  return p ? Math.max(0, store.serverNow() - p.ts) : null;
}
export function predictionFresh(): boolean {
  const a = predictionAgeMs();
  return a !== null && a <= PRED_FRESH_MS;
}

export function motorState(): MotorState {
  const m = store.motor;
  const p = store.prediction;
  if (m.lock === 1) {
    return { kind: 'tripped', title: `TRIPPED: ${reasonText(m.rsn)}`, detail: 'Relay latched, motor is cut. Inspect before resetting.', text: 'text-crit', border: 'border-crit', bg: 'bg-crit/15' };
  }
  if (!store.status) return { kind: 'loading', title: 'CONNECTING…', detail: 'Waiting for the backend', text: 'text-muted', border: 'border-line', bg: 'bg-bg' };
  if (!store.receiving) {
    return { kind: 'nodata', title: 'NO DATA', detail: 'The backend is not receiving samples from the device', text: 'text-muted', border: 'border-line', bg: 'bg-bg' };
  }
  if (p && predictionFresh() && (p.state === 'warning' || p.state === 'stop')) {
    const stop = p.state === 'stop';
    return {
      kind: 'warning',
      title: stop ? 'WARNING: AI recommends stop' : 'WARNING',
      detail: `${p.label || 'anomaly'} (risk ${p.score.toFixed(2)})${m.lock === null ? ' · ' + RELAY_UNKNOWN : ''}`,
      text: stop ? 'text-crit' : 'text-warn',
      border: stop ? 'border-crit' : 'border-warn',
      bg: stop ? 'bg-crit/15' : 'bg-warn/15',
    };
  }
  if (m.lock === null) {
    // the firmware does not report the relay: show what we can see (speed) and say what we cannot
    const turning = (store.latest?.rpm ?? 0) > 0;
    return { kind: 'running', title: turning ? 'RUNNING' : 'IDLE', detail: RELAY_UNKNOWN, text: turning ? 'text-ok' : 'text-muted', border: turning ? 'border-ok' : 'border-line', bg: turning ? 'bg-ok/10' : 'bg-bg' };
  }
  return { kind: 'running', title: 'RUNNING', detail: 'All channels receiving, no alerts', text: 'text-ok', border: 'border-ok', bg: 'bg-ok/10' };
}

export const levels = () => ({ warn: settings.warnLevel, stop: settings.stopLevel });
