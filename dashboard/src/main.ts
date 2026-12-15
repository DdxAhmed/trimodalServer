import './styles.css';
import { ApiError, api, onUnauthorized } from './api';
import { buildShell } from './shell';
import { store } from './store';
import { esc } from './util';
import { connectWs, onSocketOpen } from './ws';
import { mountCollect } from './pages/collect';
import { mountEvents } from './pages/events';
import { mountHistory } from './pages/history';
import { mountLive } from './pages/live';
import { mountOverview } from './pages/overview';
import { mountSettings } from './pages/settings';

export type Unmount = () => void;
export type PageMount = (root: HTMLElement) => Unmount;

const PAGES: Record<string, PageMount> = {
  overview: mountOverview,
  live: mountLive,
  history: mountHistory,
  events: mountEvents,
  collect: mountCollect,
  settings: mountSettings,
};

async function loadSnapshot(): Promise<void> {
  store.loadError = null;
  try {
    const status = await api.status();
    store.setStatus(status);
    const [live, ev, pred, hist] = await Promise.allSettled([
      api.live(200),
      api.events({ limit: 50 }),
      api.predictions(50),
      api.history({ from: store.serverNow() - 60_000, to: store.serverNow(), channels: ['vib', 'amps', 'rpm', 'temp', 'mic'] }),
    ]);
    if (live.status === 'fulfilled') {
      store.setLiveHistory(live.value.last_10s);
      if (live.value.prediction && store.predictions.length === 0) store.predictions = [live.value.prediction];
    }
    if (ev.status === 'fulfilled') {
      store.events = ev.value.events;
      store.emit('event');
    }
    if (pred.status === 'fulfilled' && pred.value.predictions.length) {
      store.predictions = pred.value.predictions;
      store.emit('prediction');
    }
    if (hist.status === 'fulfilled') store.setAggHistory(hist.value.rows);
  } catch (e) {
    store.loadError = e instanceof ApiError ? e.message : String(e);
  }
  store.loaded = true;
  store.emit('loaded');
}

function boot(): void {
  const app = document.getElementById('app')!;
  const shell = buildShell(app);
  let unmount: Unmount | null = null;
  let current = '';

  const render = () => {
    const id = location.hash.replace(/^#\/?/, '').split('?')[0] || 'overview';
    const route = id in PAGES ? id : 'overview';
    if (route === current) return;
    current = route;
    unmount?.();
    document.querySelectorAll('dialog[open]').forEach((d) => (d as HTMLDialogElement).close());
    shell.setActive(route);
    shell.page.replaceChildren();
    unmount = PAGES[route](shell.page);
    window.scrollTo(0, 0);
  };
  window.addEventListener('hashchange', render);

  onUnauthorized(() => {
    if (current !== 'settings') location.hash = '#/settings';
    else store.emit('loaded');
  });

  onSocketOpen(() => void loadSnapshot());
  store.on('loaded', () => {
    if (store.loadError && !document.getElementById('loadErr')) {
      const bar = document.createElement('div');
      bar.id = 'loadErr';
      bar.className = 'mb-3 flex items-center justify-between gap-3 rounded-lg border border-crit bg-crit/15 p-3 text-sm';
      bar.innerHTML = `<span><strong class="text-crit">Cannot load data:</strong> ${esc(store.loadError)}</span><button class="btn" id="retry">Retry</button>`;
      shell.page.prepend(bar);
      bar.querySelector('#retry')!.addEventListener('click', () => {
        bar.remove();
        void loadSnapshot();
      });
    } else if (!store.loadError) document.getElementById('loadErr')?.remove();
  });

  render();
  connectWs();
  void loadSnapshot();
}

boot();
