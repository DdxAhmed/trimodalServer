import { ApiError, api } from './api';
import { motorState } from './state';
import { store } from './store';
import { toast } from './ui/toast';
import { openModal } from './ui/modal';
import { $, esc } from './util';

export interface Route { id: string; label: string; icon: string }
export const ROUTES: Route[] = [
  { id: 'overview', label: 'Overview', icon: 'M3 12l9-8 9 8M5 10v10h14V10' },
  { id: 'live', label: 'Live', icon: 'M3 12h4l3-8 4 16 3-8h4' },
  { id: 'history', label: 'History', icon: 'M12 7v5l3 2M21 12a9 9 0 11-3-6.7M21 4v5h-5' },
  { id: 'events', label: 'Events', icon: 'M12 3l10 18H2L12 3zM12 10v5M12 18h.01' },
  { id: 'collect', label: 'Data', icon: 'M12 3v12m0 0l-4-4m4 4l4-4M4 19h16' },
  { id: 'settings', label: 'Settings', icon: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19 12a7 7 0 00-.1-1.2l2-1.5-2-3.4-2.3 1a7 7 0 00-2-1.2L14 3h-4l-.4 2.7a7 7 0 00-2 1.2l-2.3-1-2 3.4 2 1.5a7 7 0 000 2.4l-2 1.5 2 3.4 2.3-1a7 7 0 002 1.2L10 21h4l.4-2.7a7 7 0 002-1.2l2.3 1 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z' },
];

const icon = (d: string) => `<svg viewBox="0 0 24 24" class="h-5 w-5 shrink-0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;

export function buildShell(root: HTMLElement): { page: HTMLElement; setActive: (id: string) => void } {
  root.innerHTML = `
  <aside class="fixed inset-y-0 left-0 z-30 hidden w-56 flex-col border-r border-line bg-card md:flex">
    <div class="flex items-center gap-2 px-5 py-5">
      <svg viewBox="0 0 32 32" class="h-8 w-8" aria-hidden="true"><rect width="32" height="32" rx="7" fill="#0A1220" stroke="#263955"/><path d="M5 18h5l3-9 5 15 3-9h6" fill="none" stroke="#2BD4E8" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
      <div><div class="font-heading text-lg font-bold leading-none">Tri-Modal</div><div class="text-[11px] text-muted">Motor monitoring</div></div>
    </div>
    <nav class="flex flex-1 flex-col gap-1 px-3" aria-label="Main">
      ${ROUTES.map((r) => `<a href="#/${r.id}" data-nav="${r.id}" class="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-muted hover:bg-bg hover:text-fg">${icon(r.icon)}<span>${r.id === 'collect' ? 'Data collection' : r.id === 'events' ? 'Events &amp; trips' : r.label}</span></a>`).join('')}
    </nav>
    <div class="px-5 py-4 text-xs text-muted" id="ver"></div>
  </aside>

  <div class="md:pl-56">
    <header class="sticky top-0 z-20 border-b border-line bg-bg/95 backdrop-blur">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 md:px-6">
        <h1 id="pageTitle" class="font-heading text-lg font-bold md:text-xl"></h1>
        <span id="topState" class="badge"></span>
        <div class="ml-auto flex flex-wrap items-center gap-2">
          <div class="relative hidden" id="faultWrap">
            <button class="btn" id="faultBtn" aria-haspopup="true" aria-expanded="false">Simulate fault ▾</button>
            <div id="faultMenu" class="absolute right-0 top-11 z-40 hidden w-44 rounded-lg border border-line bg-card p-1 shadow-xl">
              ${['vibration', 'overcurrent', 'overheat'].map((f) => `<button class="block w-full rounded px-3 py-2 text-left text-sm hover:bg-bg" data-fault="${f}">${f}</button>`).join('')}
            </div>
          </div>
          <button class="btn btn-warn hidden" id="resetBtn">Reset latch</button>
          <button class="btn btn-danger !min-h-11 px-4 font-heading font-bold tracking-wide" id="estopBtn" aria-label="Emergency stop">
            <svg viewBox="0 0 24 24" class="h-5 w-5" fill="currentColor" aria-hidden="true"><path d="M8 2h8l6 6v8l-6 6H8l-6-6V8z"/></svg>
            <span>EMERGENCY STOP</span>
          </button>
        </div>
      </div>
      <div id="noCmds" class="hidden border-t border-warn bg-warn/10 px-4 py-2 text-sm text-warn" role="note"><strong>Stopping the motor from the Jetson is not available with this firmware</strong> (profile <span class="num" id="profName"></span>). It accepts no stop, reset or heartbeat command; the relay protection runs inside the ESP32.</div>
      <div id="reconnect" class="hidden border-t border-warn bg-warn/15 px-4 py-2 text-center text-sm font-medium text-warn" role="alert">Reconnecting to the backend… live data is paused.</div>
    </header>
    <main id="page" class="mx-auto max-w-[1500px] p-3 pb-24 md:p-6 md:pb-8" tabindex="-1"></main>
  </div>

  <nav class="fixed inset-x-0 bottom-0 z-30 grid grid-cols-6 border-t border-line bg-card pb-[env(safe-area-inset-bottom)] md:hidden" aria-label="Main">
    ${ROUTES.map((r) => `<a href="#/${r.id}" data-nav="${r.id}" class="flex flex-col items-center gap-0.5 px-1 py-2 text-[10px] font-medium text-muted">${icon(r.icon)}<span>${r.label}</span></a>`).join('')}
  </nav>`;

  wireControls(root);
  return {
    page: $(root, '#page'),
    setActive(id: string) {
      root.querySelectorAll<HTMLElement>('[data-nav]').forEach((a) => {
        const on = a.dataset.nav === id;
        a.classList.toggle('text-accent', on);
        a.classList.toggle('bg-bg', on && a.closest('aside') !== null);
        a.classList.toggle('text-muted', !on);
        if (on) a.setAttribute('aria-current', 'page');
        else a.removeAttribute('aria-current');
      });
      $(root, '#pageTitle').textContent = id === 'collect' ? 'Data collection' : id === 'events' ? 'Events & trips' : ROUTES.find((r) => r.id === id)?.label ?? '';
    },
  };
}

function wireControls(root: HTMLElement): void {
  const estop = $<HTMLButtonElement>(root, '#estopBtn');
  const resetBtn = $<HTMLButtonElement>(root, '#resetBtn');
  const faultWrap = $(root, '#faultWrap');
  const faultBtn = $(root, '#faultBtn');
  const faultMenu = $(root, '#faultMenu');
  const topState = $(root, '#topState');
  const reconnect = $(root, '#reconnect');
  const noCmds = $(root, '#noCmds');
  let lastKey = '';

  const refresh = () => {
    const ms = motorState();
    const noCmd = store.profile?.commands_supported === false;
    const key = `${ms.kind}|${ms.title}|${store.status?.source.kind}|${store.conn}|${noCmd}`;
    if (key === lastKey) return;
    lastKey = key;
    topState.className = `badge ${ms.border} ${ms.bg} ${ms.text}`;
    topState.textContent = ms.title;
    resetBtn.classList.toggle('hidden', ms.kind !== 'tripped' || noCmd);
    estop.classList.toggle('hidden', noCmd);
    noCmds.classList.toggle('hidden', !noCmd);
    if (noCmd) $(root, '#profName').textContent = store.profile!.name;
    faultWrap.classList.toggle('hidden', store.status?.source.kind !== 'synthetic');
    reconnect.classList.toggle('hidden', store.conn !== 'reconnecting');
    const ver = root.querySelector('#ver');
    if (ver && store.status) ver.textContent = `Backend v${store.status.version}`;
  };
  for (const ev of ['status', 'telemetry', 'prediction', 'conn', 'loaded'] as const) store.on(ev, refresh);
  setInterval(refresh, 2000); // prediction freshness changes with time, not events
  refresh();

  estop.addEventListener('click', async () => {
    estop.disabled = true;
    try {
      await api.command('S', 'dashboard');
      toast('Stop command sent to the motor controller.', 'warn');
    } catch (e) {
      commandError(e, 'STOP');
    } finally {
      estop.disabled = false;
    }
  });

  resetBtn.addEventListener('click', () => openResetDialog());

  faultBtn.addEventListener('click', () => {
    const open = faultMenu.classList.toggle('hidden') === false;
    faultBtn.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', (e) => {
    if (!faultWrap.contains(e.target as Node)) faultMenu.classList.add('hidden');
  });
  faultMenu.querySelectorAll<HTMLButtonElement>('[data-fault]').forEach((b) =>
    b.addEventListener('click', async () => {
      faultMenu.classList.add('hidden');
      try {
        await api.fault(b.dataset.fault!);
        toast(`Simulated ${b.dataset.fault} fault for 5 s.`, 'warn');
      } catch (e) {
        commandError(e, 'fault injection');
      }
    }),
  );
}

export function commandError(e: unknown, what: string): void {
  if (e instanceof ApiError) {
    if (e.status === 401) return toast(`${what} refused: missing or wrong API key. Open Settings and enter it.`, 'error');
    if (e.status === 503) return toast(`${what} NOT delivered: the device is not connected.`, 'error', true);
    if (e.status === 409) return toast(`${what} not possible: ${e.message}.`, 'error');
    if (e.status === 0) return toast(`${what} failed: cannot reach the backend.`, 'error', true);
    return toast(`${what} failed: ${e.message}`, 'error');
  }
  toast(`${what} failed: ${String(e)}`, 'error');
}

function openResetDialog(): void {
  const m = openModal(`
    <form method="dialog" class="flex flex-col gap-4 p-6" id="resetForm" style="max-width:480px">
      <h2 class="font-heading text-xl font-bold text-warn">Reset the relay latch?</h2>
      <p class="rounded-lg border border-warn bg-warn/10 p-3 text-sm text-warn"><strong>Inspect the motor before resetting.</strong> Resetting lets the motor start again. Find out why it tripped (${esc(motorState().title)}) first.</p>
      <label class="text-sm text-muted">Operator name (logged with the command)
        <input class="input mt-1" id="opName" autocomplete="off" maxlength="64" placeholder="Type your name" required>
      </label>
      <div class="flex justify-end gap-2">
        <button type="button" class="btn" data-close>Cancel</button>
        <button type="submit" class="btn btn-warn" id="doReset" disabled>Reset latch</button>
      </div>
    </form>`);
  const name = $<HTMLInputElement>(m.el, '#opName');
  const go = $<HTMLButtonElement>(m.el, '#doReset');
  name.addEventListener('input', () => (go.disabled = name.value.trim().length < 2));
  name.focus();
  $(m.el, '#resetForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const by = name.value.trim();
    if (by.length < 2) return;
    go.disabled = true;
    try {
      await api.command('R', by);
      toast(`Reset sent by ${by}. The state updates when the device releases the latch.`, 'ok');
      m.close();
    } catch (err) {
      commandError(err, 'Reset');
      go.disabled = false;
    }
  });
}
