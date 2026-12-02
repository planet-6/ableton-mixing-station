// Curves drawn on the tablet from parameter values (Live sends no graphics): an EQ's summed response and a
// compressor's transfer curve. Values come from Live's own value texts, so they match what Live shows.
import type { DeviceParam } from '../protocol.ts';

const FS = 48000;
export const F_MIN = 20, F_MAX = 20000;

/** "1.20 kHz" → 1200, "350 Hz" → 350 */
export function parseHz(s: string): number {
  const m = /(-?\d+(?:\.\d+)?)\s*(k)?/i.exec(s);
  return m ? Number(m[1]) * (m[2] ? 1000 : 1) : NaN;
}
/** "-3.5 dB" → -3.5, "−∞" → -Infinity */
export function parseNum(s: string): number {
  if (/-?inf|∞/i.test(s)) return /^\s*[-−]/.test(s) ? -Infinity : Infinity;
  const m = /-?\d+(?:\.\d+)?/.exec(s.replace('−', '-'));
  return m ? Number(m[0]) : NaN;
}
/** "4.00 : 1", "4:1", "4" → 4; "inf : 1" → Infinity */
export const parseRatio = (s: string): number => parseNum(s.split(':')[0]);

// ------------------------------------------------------------------ EQ
export type FilterShape = 'hp' | 'lp' | 'ls' | 'hs' | 'bell' | 'notch';
export interface Band { n: number; on: boolean; shape: FilterShape; order: number; hz: number; db: number; q: number }

/** EQ Eight's filter types by name, falling back to their order in Live (Low Cut 48 … High Cut 48). */
const BY_INDEX: [FilterShape, number][] = [['hp', 8], ['hp', 2], ['ls', 2], ['bell', 2], ['notch', 2], ['hs', 2], ['lp', 2], ['lp', 8]];
export function filterShape(text: string, index: number): [FilterShape, number] {
  const t = text.toLowerCase();
  const order = /48/.test(t) ? 8 : 2;
  if (/notch/.test(t)) return ['notch', 2];
  if (/bell|peak/.test(t)) return ['bell', 2];
  if (/low.?shelf/.test(t)) return ['ls', 2];
  if (/high.?shelf/.test(t)) return ['hs', 2];
  if (/low.?cut|high.?pass/.test(t)) return ['hp', order];
  if (/high.?cut|low.?pass/.test(t)) return ['lp', order];
  return BY_INDEX[Math.max(0, Math.min(7, Math.round(index)))] ?? ['bell', 2];
}

/** EQ Eight bands from its parameters ("1 Filter On A", "1 Filter Type A", "1 Frequency A", "1 Gain A", "1 Q A";
 *  older Live versions call Q "Resonance"). */
export function eq8Bands(params: DeviceParam[]): (Band & { ids: { on?: string; f?: string; g?: string } })[] {
  const out = [];
  for (let n = 1; n <= 8; n++) {
    const get = (what: string) => params.find(p => p.name === `${n} ${what} A`);
    const on = get('Filter On'), type = get('Filter Type'), f = get('Frequency'), g = get('Gain'), q = get('Q') ?? get('Resonance');
    if (!f) continue;
    const [shape, order] = filterShape(type?.s ?? '', type ? type.v - type.min : 3);
    out.push({ n, on: on ? on.v > 0.5 : true, shape, order, hz: parseHz(f.s), db: g ? parseNum(g.s) : 0, q: q ? parseNum(q.s) || 0.71 : 0.71,
      ids: { on: on?.id, f: f.id, g: g?.id } });
  }
  return out;
}

/** Bands of any other EQ, found by name: a frequency control plus gain, Q, type and on/off controls sharing its
 *  prefix ("LMF Frq", "LMF Gain", "LMF Q"; "Band 2 Frequency", "Band 2 Gain", "Band 2 Shape"). The prefix also says the
 *  shape when no type control does: HP/LP are cuts, LF/HF shelves, the rest bells. */
