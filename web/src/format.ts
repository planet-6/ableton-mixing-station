import type { Param, Taper } from './protocol.ts';

export const norm = (p: Param, v = p.v): number => (p.max === p.min ? 0 : (v - p.min) / (p.max - p.min));
export const denorm = (p: Param, n: number): number => p.min + n * (p.max - p.min);
export const clamp = (v: number, a = 0, b = 1): number => Math.max(a, Math.min(b, v));
/** Live's letter for return i and its send: A, B, … */
export const sendLetter = (i: number): string => String.fromCharCode(65 + i);

/** "-12.0 dB" → -12, "-inf dB" → -Infinity, anything else → NaN */
export function parseDb(s: string): number {
  if (/-inf/i.test(s)) return -Infinity;
  const m = /(-?\d+(?:\.\d+)?)\s*dB/.exec(s);
  return m ? Number(m[1]) : NaN;
}

/** Normalized fader position for a dB value, from Live's own value texts (linear between the 101 samples). */
export function dbToNorm(texts: string[] | undefined, db: number): number | null {
  if (!texts || texts.length < 2) return null;
  const vals = texts.map(parseDb);
  for (let i = 1; i < vals.length; i++) {
    const a = vals[i - 1], b = vals[i];
    if (!Number.isFinite(b) || b < db) continue;
    if (!Number.isFinite(a)) return i / 100;
    return (i - 1 + (db - a) / (b - a || 1)) / 100;
  }
  return null;
}

/** dB marks on fader scales, every 6 dB like Live's mixer: volume from +6, sends from 0, down to −60. */
export const SCALE_DB = { vol: [6, 0, -6, -12, -18, -24, -30, -36, -42, -48, -54, -60], send: [0, -6, -12, -18, -24, -30, -36, -42, -48, -54, -60] };

let taper: Taper | null = null;
export const setTaper = (t: Taper | null): void => { taper = t; };
export const getTaper = (): Taper | null => taper;

/** Live writes "-inf dB" and "-3.2 dB"; the tablet shows a true minus sign and ∞. */
export const pretty = (s: string): string => s
  .replace(/-?\d+\.\d{2,}/g, m => Number(m).toFixed(1)) // Live shows "-12.527 dB" while automation plays
  .replace(/-inf/i, '−∞').replace(/^-/, '−').replace(/ -(\d)/, ' −$1');

export function beatsToPosition(beats: number, num: number, den: number): string {
  const beatLen = 4 / (den || 4);
  const barLen = (num || 4) * beatLen;
  const b = Math.max(0, beats);
  const bar = Math.floor(b / barLen) + 1;
  const inBar = b - (bar - 1) * barLen;
  const beat = Math.floor(inBar / beatLen) + 1;
  const six = Math.floor((inBar - (beat - 1) * beatLen) / 0.25) + 1;
  return `${bar}. ${beat}. ${six}`;
}

const luminance = (hex: string): number => {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v: number) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * ch((n >> 16) & 255) + 0.7152 * ch((n >> 8) & 255) + 0.0722 * ch(n & 255);
};
const contrast = (a: number, b: number): number => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
let textLum: [number, number] | null = null;
/** Luminance of the --on-light and --on-dark tokens, read once from the stylesheet. */
function textLuminance(): [number, number] {
  if (!textLum) {
    const css = getComputedStyle(document.documentElement);
    textLum = [luminance(css.getPropertyValue('--on-light').trim()), luminance(css.getPropertyValue('--on-dark').trim())];
  }
  return textLum;
}

/** Mixes two #rrggbb colors in sRGB; t = 0 gives a, t = 1 gives b. */
export function mix(a: string, b: string, t: number): string {
  const p = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('');
}

/** Text color for a track-colored band: whichever of the two text tokens contrasts more with Live's color. */
export function textOn(hex: string): string {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return 'var(--on-dark)';
  const l = luminance(hex), [dark, light] = textLuminance();
  return contrast(l, dark) >= contrast(l, light) ? 'var(--on-light)' : 'var(--on-dark)';
}

export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', html?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
};

export const esc = (s: string): string => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
