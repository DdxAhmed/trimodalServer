import { baseLineOptions, CHANNELS, Chart, channelMeta, colorFor, fixedYWidth } from '../charts';
import { store, type LivePoint } from '../store';
import type { ChannelKey } from '../types';
import { $, fmt } from '../util';
import type { PageMount } from '../main';
import { empty } from '../ui/badges';

const KEYS = ['vib', 'amps', 'rpm', 'temp', 'mic'] as const satisfies readonly ChannelKey[];

export const mountLive: PageMount = (root) => {
  let windowMs = 30_000;
  let paused = false;
  let xMax = 0;
  root.innerHTML = `
  <div class="mb-3 flex flex-wrap items-center gap-2">
    <button class="btn" id="pause" aria-pressed="false">Pause</button>
    <label class="flex items-center gap-2 text-sm text-muted">Window
      <select id="win" class="input !w-auto !min-h-10">
        <option value="10000">10 s</option><option value="30000" selected>30 s</option><option value="60000">60 s</option>
      </select></label>
    <span id="state" class="text-sm text-muted"></span>
  </div>
  <div id="emptyMsg" class="hidden card">${empty('No data is arriving. Charts will start as soon as the device sends samples.')}</div>
  <div class="flex flex-col gap-3" id="charts">
    ${KEYS.map((k) => {
      const m = channelMeta(k);
      return `<section class="card !p-3"><div class="mb-1 flex items-baseline justify-between"><h2 class="card-title !mb-0">${m.label} <span class="normal-case tracking-normal">(${m.unit})</span></h2><span class="num text-lg" data-now="${k}">–</span></div><div class="hidden h-[150px] items-center justify-center rounded-lg border border-dashed border-line text-sm text-muted md:h-[170px]" data-na="${k}">n/a: this firmware does not send ${m.label.toLowerCase()}</div><div class="h-[150px] md:h-[170px]" data-box="${k}"><canvas data-c="${k}" aria-label="${m.label} live chart" role="img"></canvas></div></section>`;
    }).join('')}
  </div>`;

  const charts = new Map<ChannelKey, Chart<'line'>>();
  KEYS.forEach((k, i) => {
    const last = i === KEYS.length - 1;
    const opts = baseLineOptions()!;
    charts.set(
      k,
      new Chart($(root, `[data-c="${k}"]`) as HTMLCanvasElement, {
        type: 'line',
        data: { datasets: [{ data: [], borderColor: colorFor(k), backgroundColor: colorFor(k) }] },
        options: {
          ...opts,
          plugins: { ...opts.plugins, tooltip: { enabled: false } },
          scales: {
            x: {
              type: 'linear',
              ticks: { display: last, stepSize: windowMs > 30000 ? 10000 : 5000, callback: (v) => `${Math.round((Number(v) - xMax) / 1000)} s` },
              grid: { color: '#1d2c44' },
            },
            y: { ...fixedYWidth(), grid: { color: '#1d2c44' }, grace: '10%' },
          },
        },
      }),
    );
  });

  const redraw = () => {
    const pts = store.live;
    const last = pts[pts.length - 1];
    $(root, '#emptyMsg').classList.toggle('hidden', store.receiving || pts.length > 0);
    $(root, '#state').textContent = paused ? 'Paused: data keeps buffering in the background' : store.receiving ? 'Live' : 'NO DATA';
    if (!last) return;
    xMax = last.t;
    const from = xMax - windowMs;
    let start = 0;
    while (start < pts.length && pts[start].t < from) start++;
    const view = pts.slice(start);
    for (const k of KEYS) {
      const c = charts.get(k)!;
      const na = last[k] === null;
      $(root, `[data-na="${k}"]`).classList.toggle('hidden', !na);
      $(root, `[data-na="${k}"]`).classList.toggle('flex', na);
      $(root, `[data-box="${k}"]`).classList.toggle('hidden', na);
      if (na) {
        $(root, `[data-now="${k}"]`).textContent = 'n/a';
        continue;
      }
      c.data.datasets[0].data = view.flatMap((p: LivePoint) => (p[k] === null ? [] : [{ x: p.t, y: p[k] as number }]));
      c.options.scales!.x!.min = from;
      c.options.scales!.x!.max = xMax;
      c.update('none');
      const m = CHANNELS.find((x) => x.key === k)!;
      $(root, `[data-now="${k}"]`).textContent = store.receiving ? fmt(last[k], m.digits) : '–';
    }
  };

  // ~10 redraws per second, whatever the incoming rate
  const timer = setInterval(() => !paused && redraw(), 100);
  const off = store.on('conn', () => !paused && redraw());

  $(root, '#pause').addEventListener('click', (e) => {
    paused = !paused;
    const b = e.currentTarget as HTMLButtonElement;
    b.textContent = paused ? 'Resume' : 'Pause';
    b.setAttribute('aria-pressed', String(paused));
    if (!paused) redraw();
    else $(root, '#state').textContent = 'Paused: data keeps buffering in the background';
  });
  $<HTMLSelectElement>(root, '#win').addEventListener('change', (e) => {
    windowMs = Number((e.target as HTMLSelectElement).value);
    redraw();
  });
  redraw();
  return () => {
    clearInterval(timer);
    off();
    charts.forEach((c) => c.destroy());
  };
};
