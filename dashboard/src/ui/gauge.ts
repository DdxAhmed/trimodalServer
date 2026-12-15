/** Semi-circular risk gauge. score 0..1, higher = worse. */
export function gaugeSvg(score: number | null, warn: number, stop: number, dim: boolean): string {
  const cx = 110, cy = 105, r = 84, sw = 16;
  const pt = (f: number, rad = r) => {
    const a = Math.PI * (1 - f);
    return [cx + rad * Math.cos(a), cy - rad * Math.sin(a)] as const;
  };
  const arc = (f0: number, f1: number, color: string) => {
    const [x0, y0] = pt(f0), [x1, y1] = pt(f1);
    return `<path d="M${x0.toFixed(1)} ${y0.toFixed(1)} A${r} ${r} 0 0 1 ${x1.toFixed(1)} ${y1.toFixed(1)}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="butt" opacity="${dim ? 0.25 : 0.9}"/>`;
  };
  const tick = (f: number, label: string) => {
    const [x0, y0] = pt(f, r - sw / 2 - 3), [x1, y1] = pt(f, r + sw / 2 + 3), [tx, ty] = pt(f, r + sw / 2 + 14);
    return `<line x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}" stroke="#EEF2F5" stroke-width="2"/><text x="${tx}" y="${ty}" fill="#A9BCD0" font-size="10" text-anchor="middle" dominant-baseline="middle" font-family="JetBrains Mono">${label}</text>`;
  };
  let needle = '';
  if (score !== null && !dim) {
    const f = Math.min(1, Math.max(0, score));
    const [nx, ny] = pt(f, r - 8);
    needle = `<line x1="${cx}" y1="${cy}" x2="${nx}" y2="${ny}" stroke="#EEF2F5" stroke-width="3" stroke-linecap="round"/><circle cx="${cx}" cy="${cy}" r="6" fill="#EEF2F5"/>`;
  }
  return `<svg viewBox="0 -18 220 146" class="w-full max-w-[300px]" role="img" aria-label="Risk score gauge">
    ${arc(0, warn, '#3FCF8E')}${arc(warn, stop, '#F2A93B')}${arc(stop, 1, '#E5484D')}
    ${tick(warn, warn.toFixed(2))}${tick(stop, stop.toFixed(2))}${needle}
  </svg>`;
}
