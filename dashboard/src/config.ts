export type ChartTheme = 'default' | 'mono' | 'contrast';

export interface Settings {
  apiKey: string;
  chartTheme: ChartTheme;
  warnLevel: number;
  stopLevel: number;
}

const KEY = 'trimodal_settings_v1';
const DEFAULTS: Settings = { apiKey: '', chartTheme: 'default', warnLevel: 0.5, stopLevel: 0.9 };

function load(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>;
    const s = { ...DEFAULTS, ...raw };
    if (!(s.warnLevel > 0 && s.warnLevel < s.stopLevel && s.stopLevel <= 1)) {
      s.warnLevel = DEFAULTS.warnLevel;
      s.stopLevel = DEFAULTS.stopLevel;
    }
    return s;
  } catch {
    return { ...DEFAULTS };
  }
}

export const settings: Settings = load();

export function saveSettings(patch: Partial<Settings>): void {
  Object.assign(settings, patch);
  localStorage.setItem(KEY, JSON.stringify(settings));
}
