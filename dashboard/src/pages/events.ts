import { api, ApiError } from '../api';
import { baseLineOptions, Chart, colorFor, fixedYWidth } from '../charts';
import { store } from '../store';
import type { ApiEvent, Blackbox, EventType, Severity } from '../types';
import { $, esc, fmtDateTime, reasonText } from '../util';
import type { PageMount } from '../main';
import { empty, errorBox, loading, sevBadge, typeBadge } from '../ui/badges';
import { openModal } from '../ui/modal';

const TYPES: EventType[] = ['trip', 'reset', 'status', 'serial', 'prediction_alert', 'command'];
const SEVS: Severity[] = ['info', 'warning', 'error', 'critical'];
const PAGE = 100;

export const mountEvents: PageMount = (root) => {
  let list: ApiEvent[] = [];
  let typeF = '';
  let sevF = '';
  let canMore = false;
  let state: 'loading' | 'ok' | 'error' = 'loading';
  let err = '';

  root.innerHTML = `
  <section class="card">
    <div class="mb-3 flex flex-wrap items-end gap-3">
      <label class="text-sm text-muted">Type<select id="type" class="input mt-1 !w-auto"><option value="">All types</option>${TYPES.map((t) => `<option value="${t}">${t.replace('_', ' ')}</option>`).join('')}</select></label>
      <label class="text-sm text-muted">Severity<select id="sev" class="input mt-1 !w-auto"><option value="">All severities</option>${SEVS.map((t) => `<option value="${t}">${t}</option>`).join('')}</select></label>
      <button class="btn" id="refresh">Refresh</button>
      <span class="text-xs text-muted">Click a <strong>trip</strong> to open its blackbox (the 500 ms before the cut).</span>
    </div>
    <div id="table" class="overflow-x-auto"></div>
  </section>`;
  const table = $(root, '#table');

  const visible = () => list.filter((e) => (!sevF || e.severity === sevF) && (!typeF || e.type === typeF));

  const draw = () => {
    if (state === 'loading') return void (table.innerHTML = loading('events'));
    if (state === 'error') return void (table.innerHTML = errorBox(err));
    const rows = visible();
    if (rows.length === 0) return void (table.innerHTML = empty('No events match these filters.'));
    table.innerHTML = `<table class="w-full min-w-[560px]"><thead><tr><th class="th">Time</th><th class="th">Type</th><th class="th">Severity</th><th class="th">Message</th></tr></thead><tbody>
      ${rows.map((e) => `<tr class="border-t border-line/60 ${e.type === 'trip' ? 'cursor-pointer bg-crit/5 hover:bg-crit/15' : ''}" ${e.type === 'trip' ? `tabindex="0" role="button" data-trip="${e.id}" aria-label="Open blackbox for trip ${e.id}"` : ''}>
        <td class="td num whitespace-nowrap text-xs text-muted">${esc(fmtDateTime(e.ts))}</td><td class="td">${typeBadge(e.type)}</td><td class="td">${sevBadge(e.severity)}</td>
        <td class="td">${esc(e.message)}${e.type === 'trip' ? ' <span class="text-xs text-accent">· open blackbox ›</span>' : ''}</td></tr>`).join('')}
    </tbody></table>
    ${canMore ? `<div class="p-3 text-center"><button class="btn" id="more">Load older</button></div>` : ''}`;
    table.querySelectorAll<HTMLElement>('[data-trip]').forEach((tr) => {
      const open = () => {
        const ev = list.find((x) => x.id === Number(tr.dataset.trip));
        if (ev) void openBlackbox(ev);
      };
      tr.addEventListener('click', open);
      tr.addEventListener('keydown', (k) => (k.key === 'Enter' || k.key === ' ') && (k.preventDefault(), open()));
    });
    table.querySelector('#more')?.addEventListener('click', () => void load(true));
  };

  const load = async (older = false) => {
    if (!older) {
      state = 'loading';
      draw();
    }
    try {
      const r = await api.events({ type: typeF || undefined, limit: PAGE, before_id: older ? list[list.length - 1]?.id : undefined });
      list = older ? [...list, ...r.events] : r.events;
      canMore = r.events.length === PAGE;
      state = 'ok';
    } catch (e) {
      state = 'error';
      err = e instanceof ApiError ? e.message : String(e);
    }
    draw();
  };

  $<HTMLSelectElement>(root, '#type').addEventListener('change', (e) => {
    typeF = (e.target as HTMLSelectElement).value;
    void load();
  });
  $<HTMLSelectElement>(root, '#sev').addEventListener('change', (e) => {
    sevF = (e.target as HTMLSelectElement).value;
    draw();
  });
  $(root, '#refresh').addEventListener('click', () => void load());

  const off = store.on('event', () => {
    const fresh = store.events[0];
    if (!fresh || state !== 'ok' || list.some((x) => x.id === fresh.id)) return;
    if (!typeF || fresh.type === typeF) {
      list.unshift(fresh);
      draw();
    }
  });
  void load();
  return off;
};

type TripData = { sample?: { time_ms?: number } };

