import { api, ApiError } from '../api';
import { store } from '../store';
import type { ActiveRecording, RecordingRow } from '../types';
import { $, esc, fmtBytes, fmtDateTime, fmtDuration } from '../util';
import type { PageMount } from '../main';
import { empty, errorBox, loading } from '../ui/badges';
import { commandError } from '../shell';
import { toast } from '../ui/toast';

const QUICK = ['normal', 'imbalance', 'misalignment', 'bearing'];
const LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export const mountCollect: PageMount = (root) => {
  let active: ActiveRecording | null = store.status?.recording ?? null;
  let rows: RecordingRow[] = [];
  let listState: 'loading' | 'ok' | 'error' = 'loading';
  let err = '';

  root.innerHTML = `
  <div class="grid gap-4 xl:grid-cols-[minmax(340px,420px)_1fr]">
    <section class="card min-w-0" aria-labelledby="rh">
      <h2 id="rh" class="card-title">Record a training run</h2>
      <label class="text-sm text-muted" for="label">Label (the class the AI will learn)</label>
      <input id="label" class="input mt-1" value="normal" maxlength="64" autocomplete="off" spellcheck="false">
      <div class="mt-2 flex flex-wrap gap-2" role="group" aria-label="Quick labels">${QUICK.map((q) => `<button class="btn !min-h-9 !px-3 !py-1" data-pick="${q}">${q}</button>`).join('')}</div>
      <div id="labelErr" class="mt-2 hidden text-sm text-crit"></div>
      <div class="mt-4 flex gap-2">
        <button class="btn btn-primary flex-1" id="start">Start recording</button>
        <button class="btn btn-danger flex-1" id="stop">Stop</button>
      </div>
      <div id="live" class="mt-4 rounded-xl border border-line bg-bg p-4"></div>
    </section>
    <section class="card min-w-0" aria-labelledby="lh">
      <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id="lh" class="card-title !mb-0">Recordings</h2>
        <a class="btn btn-primary" href="/api/recordings/export.zip" download>Download dataset ZIP</a>
      </div>
      <p class="mb-3 text-sm text-muted">This ZIP (one folder per label, with CSV files) is exactly what you upload to the training app.</p>
      <div id="list" class="overflow-x-auto"></div>
    </section>
  </div>`;

  const labelEl = $<HTMLInputElement>(root, '#label');
  const startBtn = $<HTMLButtonElement>(root, '#start');
  const stopBtn = $<HTMLButtonElement>(root, '#stop');
  const liveEl = $(root, '#live');
  const listEl = $(root, '#list');

  const drawLive = () => {
    startBtn.disabled = !!active;
    stopBtn.disabled = !active;
    labelEl.disabled = !!active;
    root.querySelectorAll<HTMLButtonElement>('[data-pick]').forEach((b) => (b.disabled = !!active));
    if (!active) {
      liveEl.innerHTML = `<div class="text-sm text-muted">Not recording. ${store.receiving ? 'Data is arriving, ready to record.' : '<strong class="text-warn">No data is arriving</strong>, a recording would stay empty.'}</div>`;
      return;
    }
    const el = store.serverNow() - active.started_at;
    liveEl.innerHTML = `<div class="flex items-center gap-2 text-sm font-semibold text-crit"><span class="pulse h-2.5 w-2.5 rounded-full bg-crit"></span>RECORDING “${esc(active.label)}”</div>
      <div class="mt-3 grid grid-cols-2 gap-3"><div><div class="text-xs text-muted">Elapsed</div><div class="num text-2xl sm:text-3xl">${fmtDuration(el)}</div></div><div><div class="text-xs text-muted">Samples</div><div class="num text-2xl sm:text-3xl">${active.samples.toLocaleString()}</div></div></div>
      ${store.receiving ? '' : '<div class="mt-3 text-sm font-semibold text-warn">No data is arriving right now.</div>'}`;
  };

  const drawList = () => {
    if (listState === 'loading') return void (listEl.innerHTML = loading('recordings'));
    if (listState === 'error') return void (listEl.innerHTML = errorBox(err));
    if (!rows.length) return void (listEl.innerHTML = empty('No recordings yet. Pick a label and press Start.'));
    listEl.innerHTML = `<table class="w-full min-w-[520px]"><thead><tr><th class="th">Label</th><th class="th">Started</th><th class="th">Duration</th><th class="th text-right">Samples</th><th class="th text-right">Size</th><th class="th">State</th></tr></thead><tbody>
    ${rows.map((r) => `<tr class="border-t border-line/60"><td class="td font-semibold">${esc(r.label)}</td><td class="td num text-xs">${esc(fmtDateTime(r.started_at))}</td><td class="td num">${fmtDuration((r.stopped_at ?? store.serverNow()) - r.started_at)}</td><td class="td num text-right">${r.samples.toLocaleString()}</td><td class="td num text-right">${fmtBytes(r.size_bytes)}</td><td class="td">${r.active ? '<span class="badge border-crit text-crit">RECORDING</span>' : r.samples === 0 ? '<span class="badge border-warn text-warn">EMPTY</span>' : '<span class="badge border-line text-muted">saved</span>'}</td></tr>`).join('')}</tbody></table>`;
  };

  const refresh = async () => {
    try {
      const r = await api.recordings();
      rows = r.recordings;
      active = r.active;
      listState = 'ok';
    } catch (e) {
      if (listState !== 'ok') {
        listState = 'error';
        err = e instanceof ApiError ? e.message : String(e);
      }
    }
    drawLive();
    drawList();
  };

  root.querySelectorAll<HTMLButtonElement>('[data-pick]').forEach((b) => b.addEventListener('click', () => (labelEl.value = b.dataset.pick!)));
  startBtn.addEventListener('click', async () => {
    const label = labelEl.value.trim();
    const errEl = $(root, '#labelErr');
    if (!LABEL_RE.test(label)) {
      errEl.textContent = 'Use letters, digits, _ or - only (max 64), starting with a letter or digit.';
      errEl.classList.remove('hidden');
      return;
    }
    errEl.classList.add('hidden');
    startBtn.disabled = true;
    try {
      active = await api.startRecording(label);
      toast(`Recording “${label}” started.`, 'ok');
    } catch (e) {
      commandError(e, 'Start recording');
    }
    await refresh();
  });
  stopBtn.addEventListener('click', async () => {
    stopBtn.disabled = true;
    try {
      const r = await api.stopRecording();
      toast(`Saved ${r.samples.toLocaleString()} samples to ${r.label}/.`, 'ok');
    } catch (e) {
      commandError(e, 'Stop recording');
    }
    await refresh();
  });

  const tick = setInterval(() => {
    if (active) void refresh(); // live sample counter
    else drawLive();
  }, 1000);
  drawLive();
  drawList();
  void refresh();
  return () => clearInterval(tick);
};
