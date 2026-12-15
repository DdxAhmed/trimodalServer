import {
  Chart,
  Decimation,
  Filler,
  Legend,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Tooltip,
  type ChartConfiguration,
} from 'chart.js';
import zoomPlugin from 'chartjs-plugin-zoom';
import { settings } from './config';
import type { ChannelKey } from './types';

Chart.register(LineController, LineElement, PointElement, LinearScale, Filler, Tooltip, Legend, Decimation, zoomPlugin);
Chart.defaults.font.family = '"JetBrains Mono", ui-monospace, monospace';
Chart.defaults.font.size = 11;
Chart.defaults.color = '#A9BCD0';
Chart.defaults.borderColor = '#1d2c44';
Chart.defaults.animation = false;

export interface ChannelMeta { key: ChannelKey; label: string; unit: string; digits: number }
export const CHANNELS: ChannelMeta[] = [
  { key: 'vib', label: 'Vibration |a| − 9.81', unit: 'm/s²', digits: 2 },
  { key: 'amps', label: 'Current', unit: 'A', digits: 2 },
  { key: 'rpm', label: 'Speed', unit: 'rpm', digits: 0 },
  { key: 'temp', label: 'Temperature', unit: '°C', digits: 1 },
  { key: 'mic', label: 'Microphone RMS', unit: 'ADC', digits: 0 },
  { key: 'acc_x', label: 'Acceleration X', unit: 'm/s²', digits: 2 },
  { key: 'acc_y', label: 'Acceleration Y', unit: 'm/s²', digits: 2 },
  { key: 'acc_z', label: 'Acceleration Z', unit: 'm/s²', digits: 2 },
];
export const channelMeta = (k: ChannelKey): ChannelMeta => CHANNELS.find((c) => c.key === k)!;

const PALETTES = {
  default: { vib: '#2BD4E8', amps: '#F2A93B', rpm: '#3FCF8E', temp: '#FF7A59', mic: '#B58CFF', acc_x: '#6EA8FE', acc_y: '#3FCF8E', acc_z: '#F2A93B' },
  mono: { vib: '#2BD4E8', amps: '#2BD4E8', rpm: '#2BD4E8', temp: '#2BD4E8', mic: '#2BD4E8', acc_x: '#2BD4E8', acc_y: '#7fe6f2', acc_z: '#1796a6' },
  contrast: { vib: '#FFFFFF', amps: '#FFE066', rpm: '#7CFFB2', temp: '#FF9F80', mic: '#E0B8FF', acc_x: '#FFFFFF', acc_y: '#FFE066', acc_z: '#7CFFB2' },
} as const;

export const colorFor = (k: ChannelKey): string => PALETTES[settings.chartTheme][k];

export const hexA = (hex: string, a: number): string => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
};

/** Keeps the y axes the same width so stacked charts line up on the shared time axis. */
export const fixedYWidth = (w = 58) => ({ afterFit: (s: { width: number }) => { s.width = w; } });

export const baseLineOptions = (): ChartConfiguration<'line'>['options'] => ({
  responsive: true,
  maintainAspectRatio: false,
  animation: false,
  parsing: false,
  normalized: true,
  interaction: { mode: 'nearest', axis: 'x', intersect: false },
  plugins: { legend: { display: false }, decimation: { enabled: true, algorithm: 'min-max' } },
  elements: { point: { radius: 0 }, line: { borderWidth: 1.4, tension: 0 } },
});
export { Chart };