export function namedBands(params: DeviceParam[], skip: (name: string) => boolean = () => false): (Band & { ids: { on?: string; f?: string; g?: string }; label: string })[] {
  const groups = new Map<string, { f?: DeviceParam; g?: DeviceParam; q?: DeviceParam; t?: DeviceParam; on?: DeviceParam }>();
  const part = (re: RegExp, name: string) => { const m = re.exec(name); return m ? m[1].trim().toLowerCase() : null; };
  for (const p of params) {
    if (skip(p.name)) continue;
    const n = p.name.trim();
    const slots: [keyof NonNullable<ReturnType<typeof groups.get>>, RegExp][] = [
      ['f', /^(.*?)\s*(frequency|freq|frq)$/i], ['g', /^(.*?)\s*gain$/i], ['q', /^(.*?)\s*(q|bw|bandwidth|resonance)$/i],
      ['t', /^(.*?)\s*(type|shape)$/i], ['on', /^(.*?)\s*(on|used|enabled|active|in)$/i]];
    for (const [slot, re] of slots) {
      const k = part(re, n);
      if (k === null || (slot !== 'f' && k === '')) continue;
      if (slot !== 'f' && p.q === (slot === 'g' || slot === 'q')) continue; // gain and Q are continuous, type and on are not
      const g = groups.get(k) ?? {};
      if (!g[slot]) g[slot] = p;
      groups.set(k, g);
      break;
    }
  }
  const out = [];
  let n = 0;
  for (const [k, g] of groups) {
    if (!g.f || g.f.q || (!g.g && !g.q && !/^(hp|lp|hpf|lpf|low ?cut|high ?cut|lc|hc)\b/.test(k))) continue;
    const hz = parseHz(g.f.s);
    let [shape, order]: [FilterShape, number] = /^(hp|hpf|low ?cut|lc)\b/.test(k) ? ['hp', 4] : /^(lp|lpf|high ?cut|hc)\b/.test(k) ? ['lp', 4]
      : /^(lf|low|ls|bass|lo)\b/.test(k) ? ['ls', 2] : /^(hf|high|hs|treble|hi)\b/.test(k) ? ['hs', 2] : ['bell', 2];
    const t = g.t?.s ?? '';
    if (/bell|peak/i.test(t)) shape = 'bell';
    else if (/notch/i.test(t)) shape = 'notch';
    else if (/shelf/i.test(t)) shape = /high/i.test(t) ? 'hs' : /low/i.test(t) ? 'ls' : shape === 'hs' ? 'hs' : 'ls';
    else if (/cut|pass/i.test(t)) [shape, order] = filterShape(t, 0);
    const off = g.on ? g.on.v <= g.on.min : /^off$/i.test(g.f.s);
    out.push({ n: ++n, on: !off && Number.isFinite(hz), shape, order, hz, db: g.g ? parseNum(g.g.s) || 0 : 0,
      q: g.q ? parseNum(g.q.s) || 0.71 : 0.71, ids: { on: g.on?.id, f: g.f.id, g: g.g?.id }, label: k.toUpperCase() });
  }
  return out;
}

/** "2.40 s" → 2.4, "120 ms" → 0.12; a bare number is taken as ms when large, seconds when small. */
export function parseSeconds(s: string): number {
  const v = parseNum(s);
  if (!Number.isFinite(v)) return NaN;
  if (/ms/i.test(s)) return v / 1000;
  if (/\bs\b|sec/i.test(s)) return v;
  return v > 20 ? v / 1000 : v;
}

/** "40 %", "0.40" → 0.4 */
export function parseFraction(s: string, n: number): number {
  const v = parseNum(s);
  if (/%/.test(s) && Number.isFinite(v)) return v / 100;
  return n;
}

