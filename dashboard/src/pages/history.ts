import { api, ApiError } from '../api';
import { baseLineOptions, Chart, CHANNELS, channelMeta, colorFor, fixedYWidth, hexA } from '../charts';
import { store } from '../store';
import type { ChannelKey, HistoryResponse } from '../types';
import { $, downloadText, esc, fmtDateTime, toLocalInput } from '../util';
import type { PageMount } from '../main';
import { empty, errorBox, loading } from '../ui/badges';
import { toast } from '../ui/toast';

const QUICK = [
  { label: '15 min', ms: 15 * 60_000 },
  { label: '1 h', ms: 3600_000 },
  { label: '24 h', ms: 24 * 3600_000 },
  { label: '7 d', ms: 7 * 24 * 3600_000 },
];
const STATS = ['mean', 'min', 'max', 'rms'] as const;

export const mountHistory: PageMount = (root) => {
  const selected = new Set<ChannelKey>(['vib', 'amps', 'rpm', 'temp']);
  let data: HistoryResponse | null = null;
  const charts: Chart<'line'>[] = [];
  let syncing = false;

  root.innerHTML = `
  <section class="card mb-4">
    <div class="flex flex-wrap items-end gap-3">
      <div class="flex gap-2" role="group" aria-label="Quick ranges">${QUICK.map((q, i) => `<button class="btn" data-q="${i}">${q.label}</button>`).join('')}</div>
      <label class="text-sm text-muted">From<input type="datetime-local" id="from" class="input mt-1"></label>
      <label class="text-sm text-muted">To<input type="datetime-local" id="to" class="input mt-1"></label>
      <button class="btn btn-primary" id="apply">Apply</button>
      <button class="btn" id="resetZoom">Reset zoom</button>
      <button class="btn" id="csv" disabled>Export CSV (visible)</button>
    </div>
    <fieldset class="mt-3 flex flex-wrap gap-x-4 gap-y-2"><legend class="sr-only">Channels</legend>
      ${CHANNELS.map((c) => `<label class="flex items-center gap-2 text-sm"><input type="checkbox" data-ch="${c.key}" ${selected.has(c.key) ? 'checked' : ''} class="h-4 w-4 accent-[#2BD4E8]">${c.label}</label>`).join('')}
    </fieldset>
    <p class="mt-3 text-xs text-muted">Line = mean per second (or per bucket on long ranges), shaded band = min…max. Scroll or pinch to zoom, drag to pan. Vibration has RMS only.</p>
  </section>
  <div id="out"></div>`;

  const out = $(root, '#out');
  const fromEl = $<HTMLInputElement>(root, '#from');
  const toEl = $<HTMLInputElement>(root, '#to');
  const csvBtn = $<HTMLButtonElement>(root, '#csv');

  const setRange = (ms: number) => {
    const now = store.serverNow();
    toEl.value = toLocalInput(now);
    fromEl.value = toLocalInput(now - ms);
  };
  setRange(QUICK[1].ms);

  const destroyCharts = () => {
    charts.splice(0).forEach((c) => c.destroy());
  };

  const syncAll = (src: Chart) => {
    if (syncing) return;
    syncing = true;
    const { min, max } = src.scales.x;
    for (const c of charts) {
      if (c === src) continue;
      c.options.scales!.x!.min = min;
      c.options.scales!.x!.max = max;
      c.update('none');
    }
    syncing = false;
  };

  const render = () => {
    destroyCharts();
    if (!data) return;
    if (data.rows.length === 0) {
      out.innerHTML = `<div class="card">${empty('No data stored for this range. History is kept for 30 days, one row per second while the device sends data.')}</div>`;
      csvBtn.disabled = true;
      return;
    }
    csvBtn.disabled = false;
    const picked = (data.channels as ChannelKey[]).filter((c) => selected.has(c));
    // channels the firmware never sent are all-null: say so instead of drawing an empty chart
    const chans = picked.filter((c) => c === 'vib' || data!.rows.some((r) => r[c as Exclude<ChannelKey, 'vib'>]));
    const na = picked.filter((c) => !chans.includes(c)).map((c) => channelMeta(c).label);
    out.innerHTML = `${na.length ? `<p class="mb-2 rounded-lg border border-line bg-card p-3 text-sm text-muted"><strong>n/a</strong> in this range (not sent by the firmware): ${esc(na.join(', '))}</p>` : ''}<p class="mb-2 text-sm text-muted">${data.count} rows · ${data.step_s > 1 ? `${data.step_s} s buckets` : '1 s resolution'} · ${esc(fmtDateTime(data.from))} → ${esc(fmtDateTime(data.to))}</p>
    <div class="flex flex-col gap-3">${chans.map((k) => {
      const m = channelMeta(k);
      return `<section class="card !p-3"><h2 class="card-title !mb-1">${m.label} <span class="normal-case tracking-normal">(${m.unit})</span></h2><div class="h-[190px]"><canvas data-h="${k}" role="img" aria-label="${m.label} history"></canvas></div></section>`;
    }).join('')}</div>`;
    const span = data.to - data.from;
    chans.forEach((k, i) => {
      const color = colorFor(k);
      const rows = data!.rows;
      const mean = rows.flatMap((r) => (k === 'vib' ? (r.vib ? [{ x: r.ts, y: r.vib.rms }] : []) : r[k] ? [{ x: r.ts, y: r[k]!.mean }] : []));
      const datasets: any[] = [];
      if (k !== 'vib') {
        datasets.push({ data: rows.flatMap((r) => (r[k as Exclude<ChannelKey, 'vib'>] ? [{ x: r.ts, y: r[k as Exclude<ChannelKey, 'vib'>]!.min }] : [])), borderWidth: 0, backgroundColor: hexA(color, 0.18), fill: false, pointRadius: 0 });
        datasets.push({ data: rows.flatMap((r) => (r[k as Exclude<ChannelKey, 'vib'>] ? [{ x: r.ts, y: r[k as Exclude<ChannelKey, 'vib'>]!.max }] : [])), borderWidth: 0, backgroundColor: hexA(color, 0.18), fill: '-1', pointRadius: 0 });
      }
      datasets.push({ data: mean, borderColor: color, backgroundColor: color });
      const opts = baseLineOptions()!;
      const last = i === chans.length - 1;
      charts.push(
        new Chart($(out, `[data-h="${k}"]`) as HTMLCanvasElement, {
          type: 'line',
          data: { datasets },
          options: {
            ...opts,
            interaction: { mode: 'nearest', axis: 'x', intersect: false },
            plugins: {
              ...opts.plugins,
              decimation: { enabled: false },
              tooltip: { callbacks: { title: (it) => fmtDateTime(Number(it[0].parsed.x)) } },
              zoom: {
                zoom: { wheel: { enabled: true }, pinch: { enabled: true }, mode: 'x', onZoomComplete: ({ chart }) => syncAll(chart) },
                pan: { enabled: true, mode: 'x', onPanComplete: ({ chart }) => syncAll(chart) },
                limits: { x: { min: data!.from, max: data!.to, minRange: 5000 } },
              },
            },
            scales: {
              x: {
                type: 'linear', min: data!.from, max: data!.to,
                ticks: { display: true, maxTicksLimit: last ? 8 : 6, callback: (v) => { const d = new Date(Number(v)); return span > 36 * 3600_000 ? d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : d.toLocaleTimeString([], { hour12: false }); } },
                grid: { color: '#1d2c44' },
              },
              y: { ...fixedYWidth(), grid: { color: '#1d2c44' }, grace: '8%' },
            },
          },
        }),
      );
    });
  };

  const load = async () => {
    const from = new Date(fromEl.value).getTime();
    const to = new Date(toEl.value).getTime();
    if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return toast('Pick a valid range: From must be before To.', 'error');
    if (selected.size === 0) return toast('Select at least one channel.', 'warn');
    out.innerHTML = `<div class="card">${loading('history')}</div>`;
    destroyCharts();
    try {
      data = await api.history({ from, to, channels: [...selected] });
      render();
    } catch (e) {
      data = null;
      out.innerHTML = `<div class="card">${errorBox(e instanceof ApiError ? e.message : String(e))}</div>`;
    }
  };

  root.querySelectorAll<HTMLButtonElement>('[data-q]').forEach((b) =>
    b.addEventListener('click', () => {
      setRange(QUICK[Number(b.dataset.q)].ms);
      void load();
    }),
  );
  root.querySelectorAll<HTMLInputElement>('[data-ch]').forEach((cb) =>
    cb.addEventListener('change', () => {
      const k = cb.dataset.ch as ChannelKey;
      cb.checked ? selected.add(k) : selected.delete(k);
    }),
  );
  $(root, '#apply').addEventListener('click', () => void load());
  $(root, '#resetZoom').addEventListener('click', () => {
    charts.forEach((c) => c.resetZoom());
    if (charts[0]) syncAll(charts[0]);
  });
  csvBtn.addEventListener('click', () => {
    if (!data || !charts[0]) return;
    const { min, max } = charts[0].scales.x;
    const rows = data.rows.filter((r) => r.ts >= min && r.ts <= max);
    const chans = (data.channels as ChannelKey[]).filter((c) => selected.has(c));
    const head = ['time_iso', 'ts_ms', 'n', 'lock', 'rsn', ...chans.flatMap((c) => (c === 'vib' ? ['vib_rms'] : STATS.map((s) => `${c}_${s}`)))];
    const lines = rows.map((r) =>
      [new Date(r.ts).toISOString(), r.ts, r.n, r.lock, r.rsn, ...chans.flatMap((c) => (c === 'vib' ? [r.vib?.rms ?? ''] : STATS.map((s) => r[c as Exclude<ChannelKey, 'vib'>]?.[s] ?? '')))].join(','),
    );
    downloadText(`trimodal_history_${new Date(min).toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`, [head.join(','), ...lines].join('\n') + '\n');
    toast(`Exported ${rows.length} rows.`, 'ok');
  });

  void load();
  return () => destroyCharts();
};