async function openBlackbox(trip: ApiEvent): Promise<void> {
  const reason = reasonText((trip.data as { rsn?: number } | null)?.rsn);
  const m = openModal(`
    <div class="p-5">
      <div class="mb-3 flex items-start justify-between gap-3">
        <div><h2 class="font-heading text-xl font-bold text-crit">Trip: ${esc(reason)}</h2><p class="num text-xs text-muted">${esc(fmtDateTime(trip.ts))} · event #${trip.id}</p></div>
        <button class="btn" data-close aria-label="Close">Close ✕</button>
      </div>
      <div id="bb">${loading('blackbox')}</div>
    </div>`);
  const box = $(m.el, '#bb');
  const charts: Chart[] = [];
  m.el.addEventListener('close', () => charts.forEach((c) => c.destroy()));
  try {
    const list = await api.blackboxFor(trip.id);
    if (list.blackbox.length === 0) {
      box.innerHTML = empty('No blackbox was recorded for this trip. It arrives a moment after the trip, or the device sent none.');
      return;
    }
    const bb: Blackbox = await api.blackbox(list.blackbox[0].id);
    if (!bb.samples.length) return void (box.innerHTML = empty('The blackbox is empty.'));
    const t0 = (trip.data as TripData | null)?.sample?.time_ms ?? bb.samples[bb.samples.length - 1].time_ms;
    const pts = bb.samples.map((s) => ({ x: s.time_ms - t0, s, vib: Math.hypot(s.acc_x, s.acc_y, s.acc_z) - 9.81 }));
    const defs: { title: string; unit: string; series: { name: string; color: string; get: (p: (typeof pts)[number]) => number }[] }[] = [
      { title: 'Vibration |a| − 9.81', unit: 'm/s²', series: [{ name: 'vib', color: colorFor('vib'), get: (p) => p.vib }] },
      { title: 'Acceleration', unit: 'm/s²', series: [{ name: 'x', color: colorFor('acc_x'), get: (p) => p.s.acc_x }, { name: 'y', color: colorFor('acc_y'), get: (p) => p.s.acc_y }, { name: 'z', color: colorFor('acc_z'), get: (p) => p.s.acc_z }] },
      { title: 'Current', unit: 'A', series: [{ name: 'amps', color: colorFor('amps'), get: (p) => p.s.amps }] },
      { title: 'Speed', unit: 'rpm', series: [{ name: 'rpm', color: colorFor('rpm'), get: (p) => p.s.rpm }] },
      { title: 'Temperature', unit: '°C', series: [{ name: 'temp', color: colorFor('temp'), get: (p) => p.s.temp }] },
      { title: 'Microphone RMS', unit: 'ADC', series: [{ name: 'mic', color: colorFor('mic'), get: (p) => p.s.mic }] },
    ];
    box.innerHTML = `<p class="mb-3 text-sm text-muted">${bb.samples.length} samples at full rate. The red line marks the trip moment (t = 0).</p>
      <div class="grid gap-3 md:grid-cols-2">${defs.map((d, i) => `<div class="rounded-lg border border-line bg-bg p-2"><div class="mb-1 text-xs uppercase tracking-wider text-muted">${d.title} <span class="normal-case tracking-normal">(${d.unit})</span></div><div class="h-[150px]"><canvas data-b="${i}" role="img" aria-label="${d.title} before the trip"></canvas></div></div>`).join('')}</div>`;
    const tripLine = {
      id: 'tripLine',
      afterDatasetsDraw(chart: Chart) {
        const { ctx, chartArea, scales } = chart;
        const x = scales.x.getPixelForValue(0);
        if (x < chartArea.left - 1 || x > chartArea.right + 1) return;
        ctx.save();
        ctx.strokeStyle = '#E5484D';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x, chartArea.top);
        ctx.lineTo(x, chartArea.bottom);
        ctx.stroke();
        ctx.fillStyle = '#E5484D';
        ctx.font = '600 10px Inter, sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText('TRIP', x - 4, chartArea.top + 10);
        ctx.restore();
      },
    };
    defs.forEach((d, i) => {
      const opts = baseLineOptions()!;
      charts.push(
        new Chart($(box, `[data-b="${i}"]`) as HTMLCanvasElement, {
          type: 'line',
          data: { datasets: d.series.map((s) => ({ label: s.name, data: pts.map((p) => ({ x: p.x, y: s.get(p) })), borderColor: s.color, backgroundColor: s.color })) },
          options: {
            ...opts,
            plugins: { ...opts.plugins, decimation: { enabled: false }, legend: { display: d.series.length > 1, labels: { boxWidth: 10 } }, tooltip: { enabled: true } },
            scales: {
              x: { type: 'linear', max: Math.max(0, pts[pts.length - 1].x), ticks: { callback: (v) => `${Number(v)} ms`, maxTicksLimit: 6 }, grid: { color: '#1d2c44' } },
              y: { ...fixedYWidth(52), grid: { color: '#1d2c44' }, grace: '8%' },
            },
          },
          plugins: [tripLine],
        }),
      );
    });
  } catch (e) {
    box.innerHTML = errorBox(e instanceof ApiError ? e.message : String(e));
  }
}
