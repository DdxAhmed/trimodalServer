import { settings } from '../config';
import { colorFor } from '../charts';
import { gaugeSvg } from '../ui/gauge';
import { drawSparkline } from '../ui/sparkline';
import { sevBadge, typeBadge, empty } from '../ui/badges';
import { motorState, predictionAgeMs, predictionFresh, RELAY_UNKNOWN } from '../state';
import { store } from '../store';
import type { ChannelKey } from '../types';
import { $, esc, fmt, fmtAge, fmtTime } from '../util';
import type { PageMount } from '../main';

const TILES: { key: Extract<ChannelKey, 'vib' | 'amps' | 'rpm' | 'temp' | 'mic'>; label: string; unit: string; digits: number }[] = [
  { key: 'vib', label: 'Vibration (RMS)', unit: 'm/s²', digits: 2 },
  { key: 'amps', label: 'Current', unit: 'A', digits: 2 },
  { key: 'rpm', label: 'Speed', unit: 'rpm', digits: 0 },
  { key: 'temp', label: 'Temperature', unit: '°C', digits: 1 },
  { key: 'mic', label: 'Microphone (RMS)', unit: 'ADC', digits: 0 },
];

export const mountOverview: PageMount = (root) => {
  // One card per motor id. Telemetry currently belongs to the single motor; more cards can be added later.
  root.innerHTML = `<div class="flex flex-col gap-4" id="motors"></div>
  <div class="mt-4 grid gap-4 lg:grid-cols-2">
    <section class="card" aria-labelledby="qh"><h2 id="qh" class="card-title">Data quality</h2><div id="quality"></div></section>
    <section class="card" aria-labelledby="eh"><div class="mb-3 flex items-center justify-between"><h2 id="eh" class="card-title !mb-0">Last 5 events</h2><a class="text-sm text-accent hover:underline" href="#/events">All events →</a></div><div id="events"></div></section>
  </div>`;

  const motorsEl = $(root, '#motors');
  let builtFor = '';

  const buildMotors = () => {
    const ids = store.motorIds;
    const key = ids.join('|');
    if (key === builtFor) return;
    builtFor = key;
    motorsEl.innerHTML = ids.map((id) => motorCard(id)).join('');
    lastAggTs = -1;
  };

  let lastAggTs = -1;
  const update = () => {
    buildMotors();
    const ms = motorState();
    for (const card of motorsEl.querySelectorAll<HTMLElement>('[data-motor]')) {
      const badge = $(card, '[data-badge]');
      badge.className = `rounded-xl border-2 px-4 py-3 ${ms.border} ${ms.bg}`;
      $(card, '[data-title]').className = `font-heading text-2xl font-bold md:text-3xl ${ms.text} ${ms.kind === 'tripped' ? 'pulse' : ''}`;
      $(card, '[data-title]').textContent = ms.title;
      $(card, '[data-detail]').textContent = ms.detail === RELAY_UNKNOWN ? '' : ms.detail.replace(` · ${RELAY_UNKNOWN}`, '');
      $(card, '[data-relay]').classList.toggle('hidden', store.motor.lock !== null);

      // AI risk gauge
      const p = store.prediction;
      const fresh = predictionFresh();
      const age = predictionAgeMs();
      $(card, '[data-gauge]').innerHTML = gaugeSvg(p ? p.score : null, settings.warnLevel, settings.stopLevel, !fresh);
      const scoreEl = $(card, '[data-score]');
      scoreEl.textContent = p && fresh ? p.score.toFixed(2) : '–';
      scoreEl.className = `num text-3xl font-medium ${!fresh || !p ? 'text-muted' : p.score >= settings.stopLevel ? 'text-crit' : p.score >= settings.warnLevel ? 'text-warn' : 'text-ok'}`;
      $(card, '[data-label]').innerHTML = !p || !fresh
        ? `<span class="font-semibold text-warn">AI engine offline</span><span class="block text-xs text-muted">${p ? `last prediction ${fmtAge(age)}` : 'no prediction received yet'}</span>`
        : `<span class="font-semibold">${esc(p.label || '(no label)')}</span><span class="block text-xs text-muted">state: ${esc(p.state)} · ${fmtAge(age)}</span>`;

      // tiles
      const last = store.aggs[store.aggs.length - 1];
      for (const t of TILES) {
        const v = last ? last[t.key] : t.key === 'vib' ? store.latest?.vib : store.latest?.[t.key];
        const el = $(card, `[data-val="${t.key}"]`);
        // null = this firmware never sends the channel
        el.textContent = v === null ? 'n/a' : store.receiving && v !== undefined ? fmt(v, t.digits) : '–';
        el.classList.toggle('text-muted', v === null);
        $(card, `[data-unit="${t.key}"]`).classList.toggle('hidden', v === null);
      }
      if (last && last.ts !== lastAggTs) {
        lastAggTs = last.ts;
        for (const t of TILES) drawSparkline($(card, `[data-spark="${t.key}"]`) as HTMLCanvasElement, store.aggs.flatMap((a) => (a[t.key] === null ? [] : [a[t.key] as number])), colorFor(t.key));
      }
    }
    renderQuality();
    renderEvents();
  };

  const q = $(root, '#quality');
  const renderQuality = () => {
    const s = store.status;
    if (!s) return void (q.innerHTML = empty('Waiting for status…'));
    const ql = s.quality;
    const ageMs = ql.last_line_at !== null ? s.time - ql.last_line_at + (Date.now() - store.statusAt) : null;
    const src = s.source;
    const where = src.kind === 'serial' ? `serial ${s.serial?.port ?? '?'} @ ${s.serial?.baud}` : src.kind === 'replay' ? `replay ${String(src.file ?? '').split(/[\\/]/).pop()}` : 'synthetic generator';
    const prof = s.profile;
    const row = (k: string, v: string, cls = '') => `<div class="flex justify-between gap-3 border-b border-line/60 py-1.5 last:border-0"><dt class="text-muted">${k}</dt><dd class="num text-right ${cls}">${v}</dd></div>`;
    q.innerHTML = `<dl class="text-sm">
      ${row('Data', ql.receiving ? 'receiving' : 'NO DATA', ql.receiving ? 'text-ok' : 'text-warn')}
      ${row('Firmware profile', esc(prof.name) + (prof.commands_supported ? '' : ' (no commands)'))}
      ${prof.relay_reported ? '' : row('Relay state', 'unknown', 'text-warn')}
      ${row('Source', esc(where) + (src.connected ? '' : ' (disconnected)'), src.connected ? '' : 'text-warn')}
      ${ql.expected_rate_hz !== null ? row('Expected rate', `${ql.expected_rate_hz} Hz`) : ''}
      ${row('Sample rate', ql.sample_rate_hz !== null ? `${ql.sample_rate_hz} Hz` : '–')}
      ${row('Effective rate', ql.effective_rate_hz !== null ? `${ql.effective_rate_hz} Hz` : '–', ql.effective_rate_hz !== null && (ql.expected_rate_hz ?? ql.sample_rate_hz ?? 0) * 0.97 > ql.effective_rate_hz ? 'text-warn' : '')}
      ${row('Gaps (dropped samples)', `${ql.gaps} (${ql.samples_dropped})`, ql.gaps ? 'text-warn' : '')}
      ${row('Bad lines', String(ql.bad_lines), ql.bad_lines ? 'text-warn' : '')}
      ${row('Device resets', String(ql.device_resets))}
      ${row('Last line', ageMs === null ? '–' : fmtAge(ageMs))}
      ${s.serial?.last_error ? row('Serial error', esc(s.serial.last_error), 'text-crit') : ''}
    </dl>`;
  };

  const ev = $(root, '#events');
  const renderEvents = () => {
    const list = store.events.slice(0, 5);
    ev.innerHTML = list.length
      ? `<ul class="divide-y divide-line/60">${list.map((e) => `<li class="flex flex-wrap items-center gap-x-2 gap-y-1 py-2 text-sm"><span class="num text-xs text-muted">${fmtTime(e.ts)}</span>${typeBadge(e.type)}${sevBadge(e.severity)}<span class="basis-full text-muted md:basis-auto">${esc(e.message)}</span></li>`).join('')}</ul>`
      : empty(store.loaded ? 'No events yet.' : 'Loading events…');
  };

  const offs = [store.on('status', update), store.on('prediction', update), store.on('event', update), store.on('agg', update), store.on('loaded', update)];
  const timer = setInterval(update, 500);
  const onResize = () => { lastAggTs = -1; update(); };
  window.addEventListener('resize', onResize);
  update();
  return () => {
    offs.forEach((f) => f());
    clearInterval(timer);
    window.removeEventListener('resize', onResize);
  };
};