/** RBJ biquad magnitude in dB at frequency f. */
function biquadDb(shape: FilterShape, f0: number, q: number, gainDb: number, f: number): number {
  const w0 = 2 * Math.PI * Math.min(f0, FS * 0.49) / FS;
  const cw = Math.cos(w0), sw = Math.sin(w0), alpha = sw / (2 * Math.max(0.1, q));
  const A = 10 ** (gainDb / 40);
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
  switch (shape) {
    case 'hp': b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
    case 'lp': b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
    case 'notch': b0 = 1; b1 = -2 * cw; b2 = 1; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
    case 'bell': b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A; break;
    case 'ls': case 'hs': {
      const s = 2 * Math.sqrt(A) * alpha, sign = shape === 'ls' ? 1 : -1;
      b0 = A * ((A + 1) - sign * (A - 1) * cw + s); b1 = sign * 2 * A * ((A - 1) - sign * (A + 1) * cw);
      b2 = A * ((A + 1) - sign * (A - 1) * cw - s); a0 = (A + 1) + sign * (A - 1) * cw + s;
      a1 = -sign * 2 * ((A - 1) + sign * (A + 1) * cw); a2 = (A + 1) + sign * (A - 1) * cw - s;
      break;
    }
  }
  const w = 2 * Math.PI * f / FS;
  const c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
  const nr = b0 + b1 * c1 + b2 * c2, ni = -(b1 * s1 + b2 * s2);
  const dr = a0 + a1 * c1 + a2 * c2, di = -(a1 * s1 + a2 * s2);
  return 10 * Math.log10((nr * nr + ni * ni) / Math.max(1e-30, dr * dr + di * di));
}

export function bandDb(b: Band, f: number): number {
  if (!b.on || !Number.isFinite(b.hz)) return 0;
  if (b.shape === 'hp' || b.shape === 'lp') {
    // 48 dB/oct is four 12 dB stages; only the first one carries the band's resonance
    let db = biquadDb(b.shape, b.hz, b.q, 0, f);
    for (let i = 2; i < b.order; i += 2) db += biquadDb(b.shape, b.hz, Math.SQRT1_2, 0, f);
    return db;
  }
  return biquadDb(b.shape, b.hz, b.q, b.db, f);
}

/** Log-frequency x (0..1) and back. */
export const fx = (f: number): number => Math.log(f / F_MIN) / Math.log(F_MAX / F_MIN);
export const xf = (x: number): number => F_MIN * (F_MAX / F_MIN) ** x;

/** SVG path of a response over width w and height h, ±range dB around the middle. */
export function responsePath(dbAt: (f: number) => number, w: number, h: number, range: number): string {
  const pts: string[] = [];
  const steps = Math.max(60, Math.round(w / 3));
  for (let i = 0; i <= steps; i++) {
    const x = i / steps;
    const db = Math.max(-range * 1.5, Math.min(range * 1.5, dbAt(xf(x))));
    pts.push(`${(x * w).toFixed(1)},${(h / 2 - (db / range) * (h / 2)).toFixed(1)}`);
  }
  return `M${pts.join('L')}`;
}

// ------------------------------------------------------------------ compressor
/** Output level for an input level (dB) with a soft knee (width in dB). */
export function compOut(x: number, th: number, ratio: number, knee: number): number {
  const r = ratio > 0 ? ratio : 1;
  const k = Math.max(0, knee);
  if (2 * (x - th) < -k) return x;
  if (k > 0 && 2 * Math.abs(x - th) <= k) return x + (1 / r - 1) * (x - th + k / 2) ** 2 / (2 * k);
  return th + (x - th) / r;
}

/** A gate or downward expander: under the threshold the level falls by up to range dB. */
export function gateOut(x: number, th: number, range: number): number {
  if (x >= th) return x;
  return Math.max(x - Math.max(0, range || 80), th + (x - th) * 4);
}
/** A limiter or clipper: gain pushes the input into the ceiling; soft rounds the corner. */
export function limitOut(x: number, gain: number, ceiling: number, soft: boolean): number {
  const y = x + gain;
  if (!soft) return Math.min(y, ceiling);
  const k = 6;
  if (y < ceiling - k) return y;
  return ceiling - k * Math.exp(-(y - ceiling + k) / k) ;
}
