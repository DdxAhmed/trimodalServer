import { ApiError, api } from '../api';
import { saveSettings, settings, type ChartTheme } from '../config';
import { store } from '../store';
import { $, esc } from '../util';
import type { PageMount } from '../main';

export const mountSettings: PageMount = (root) => {
  const draw = () => {
    root.innerHTML = `
    ${store.authProblem ? `<div class="mb-4 rounded-lg border border-crit bg-crit/15 p-4 text-sm" role="alert"><strong class="text-crit">The backend refused the last command (401).</strong> Its API key is missing or wrong. Enter the key below (the value of <code class="num">API_KEY</code> in the backend's .env) and press Save, then repeat the action.</div>` : ''}
    <div class="grid max-w-3xl gap-4">
      <section class="card" aria-labelledby="k"><h2 id="k" class="card-title">API key</h2>
        <p class="mb-3 text-sm text-muted">Sent as <span class="num">X-API-Key</span> on every command (stop, reset, recordings, simulate). Stored only in this browser.</p>
        <div class="flex flex-wrap gap-2"><input id="key" type="password" class="input !w-auto flex-1" autocomplete="off" placeholder="API key" value="${esc(settings.apiKey)}" aria-label="API key"><button class="btn" id="show">Show</button><button class="btn btn-primary" id="save">Save</button><button class="btn" id="test">Test connection</button></div>
        <div id="result" class="mt-3 text-sm" role="status"></div>
      </section>
      <section class="card" aria-labelledby="g"><h2 id="g" class="card-title">Risk gauge levels</h2>
        <p class="mb-3 text-sm text-muted">Score at which the gauge turns amber (warning) and red (stop). Stored in this browser until the backend provides them.</p>
        <div class="grid grid-cols-2 gap-3"><label class="text-sm text-muted">Warning level<input id="warn" type="number" step="0.05" min="0.05" max="0.95" class="input num mt-1" value="${settings.warnLevel}"></label><label class="text-sm text-muted">Stop level<input id="stop" type="number" step="0.05" min="0.1" max="1" class="input num mt-1" value="${settings.stopLevel}"></label></div>
        <div id="lvlErr" class="mt-2 hidden text-sm text-crit"></div>
        <button class="btn btn-primary mt-3" id="saveLvl">Save levels</button>
      </section>
      <section class="card" aria-labelledby="t"><h2 id="t" class="card-title">Chart theme</h2>
        <select id="theme" class="input !w-auto">${(['default', 'mono', 'contrast'] as ChartTheme[]).map((t) => `<option value="${t}" ${settings.chartTheme === t ? 'selected' : ''}>${t === 'default' ? 'Colour per channel' : t === 'mono' ? 'Cyan only' : 'High contrast'}</option>`).join('')}</select>
        <p class="mt-2 text-xs text-muted">Applies to charts opened from now on.</p>
      </section>
    </div>`;
    wire();
  };

  const wire = () => {
    const key = $<HTMLInputElement>(root, '#key');
    const result = $(root, '#result');
    $(root, '#show').addEventListener('click', (e) => {
      key.type = key.type === 'password' ? 'text' : 'password';
      (e.currentTarget as HTMLElement).textContent = key.type === 'password' ? 'Show' : 'Hide';
    });
    $(root, '#save').addEventListener('click', () => {
      saveSettings({ apiKey: key.value.trim() });
      store.authProblem = false;
      root.querySelector('[role="alert"]')?.remove();
      result.innerHTML = '<span class="text-ok">Saved.</span>';
    });
    $(root, '#test').addEventListener('click', async () => {
      saveSettings({ apiKey: key.value.trim() });
      result.textContent = 'Testing…';
      try {
        await api.status();
      } catch {
        result.innerHTML = '<span class="font-semibold text-crit">Cannot reach the backend.</span>';
        return;
      }
      try {
        await api.probeKey();
        result.innerHTML = '<span class="text-ok">Connected. The backend accepted the request.</span>';
      } catch (e) {
        if (e instanceof ApiError && e.status === 400) {
          store.authProblem = false;
          root.querySelector('[role="alert"]')?.remove();
          result.innerHTML = '<span class="font-semibold text-ok">Connected. The API key is accepted</span> <span class="text-muted">(or the backend has auth turned off).</span>';
        } else if (e instanceof ApiError && e.status === 401) {
          result.innerHTML = '<span class="font-semibold text-crit">Connected, but the API key is wrong or missing.</span>';
        } else result.innerHTML = `<span class="text-crit">${esc(e instanceof Error ? e.message : String(e))}</span>`;
      }
    });
    $(root, '#saveLvl').addEventListener('click', () => {
      const w = Number($<HTMLInputElement>(root, '#warn').value);
      const s = Number($<HTMLInputElement>(root, '#stop').value);
      const err = $(root, '#lvlErr');
      if (!(w > 0 && w < s && s <= 1)) {
        err.textContent = 'Levels must satisfy 0 < warning < stop ≤ 1.';
        err.classList.remove('hidden');
        return;
      }
      err.classList.add('hidden');
      saveSettings({ warnLevel: w, stopLevel: s });
      err.textContent = '';
      $(root, '#saveLvl').textContent = 'Saved ✓';
    });
    $<HTMLSelectElement>(root, '#theme').addEventListener('change', (e) => saveSettings({ chartTheme: (e.target as HTMLSelectElement).value as ChartTheme }));
  };

  draw();
  const off = store.on('loaded', () => {
    // 401 while on this page: re-render to show the explanation
    if (store.authProblem && !root.querySelector('[role="alert"]')) draw();
  });
  return off;
};
