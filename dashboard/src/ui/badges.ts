import type { Severity } from '../types';
import { esc } from '../util';

const SEV: Record<Severity, { text: string; cls: string }> = {
  info: { text: 'INFO', cls: 'border-line text-muted' },
  warning: { text: 'WARNING', cls: 'border-warn bg-warn/10 text-warn' },
  error: { text: 'ERROR', cls: 'border-crit bg-crit/10 text-crit' },
  critical: { text: 'CRITICAL', cls: 'border-crit bg-crit/20 text-crit' },
};
export const sevBadge = (s: Severity): string => `<span class="badge ${SEV[s]?.cls ?? SEV.info.cls}">${SEV[s]?.text ?? esc(s)}</span>`;
export const typeBadge = (t: string): string => `<span class="badge border-line text-fg">${esc(t.replace('_', ' '))}</span>`;

export const loading = (what: string): string => `<div class="flex items-center gap-3 p-6 text-muted"><span class="pulse h-2.5 w-2.5 rounded-full bg-accent"></span>Loading ${esc(what)}…</div>`;
export const empty = (msg: string): string => `<div class="p-8 text-center text-muted">${esc(msg)}</div>`;
export const errorBox = (msg: string): string => `<div class="m-2 rounded-lg border border-crit bg-crit/10 p-4 text-sm"><strong class="text-crit">Error:</strong> ${esc(msg)}</div>`;