function motorCard(id: string): string {
  return `<section class="card" data-motor="${esc(id)}" aria-label="Motor ${esc(id)}">
    <div class="mb-3 flex items-center justify-between"><h2 class="card-title !mb-0">Motor · ${esc(id)}</h2></div>
    <div class="grid gap-4 lg:grid-cols-[1.1fr_1fr]">
      <div data-badge class="flex flex-col justify-center rounded-xl border-2 px-4 py-3">
        <div data-title class="font-heading text-2xl font-bold"></div>
        <div data-detail class="mt-1 text-sm text-muted"></div>
        <div data-relay class="mt-2 hidden text-sm font-medium text-warn">${RELAY_UNKNOWN}</div>
      </div>
      <div class="flex items-center gap-4 rounded-xl border border-line bg-bg px-4 py-3">
        <div class="w-44 shrink-0 sm:w-52" data-gauge></div>
        <div class="min-w-0">
          <div class="text-xs uppercase tracking-widest text-muted">Risk score</div>
          <div data-score class="num text-3xl font-medium">–</div>
          <div data-label class="mt-1 text-sm"></div>
        </div>
      </div>
    </div>
    <div class="mt-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
      ${TILES.map((t) => `<div class="rounded-xl border border-line bg-bg p-3">
        <div class="text-xs text-muted">${t.label}</div>
        <div class="mt-1 flex items-baseline gap-1.5"><span data-val="${t.key}" class="num text-2xl font-medium">–</span><span data-unit="${t.key}" class="text-xs text-muted">${t.unit}</span></div>
        <canvas data-spark="${t.key}" class="mt-2 h-10 w-full" aria-label="${t.label}, last 60 seconds" role="img"></canvas>
      </div>`).join('')}
    </div>
  </section>`;
}

