import { esc } from '../util';

let host: HTMLElement | null = null;

export function toast(message: string, kind: 'ok' | 'warn' | 'error' = 'ok', sticky = false): void {
  if (!host) {
    host = document.createElement('div');
    host.setAttribute('role', 'status');
    host.setAttribute('aria-live', 'polite');
    host.className = 'fixed left-1/2 top-16 z-[100] flex w-[min(94vw,520px)] -translate-x-1/2 flex-col gap-2';
    document.body.append(host);
  }
  const color = kind === 'error' ? 'border-crit text-fg bg-[#2a1519]' : kind === 'warn' ? 'border-warn bg-[#2a2113]' : 'border-accent bg-card';
  const el = document.createElement('div');
  el.className = `flex items-start gap-3 rounded-lg border px-4 py-3 text-sm shadow-xl ${color}`;
  el.innerHTML = `<span class="mt-0.5 font-bold ${kind === 'error' ? 'text-crit' : kind === 'warn' ? 'text-warn' : 'text-accent'}">${kind === 'error' ? 'ERROR' : kind === 'warn' ? 'NOTICE' : 'OK'}</span><span class="flex-1">${esc(message)}</span><button class="text-muted hover:text-fg" aria-label="Dismiss">✕</button>`;
  el.querySelector('button')!.addEventListener('click', () => el.remove());
  host.append(el);
  if (!sticky) setTimeout(() => el.remove(), kind === 'error' ? 9000 : 4000);
}
