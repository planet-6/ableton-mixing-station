// The graph on top of a device page, one per family engine: frequency (EQ curves, shaded ranges, band splits),
// dynamics (transfer curves), time (reverb tail, echoes, effect lanes), shape (drive curve, LFO), stereo (width fan)
// and a fader console. Live sends no audio to the tablet, so each graph draws the settings, from Live's own value
// texts. Most graphs also move their family's main control when dragged.
import { attachDrag, MOVE_EVENT, SEND_MS } from '../drag.ts';
import { send } from '../net.ts';
import { clamp, denorm, el, esc, norm, pretty } from '../format.ts';
import { displayValue, holdLocal, param, releaseLocal, store } from '../store.ts';
import type { DeviceParam, DevicePage } from '../protocol.ts';
import { ui } from './state.ts';
import { ariaSlider, ariaValue, makeFz, placeCap } from './strip.ts';
import type { Fz } from './strip.ts';
import { openSheet } from './panels.ts';
import { armed, writingParam } from './writing.ts';
import type { PageModel } from '../devices/profiles.ts';
import type { Role } from '../devices/roles.ts';
import { isSidechain } from '../devices/roles.ts';
import {
  bandDb, compOut, eq8Bands, fx, gateOut, limitOut, namedBands, parseFraction, parseHz, parseNum, parseRatio, parseSeconds, responsePath, xf,
} from '../devices/curves.ts';
import type { Band } from '../devices/curves.ts';

export interface VizHooks { rebuild: () => void }
export interface VizRef { el: HTMLElement; draw: () => void; full?: boolean }

const NS = 'http://www.w3.org/2000/svg';
const EQ_RANGE_DB = 15;
const GRID_HZ = [30, 50, 100, 200, 300, 500, 1000, 2000, 3000, 5000, 10000];
const hzLabel = (f: number) => (f >= 1000 ? `${f / 1000}k` : String(f));
/** The live copy of a parameter (the store's index gets Live's updates). */
const cur = (p?: DeviceParam): DeviceParam | undefined => (p ? (param(p.id) as DeviceParam | undefined) ?? p : undefined);
const txt = (p?: DeviceParam) => cur(p)?.s ?? '';
const nrm = (p?: DeviceParam) => { const c = cur(p); return c ? norm(c, displayValue(c)) : NaN; };

/** A black stage with an svg sized in CSS px, so strokes and text keep their size at any width. */
function stage(cls: string) {
  const box = el('div', `viz ${cls}`);
  const svg = document.createElementNS(NS, 'svg');
  box.appendChild(svg);
  let size = '';
  return {
    box, svg,
    /** Width and height, or null while hidden; resizes the viewBox when they change. */
    dims(): [number, number] | null {
      const W = box.clientWidth, H = box.clientHeight;
      if (!W || !H) return null;
      const s = `${W}x${H}`;
      if (s !== size) { size = s; svg.setAttribute('viewBox', `0 0 ${W} ${H}`); }
      return [W, H];
    },
  };
}

/** Values of a few controls in the stage's corner, readable from a step back. */
function readout(box: HTMLElement): (items: [string, DeviceParam | undefined][]) => void {
  const r = el('div', 'vread');
  box.appendChild(r);
  let last = '';
  return items => {
    const html = items.filter(([, p]) => p).map(([n, p]) => `<span><small>${esc(n)}</small><b>${esc(pretty(txt(p)))}</b></span>`).join('');
    if (html !== last) { r.innerHTML = html; last = html; }
  };
}

/** Dragging the stage moves one control (the graph's main one), with the same feel as a knob. */
function dragStage(box: HTMLElement, p: DeviceParam | undefined, axis: 'x' | 'y', what: string): void {
  if (!p) return;
  ariaSlider(box, what, axis === 'y');
  attachDrag(box, { axis, len: () => (axis === 'y' ? box.clientHeight * 1.5 : box.clientWidth), centerEl: box, paramId: () => p.id, doubleTapDefault: true });
  const hint = el('div', 'vhint', `Drag: ${esc(what)}`);
  box.appendChild(hint);
}

function freqGrid(W: number, H: number, dbLines: boolean): string {
  let g = '';
  for (const f of GRID_HZ) {
    const x = (fx(f) * W).toFixed(1), major = f === 100 || f === 1000 || f === 10000;
    g += `<line x1="${x}" x2="${x}" y1="0" y2="${H}" class="${major ? 'mj' : ''}"/>`;
    if (major) g += `<text x="${Number(x) + 4}" y="${H - 6}">${hzLabel(f)}</text>`;
  }
  if (dbLines) for (const db of [-12, -6, 0, 6, 12]) {
    const y = (H / 2 - (db / EQ_RANGE_DB) * (H / 2)).toFixed(1);
    g += `<line x1="0" x2="${W}" y1="${y}" y2="${y}" class="${db === 0 ? 'mj' : ''}"/><text x="${W - 6}" y="${Number(y) - 4}" text-anchor="end">${db > 0 ? '+' : db < 0 ? '−' : ''}${Math.abs(db)}</text>`;
  }
  return `<g class="eg">${g}</g>`;
}

// ------------------------------------------------------------------ frequency: band EQ
type AnyBand = Band & { ids: { on?: string; f?: string; g?: string }; label?: string };

/** EQ curve with a point per band. EQ Eight's points pick its band sections; other EQs' points only drag. */
function eqViz(page: DevicePage, hooks: VizHooks, eight: boolean): VizRef {
  const st = stage('eq');
  const grid = document.createElementNS(NS, 'g');
  const band = document.createElementNS(NS, 'path'); band.setAttribute('class', 'eb');
  const sum = document.createElementNS(NS, 'path'); sum.setAttribute('class', 'es');
  st.svg.append(grid, band, sum);
  const read = el('div', 'eread');
  st.box.appendChild(read);
  const points = new Map<number, HTMLElement>();
  const bands = (): AnyBand[] => (eight ? eq8Bands(page.params.map(p => cur(p) ?? p)) : namedBands(page.params.map(p => cur(p) ?? p), isSidechain));
  const selBand = () => (eight && /^b\d$/.test(ui.section) ? Number(ui.section.slice(1)) : 0);
  let key = '', size = '';
  const draw = () => {
    const d = st.dims();
    if (!d) return;
    const [W, H] = d;
    const list = bands();
    const k = `${W}x${H}|${ui.section}|${list.map(b => `${b.on}${b.shape}${b.order}${b.hz}${b.db}${b.q}`).join(',')}`;
    if (k === key) return;
    key = k;
    if (size !== `${W}x${H}`) { size = `${W}x${H}`; grid.innerHTML = freqGrid(W, H, true); }
    sum.setAttribute('d', responsePath(f => list.reduce((a, b) => a + bandDb(b, f), 0), W, H, EQ_RANGE_DB));
    const sel = list.find(b => b.n === selBand());
    band.setAttribute('d', sel && sel.on ? responsePath(f => bandDb(sel, f), W, H, EQ_RANGE_DB) : '');
    for (const b of list) {
      let pt = points.get(b.n);
      if (!pt) { pt = eqPoint(b.n, b.label ?? String(b.n), bands, st.box, hooks, eight); points.set(b.n, pt); st.box.appendChild(pt); }
      const gain = b.shape === 'bell' || b.shape === 'ls' || b.shape === 'hs';
      const y = gain ? H / 2 - (Math.max(-EQ_RANGE_DB, Math.min(EQ_RANGE_DB, b.db)) / EQ_RANGE_DB) * (H / 2) : H / 2;
      pt.style.transform = `translate(${(fx(Math.max(20, Math.min(20000, Number.isFinite(b.hz) ? b.hz : 1000))) * W).toFixed(1)}px, ${y.toFixed(1)}px)`;
      pt.className = `ept${b.on ? '' : ' off'}${b.n === selBand() ? ' sel' : ''}`;
      pt.hidden = !Number.isFinite(b.hz);
      pt.setAttribute('aria-pressed', String(b.n === selBand()));
    }
    if (eight) {
      const p = (name: string) => page.params.find(x => x.name === `${sel?.n} ${name} A`);
      read.textContent = sel
        ? `Band ${sel.n}  ${pretty(txt(p('Filter Type')))}  ${pretty(txt(p('Frequency')))}${['bell', 'ls', 'hs'].includes(sel.shape) ? `  ${pretty(txt(p('Gain')))}` : ''}  Q ${pretty(txt(p('Q') ?? p('Resonance')))}${sel.on ? '' : '  (off)'}`
        : 'Tap a point to edit its band. Drag it: sideways for frequency, up and down for gain.';
    }
  };
  return { el: st.box, draw };
}

/** A band's point: tap selects the band (EQ Eight); drag moves frequency (sideways) and gain (up and down) in one gesture. */
function eqPoint(n: number, label: string, bands: () => AnyBand[], box: HTMLElement, hooks: VizHooks, eight: boolean): HTMLElement {
  const pt = el('button', 'ept', `<span>${esc(label.length > 3 ? String(n) : label)}</span>`);
  pt.setAttribute('aria-label', `EQ band ${label}`);
  let g: { id: number; x: number; y: number; moved: number; f: string; gn: string | null; nf: number; ng: number; touched: boolean; sent: number } | null = null;
  const ids = () => {
    const b = bands().find(x => x.n === n);
    const gain = b && (b.shape === 'bell' || b.shape === 'ls' || b.shape === 'hs');
    return { f: b?.ids.f ?? null, g: gain ? b?.ids.g ?? null : null };
  };
  const push = (force: boolean) => {
    if (!g) return;
    const now = performance.now();
    if (!force && now - g.sent < SEND_MS) return;
    g.sent = now;
    const fp = param(g.f);
    if (fp) send({ t: 'move', id: g.f, v: denorm(fp, g.nf) });
    const gp = param(g.gn);
    if (gp && g.gn) send({ t: 'move', id: g.gn, v: denorm(gp, g.ng) });
  };
  pt.addEventListener('pointerdown', e => {
    if (g || store.net !== 'online' || !store.live) return;
    const { f, g: gn } = ids();
    const fp = param(f);
    if (!f || !fp) return;
    e.preventDefault();
    try { pt.setPointerCapture(e.pointerId); } catch { /* gone */ }
    const gp = param(gn);
    g = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: 0, f, gn: gp ? gn : null, nf: norm(fp, displayValue(fp)), ng: gp ? norm(gp, displayValue(gp)) : 0, touched: false, sent: 0 };
  });
  pt.addEventListener(MOVE_EVENT, ev => {
    const e = ev as PointerEvent;
    if (!g || e.pointerId !== g.id) return;
    const dx = e.clientX - g.x, dy = e.clientY - g.y;
    g.x = e.clientX; g.y = e.clientY;
    g.moved += Math.abs(dx) + Math.abs(dy);
    if (g.moved < 4) return;
    const fp = param(g.f), gp = param(g.gn);
    if (!g.touched) {
      g.touched = true;
      send({ t: 'touch', id: g.f });
      if (g.gn) send({ t: 'touch', id: g.gn });
    }
    if (fp) { g.nf = clamp(g.nf + dx / box.clientWidth); holdLocal(g.f, denorm(fp, g.nf)); }
    if (gp && g.gn) { g.ng = clamp(g.ng - dy / box.clientHeight); holdLocal(g.gn, denorm(gp, g.ng)); }
    push(false);
  });
  const end = (e: PointerEvent) => {
    if (!g || e.pointerId !== g.id) return;
    const was = g; g = null;
    if (was.touched) {
      push(true);
      send({ t: 'release', id: was.f }); releaseLocal(was.f);
      if (was.gn) { send({ t: 'release', id: was.gn }); releaseLocal(was.gn); }
    }
    if (eight && ui.section !== `b${n}` && (was.touched || e.type === 'pointerup')) { ui.section = `b${n}`; hooks.rebuild(); }
  };
  pt.addEventListener('pointerup', end);
  pt.addEventListener('pointercancel', end);
  pt.addEventListener('lostpointercapture', end);
  return pt;
}

// ------------------------------------------------------------------ dynamics: transfer curve
/** Input level against output level: compressor, gate, limiter or clipper, with the threshold or ceiling marked. */
function dynViz(m: PageModel, kind: 'comp' | 'gate' | 'limit' | 'clip', square: boolean, exp?: { th: DeviceParam; range?: DeviceParam }): VizRef {
  const st = stage(`dyn${square ? ' sq' : ''}`);
  const r = m.roles;
  const g = document.createElementNS(NS, 'g');
  st.svg.appendChild(g);
  const read = readout(st.box);
  const mark = kind === 'limit' || kind === 'clip' ? r.ceiling : r.threshold;
  dragStage(st.box, kind === 'limit' || kind === 'clip' ? (m.io.in ?? r.ceiling) : r.threshold,
    'y', kind === 'limit' || kind === 'clip' ? (m.io.in ? 'gain into the ceiling' : 'ceiling') : 'threshold');
  let key = '';
  const draw = () => {
    const d = st.dims();
    if (!d) return;
    const [W, H] = d;
    const th = parseNum(txt(r.threshold)), ratio = parseRatio(txt(r.ratio)), knee = parseNum(txt(r.knee));
    const range = Math.abs(parseNum(txt(r.range)));
    const gain = parseNum(txt(m.io.in)), ceil = parseNum(txt(r.ceiling));
    const soft = kind === 'clip' && /soft|smooth|round|tanh|sine|cubic/i.test(txt(r.mode) + txt(r.knee));
    const eth = parseNum(txt(exp?.th)), erange = Math.abs(parseNum(txt(exp?.range)));
    const k = `${W}x${H}|${th}|${ratio}|${knee}|${range}|${gain}|${ceil}|${soft}|${eth}|${erange}`;
    read(kind === 'limit' || kind === 'clip' ? [['Gain', m.io.in], ['Ceiling', r.ceiling]] : [['Threshold', r.threshold], [kind === 'gate' ? 'Range' : 'Ratio', kind === 'gate' ? r.range : r.ratio]]);
    if (k === key) return;
    key = k;
    const top = kind === 'limit' || kind === 'clip' ? 6 : Number.isFinite(th) && th > -6 ? Math.ceil((th + 6) / 6) * 6 : 0; // SSL thresholds reach +10 dB
    const floor = kind === 'gate' ? Math.min(-80, (Number.isFinite(th) ? th : -40) - 30) : kind === 'limit' || kind === 'clip' ? -36 : -60;
    const pad = 10, side = Math.min(W, H) - pad * 2;
    const x0 = square ? (W - side) / 2 : pad, w = square ? side : W - pad * 2, h = H - pad * 2;
    const X = (db: number) => x0 + ((db - floor) / (top - floor)) * w;
    const Y = (db: number) => pad + h - ((Math.max(floor, Math.min(top, db)) - floor) / (top - floor)) * h;
    const out0 = (x: number) => kind === 'comp' ? compOut(x, Number.isFinite(th) ? th : 0, Number.isFinite(ratio) ? ratio : 1000, Number.isFinite(knee) ? knee : 0)
      : kind === 'gate' ? gateOut(x, Number.isFinite(th) ? th : -40, Number.isFinite(range) ? range : 80)
      : limitOut(x, Number.isFinite(gain) ? gain : 0, Number.isFinite(ceil) ? ceil : 0, soft);
    // a strip's expander bends the bottom of the compressor's curve
    const out = (x: number) => (Number.isFinite(eth) && x < eth ? gateOut(x, eth, Number.isFinite(erange) ? erange : 40) - x : 0) + out0(x);
    const pts: string[] = [];
    for (let i = 0; i <= 120; i++) { const x = floor + (i / 120) * (top - floor); pts.push(`${X(x).toFixed(1)},${Y(out(x)).toFixed(1)}`); }
    let s = '';
    for (let db = Math.ceil(floor / 12) * 12; db <= top; db += 12) s += `<line class="${db === 0 ? 'mj' : ''}" x1="${X(db).toFixed(1)}" x2="${X(db).toFixed(1)}" y1="${pad}" y2="${pad + h}"/><line class="${db === 0 ? 'mj' : ''}" x1="${x0}" x2="${x0 + w}" y1="${Y(db).toFixed(1)}" y2="${Y(db).toFixed(1)}"/>`;
    s = `<g class="eg">${s}</g><line class="unity" x1="${X(floor)}" y1="${Y(floor)}" x2="${X(top)}" y2="${Y(top)}"/>`;
    const mv = parseNum(txt(mark));
    if (Number.isFinite(mv)) {
      if (kind === 'limit' || kind === 'clip') s += `<line class="th" x1="${x0}" x2="${x0 + w}" y1="${Y(mv).toFixed(1)}" y2="${Y(mv).toFixed(1)}"/>`;
      else s += `<line class="th" x1="${X(mv).toFixed(1)}" x2="${X(mv).toFixed(1)}" y1="${pad}" y2="${pad + h}"/><circle class="dot" cx="${X(mv).toFixed(1)}" cy="${Y(out(mv)).toFixed(1)}" r="6"/>`;
    }
    s += `<path class="es" d="M${pts.join('L')}"/>`;
    g.innerHTML = s;
    if (mark) ariaValue(st.box, nrm(mark), pretty(txt(mark)));
  };
  return { el: st.box, draw };
}

/** 1176 and LA-2A kind: no threshold to draw. The input pushes into a fixed one, so input, output and the ratio buttons
 *  are the page; the In and Out faders stand right beside it. */
function fixedViz(m: PageModel): VizRef {
  const box = el('div', 'viz fixed');
  const r = m.roles;
  const big = el('div', 'fbig');
  const ratios = el('div', 'fratio');
  box.append(big, ratios);
  const rat = r.ratio;
  if (rat?.items?.length) {
    rat.items.forEach((item, i) => {
      const b = el('button', 'bk', esc(item));
      b.addEventListener('click', () => { send({ t: 'touch', id: rat.id }); send({ t: 'move', id: rat.id, v: rat.min + i }); send({ t: 'release', id: rat.id }); });
      ratios.appendChild(b);
    });
  } else ratios.hidden = true;
  const items: [string, DeviceParam | undefined][] = [['Input', m.io.in], ['Output', m.io.out], ['Ratio', rat?.items ? undefined : rat]];
  let last = '';
  const draw = () => {
    const html = items.filter(([, p]) => p).map(([n, p]) => `<div><span>${n}</span><b>${esc(pretty(txt(p)))}</b><i style="--n:${clamp(nrm(p)).toFixed(3)}"></i></div>`).join('');
    if (html !== last) { big.innerHTML = html + `<p>The input drives into a fixed threshold: more Input, more compression. Output sets the level after it.</p>`; last = html; }
    if (rat?.items) {
      const on = Math.round((cur(rat)?.v ?? 0) - rat.min);
      [...ratios.children].forEach((b, i) => { b.classList.toggle('on', i === on); b.setAttribute('aria-pressed', String(i === on)); });
    }
  };
  return { el: box, draw };
}

// ------------------------------------------------------------------ frequency: ranges and splits
/** Spectral EQ, de-esser or low-end enhancer: the range it works in on the frequency axis and how hard. */
function regionViz(m: PageModel, kind: 'spectral' | 'deess' | 'lowend'): VizRef {
  const st = stage('region');
  const r = m.roles;
  const g = document.createElementNS(NS, 'g');
  st.svg.appendChild(g);
  const read = readout(st.box);
  const depth = kind === 'deess' ? r.threshold : r.amount ?? r.depth ?? r.range;
  dragStage(st.box, depth, 'y', kind === 'deess' ? 'threshold' : 'amount');
  let key = '', size = '', gridHtml = '';
  const draw = () => {
    const d = st.dims();
    if (!d) return;
    const [W, H] = d;
    const lo = parseHz(txt(r.lowcut)), hi = parseHz(txt(r.highcut)), f = parseHz(txt(r.freq));
    const amt = clamp(Number.isFinite(nrm(depth)) ? nrm(depth) : 0.5);
    const k = `${W}x${H}|${lo}|${hi}|${f}|${amt.toFixed(3)}`;
    read(kind === 'deess' ? [['Threshold', r.threshold], ['Range', r.range], ['Freq', r.freq ?? r.lowcut]]
      : kind === 'lowend' ? [['Freq', r.freq], ['Amount', r.amount ?? r.drive]] : [['Amount', depth], ['Low cut', r.lowcut], ['High cut', r.highcut]]);
    if (k === key) return;
    key = k;
    if (size !== `${W}x${H}`) { size = `${W}x${H}`; gridHtml = freqGrid(W, H, false); }
    let a = 20, b = 20000;
    if (kind === 'spectral') { a = Number.isFinite(lo) ? lo : 20; b = Number.isFinite(hi) ? hi : 20000; }
    if (kind === 'deess') { a = Number.isFinite(lo) ? lo : Number.isFinite(f) ? f : 5000; b = Number.isFinite(hi) && hi > a ? hi : Math.min(20000, a * 2.2); }
    if (kind === 'lowend') { a = 20; b = Number.isFinite(f) ? f : 90; }
    const xa = fx(clamp(a, 20, 20000)) * W, xb = fx(clamp(b, 20, 20000)) * W;
    const base = H * 0.34, deep = base + amt * H * 0.5;
    let s = `<rect class="zone" x="${xa.toFixed(1)}" y="0" width="${Math.max(2, xb - xa).toFixed(1)}" height="${H}"/>` + gridHtml;
    s += `<line class="th" x1="${xa.toFixed(1)}" x2="${xa.toFixed(1)}" y1="0" y2="${H}"/><line class="th" x1="${xb.toFixed(1)}" x2="${xb.toFixed(1)}" y1="0" y2="${H}"/>`;
    if (kind === 'lowend') {
      // harmonics of the low band, which the enhancer adds above it
      for (let i = 2; i <= 6; i++) { const x = fx(Math.min(20000, b * i)) * W, top = H - 18 - (H * 0.6 * amt) / (i - 1); s += `<rect class="bar" x="${(x - 4).toFixed(1)}" y="${top.toFixed(1)}" width="8" height="${(H - 18 - top).toFixed(1)}"/>`; }
    } else {
      // reduction inside the range: dips that deepen with the amount
      const pts: string[] = [];
      for (let i = 0; i <= 160; i++) {
        const x = (i / 160) * W, fr = xf(i / 160);
        const inside = fr >= a && fr <= b;
        const w = inside ? Math.sin(Math.PI * (Math.log(fr / a) / Math.log(b / a))) : 0;
        const ripple = kind === 'spectral' ? 0.55 + 0.45 * Math.abs(Math.sin(i * 0.33) * Math.sin(i * 0.07 + 1)) : 1;
        pts.push(`${x.toFixed(1)},${(base + (deep - base) * w * ripple).toFixed(1)}`);
      }
      s += `<line class="unity" x1="0" x2="${W}" y1="${base}" y2="${base}"/><path class="fill" d="M0,${base}L${pts.join('L')}L${W},${base}Z"/><path class="es" d="M${pts.join('L')}"/>`;
    }
    g.innerHTML = s;
    if (depth) ariaValue(st.box, nrm(depth), pretty(txt(depth)));
  };
  return { el: st.box, draw };
}

/** Multiband: the crossovers on the frequency axis, with each band's name between them. */
function multibandViz(page: DevicePage): VizRef {
  const st = stage('region');
  const g = document.createElementNS(NS, 'g');
  st.svg.appendChild(g);
  const xo = page.params.filter(p => /cross|xover|split|crossover/i.test(p.name) && !p.q);
  let key = '';
  const draw = () => {
    const d = st.dims();
    if (!d) return;
    const [W, H] = d;
    const fs = xo.map(p => parseHz(txt(p))).filter(Number.isFinite).sort((a, b) => a - b);
    const k = `${W}x${H}|${fs.join(',')}|${page.params.map(p => txt(p)).join(',')}`;
    if (k === key) return;
    key = k;
    const edges = [20, ...fs, 20000];
    const names = edges.length === 3 ? ['Low', 'High'] : edges.length === 4 ? ['Low', 'Mid', 'High'] : edges.slice(1).map((_, i) => `Band ${i + 1}`);
    let s = '';
    for (let i = 0; i < edges.length - 1; i++) {
      const xa = fx(edges[i]) * W, xb = fx(edges[i + 1]) * W;
      const cx = ((xa + xb) / 2).toFixed(1);
      s += `<rect class="${i % 2 ? 'zone' : 'zone alt'}" x="${xa.toFixed(1)}" y="0" width="${(xb - xa).toFixed(1)}" height="${H}"/><text class="lab" x="${cx}" y="${(H / 2 - 22).toFixed(1)}" text-anchor="middle">${names[i] ?? ''}</text>`;
      // the band's own threshold and ratio (or gain) under its name
      const mine = page.params.filter(p => !xo.includes(p) && !p.q && new RegExp(`\\b${names[i]}\\b`, 'i').test(p.name) && /thresh|ratio|gain|range/i.test(p.name)).slice(0, 3);
      mine.forEach((p, j) => { s += `<text class="val" x="${cx}" y="${(H / 2 + j * 16).toFixed(1)}" text-anchor="middle">${esc(p.name.replace(/\s*\([^)]*\)$/, '').replace(/^(above|below)\s+/i, ''))} ${esc(pretty(txt(p)))}</text>`; });
    }
    s += freqGrid(W, H, false);
    fs.forEach((f, i) => { const x = fx(f) * W; s += `<line class="xo" x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="0" y2="${H}"/><text class="val" x="${(x + 5).toFixed(1)}" y="16">${esc(pretty(txt(xo[i])))}</text>`; });
    if (!xo.length) s += `<text class="lab" x="${W / 2}" y="${H / 2}" text-anchor="middle">Live shares no crossover controls for this device</text>`;
    g.innerHTML = s;
  };
  return { el: st.box, draw };
}

// ------------------------------------------------------------------ time
function timeViz(page: DevicePage, m: PageModel): VizRef {
  const kind = m.family.id === 'delay' ? 'delay' : m.family.id === 'combo' ? 'combo' : 'reverb';
  const st = stage('time');
  const r = m.roles;
  const g = document.createElementNS(NS, 'g');
  st.svg.appendChild(g);
  const read = readout(st.box);
  if (kind === 'reverb') dragStage(st.box, r.decay, 'x', 'decay');
  if (kind === 'delay') dragStage(st.box, r.feedback, 'y', 'feedback');
  // a multi-effect's sections: the level control that sends into each one ("To Delay", "Chorus Input", "Reverb Mix")
  const lanes = kind === 'combo'
    ? ['Chorus', 'Delay', 'Reverb'].map(n => ({ n, p: page.params.find(p => new RegExp(`^(to ${n}|${n} (input|send|level|mix|amount))$`, 'i').test(p.name)),
      on: page.params.find(p => new RegExp(`^${n} (bypass|on)`, 'i').test(p.name)) })).filter(l => l.p)
    : [];
  let key = '';
  const draw = () => {
    const d = st.dims();
    if (!d) return;
    const [W, H] = d;
    const pd = parseSeconds(txt(r.predelay)), dec = parseSeconds(txt(r.decay)), damp = nrm(r.damping);
    const fb = Number.isFinite(nrm(r.feedback)) ? parseFraction(txt(r.feedback), nrm(r.feedback)) : 0.4;
    const dt = parseSeconds(txt(r.time)); // only to notice changes; the pattern is drawn per echo
    const k = `${W}x${H}|${pd}|${dec}|${damp}|${fb}|${dt}|${lanes.map(l => `${nrm(l.p)}${txt(l.on)}`).join(',')}`;
    read(kind === 'reverb' ? [['Predelay', r.predelay], ['Decay', r.decay], ['Size', r.size]] : kind === 'delay' ? [['Time', r.time], ['Feedback', r.feedback]] : []);
    if (k === key) return;
    key = k;
    const base = H - 22;
    let s = `<g class="eg"><line class="mj" x1="0" x2="${W}" y1="${base}" y2="${base}"/></g>`;
    if (kind === 'reverb') {
      const top = 68; // under the readout
      const span = Math.max(1, (Number.isFinite(dec) ? dec : 2) * 1.4 + (Number.isFinite(pd) ? pd : 0));
      const X = (t: number) => 14 + (t / span) * (W - 28);
      const p0 = Number.isFinite(pd) ? pd : 0.02, d0 = Number.isFinite(dec) ? dec : 2;
      for (let t = 0.5; t < span; t += 0.5) s += `<line class="tick" x1="${X(t).toFixed(1)}" x2="${X(t).toFixed(1)}" y1="${base}" y2="${base + 5}"/><text class="val" x="${X(t).toFixed(1)}" y="${base + 16}" text-anchor="middle">${t % 1 ? '' : `${t} s`}</text>`;
      s += `<line class="direct" x1="${X(0)}" x2="${X(0)}" y1="${base}" y2="${top - 14}"/>`;
      for (let i = 0; i < 6; i++) { const t = p0 + i * 0.012 * (1 + i * 0.4); s += `<line class="er" x1="${X(t).toFixed(1)}" x2="${X(t).toFixed(1)}" y1="${base}" y2="${(top + i * 12).toFixed(1)}"/>`; }
      const pts: string[] = [];
      for (let i = 0; i <= 120; i++) { const t = p0 + (i / 120) * (span - p0); const a = Math.exp(-6.9 * (t - p0) / d0); pts.push(`${X(t).toFixed(1)},${(base - (base - top) * a).toFixed(1)}`); }
      // damping darkens the tail: the brighter the tail, the more of it stays in the accent colour
      s += `<path class="fill" style="opacity:${(0.18 + 0.3 * (Number.isFinite(damp) ? damp : 0.5)).toFixed(2)}" d="M${X(p0)},${base}L${pts.join('L')}L${X(span)},${base}Z"/><path class="es" d="M${pts.join('L')}"/>`;
      s += `<line class="th" x1="${X(0)}" x2="${X(p0).toFixed(1)}" y1="${top - 8}" y2="${top - 8}"/>`;
    } else if (kind === 'delay') {
      // the echo pattern at any delay time: the readout says how long, the dots how many and how loud
      const step = 1, span = 10;
      const X = (t: number) => 24 + (t / span) * (W - 48);
      const mid = (base + 60) / 2;
      s += `<line class="unity" x1="0" x2="${W}" y1="${mid}" y2="${mid}"/><text class="val" x="8" y="${mid - 6}">L</text><text class="val" x="8" y="${mid + 14}">R</text>`;
      for (let i = 0, a = 1; i < 10 && a > 0.02; i++, a *= Math.min(0.98, fb)) {
        const x = X(i * step), h = (mid - 64) * a, up = i % 2 === 0;
        s += `<line class="${i ? 'tap' : 'direct'}" x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${mid}" y2="${(up ? mid - h : mid + h).toFixed(1)}"/><circle class="dot" cx="${x.toFixed(1)}" cy="${(up ? mid - h : mid + h).toFixed(1)}" r="${i ? 4.5 : 6}"/>`;
      }
    } else {
      const lh = (base - 8) / Math.max(1, lanes.length);
      lanes.forEach((l, i) => {
        const raised = l.on ? (cur(l.on)?.v ?? 0) > l.on.min : false;
        const y = 8 + i * lh, v = clamp(nrm(l.p)), off = l.on ? (/bypass/i.test(l.on.name) ? raised : !raised) : false;
        s += `<rect class="lane" x="10" y="${(y + 4).toFixed(1)}" width="${W - 20}" height="${(lh - 8).toFixed(1)}"/><text class="lab" x="22" y="${(y + lh / 2 + 5).toFixed(1)}">${l.n}${off ? ' (off)' : ''}</text>`;
        s += `<rect class="lvl" x="120" y="${(y + lh / 2 - 4).toFixed(1)}" width="${((W - 150) * v).toFixed(1)}" height="8"/><text class="val" x="${W - 22}" y="${(y + lh / 2 + 5).toFixed(1)}" text-anchor="end">${esc(pretty(txt(l.p)))}</text>`;
      });
      if (!lanes.length) s += `<text class="lab" x="${W / 2}" y="${H / 2}" text-anchor="middle">${esc(page.name)}</text>`;
    }
    g.innerHTML = s;
    if (kind === 'reverb' && r.decay) ariaValue(st.box, nrm(r.decay), pretty(txt(r.decay)));
    if (kind === 'delay' && r.feedback) ariaValue(st.box, nrm(r.feedback), pretty(txt(r.feedback)));
  };
  return { el: st.box, draw };
}

// ------------------------------------------------------------------ shape
function shapeViz(m: PageModel, page: DevicePage): VizRef {
  const mod = m.family.id === 'mod';
  const st = stage('shape');
  const r = m.roles;
  const g = document.createElementNS(NS, 'g');
  st.svg.appendChild(g);
  const read = readout(st.box);
  const waveP = mod ? page.params.find(p => p.q && /(wave|waveform|shape)$/i.test(p.name)) : undefined;
  dragStage(st.box, mod ? r.depth ?? r.rate : r.drive, 'y', mod ? (r.depth ? 'depth' : 'rate') : 'drive');
  let key = '';
  const draw = () => {
    const d = st.dims();
    if (!d) return;
    const [W, H] = d;
    const drive = clamp(Number.isFinite(nrm(r.drive)) ? nrm(r.drive) : 0.5), depth = clamp(Number.isFinite(nrm(r.depth)) ? nrm(r.depth) : 0.6);
    const mix = m.io.mix ? clamp(parseFraction(txt(m.io.mix), nrm(m.io.mix))) : 1;
    const shape = txt(waveP).toLowerCase();
    const k = `${W}x${H}|${drive}|${depth}|${mix}|${shape}`;
    read(mod ? [['Rate', r.rate], ['Depth', r.depth]] : [['Drive', r.drive], ['Tone', r.tone]]);
    if (k === key) return;
    key = k;
    let s = '';
    if (mod) {
      const mid = H / 2, amp = (H / 2 - 24) * depth;
      const fn = (t: number) => /square|pulse/.test(shape) ? Math.sign(Math.sin(t)) : /saw|ramp/.test(shape) ? ((t / Math.PI) % 2) - 1 : /tri/.test(shape) ? (2 / Math.PI) * Math.asin(Math.sin(t)) : Math.sin(t);
      const pts: string[] = [];
      for (let i = 0; i <= 200; i++) { const t = (i / 200) * Math.PI * 4; pts.push(`${(10 + (i / 200) * (W - 20)).toFixed(1)},${(mid - amp * fn(t)).toFixed(1)}`); }
      s += `<g class="eg"><line class="mj" x1="0" x2="${W}" y1="${mid}" y2="${mid}"/><line x1="0" x2="${W}" y1="${mid - (H / 2 - 24)}" y2="${mid - (H / 2 - 24)}"/><line x1="0" x2="${W}" y1="${mid + (H / 2 - 24)}" y2="${mid + (H / 2 - 24)}"/></g>`;
      s += `<path class="fill" d="M10,${mid}L${pts.join('L')}L${W - 10},${mid}Z"/><path class="es" d="M${pts.join('L')}"/>`;
    } else {
      // the drive curve: a tanh that bends harder with more drive, blended with the dry line by Mix
      const side = H - 20, x0 = 14, y0 = 10;
      const kd = 0.6 + drive * 6;
      const pts: string[] = [];
      for (let i = 0; i <= 120; i++) { const x = -1 + (2 * i) / 120; const y = mix * Math.tanh(kd * x) / Math.tanh(kd) + (1 - mix) * x; pts.push(`${(x0 + ((x + 1) / 2) * side).toFixed(1)},${(y0 + side - ((y + 1) / 2) * side).toFixed(1)}`); }
      s += `<g class="eg"><rect x="${x0}" y="${y0}" width="${side}" height="${side}" fill="none"/><line x1="${x0 + side / 2}" x2="${x0 + side / 2}" y1="${y0}" y2="${y0 + side}"/><line x1="${x0}" x2="${x0 + side}" y1="${y0 + side / 2}" y2="${y0 + side / 2}"/></g>`;
      s += `<line class="unity" x1="${x0}" y1="${y0 + side}" x2="${x0 + side}" y2="${y0}"/><path class="es" d="M${pts.join('L')}"/>`;
      // harmonics it adds, odd ones louder, all growing with drive
      const hx = x0 + side + 40, hw = W - hx - 20;
      if (hw > 80) for (let i = 1; i <= 7; i++) { const a = i === 1 ? 1 : (drive * mix) / (i * (i % 2 ? 0.9 : 1.6)); const bh = (side - 30) * Math.min(1, a); s += `<rect class="${i === 1 ? 'bar dim' : 'bar'}" x="${(hx + ((i - 1) / 7) * hw).toFixed(1)}" y="${(y0 + side - bh).toFixed(1)}" width="${(hw / 7 - 6).toFixed(1)}" height="${bh.toFixed(1)}"/>`; }
      if (hw > 80) s += `<text class="val" x="${hx}" y="${y0 + 12}">Harmonics it adds</text>`;
    }
    g.innerHTML = s;
  };
  return { el: st.box, draw };
}

// ------------------------------------------------------------------ stereo
function stereoViz(m: PageModel, page: DevicePage): VizRef {
  const st = stage('stereo');
  const r = m.roles;
  const g = document.createElementNS(NS, 'g');
  st.svg.appendChild(g);
  const read = readout(st.box);
  dragStage(st.box, r.width, 'x', 'width');
  const mono = page.params.find(p => /^mono$/i.test(p.name));
  const bassMono = page.params.find(p => /^bass mono$/i.test(p.name));
  // Ozone Imager: one width per band
  const bands = page.params.filter(p => /band \d width/i.test(p.name));
  let key = '';
  const draw = () => {
    const d = st.dims();
    if (!d) return;
    const [W, H] = d;
    // Utility's width is absolute (100 % = as is); Ozone's "Width Percent" is a change (0 % = as is, −100 % = mono)
    const widthOf = (p?: DeviceParam) => {
      const v = parseNum(txt(p));
      if (!Number.isFinite(v)) return 1;
      if (/width percent/i.test(p?.name ?? '')) return Math.max(0, 1 + v / 100);
      return /%/.test(txt(p)) ? v / 100 : v;
    };
    const ws = bands.length ? bands.map(widthOf) : [widthOf(r.width)];
    const bal = parseNum(txt(r.balance));
    const isMono = mono ? (cur(mono)?.v ?? 0) > mono.min : false;
    const k = `${W}x${H}|${ws.join(',')}|${bal}|${isMono}|${txt(bassMono)}`;
    read([['Width', bands.length ? undefined : r.width], ['Balance', r.balance], ['Bass mono', bassMono]]);
    if (k === key) return;
    key = k;
    const cx = W / 2, cy = H - 18, rad = Math.min(W / 2 - 30, H - 34);
    const p = (a: number, rr = rad) => `${(cx + rr * Math.sin(a)).toFixed(1)},${(cy - rr * Math.cos(a)).toFixed(1)}`;
    let s = `<g class="eg"><path d="M${cx - rad},${cy}A${rad},${rad} 0 0 1 ${cx + rad},${cy}" fill="none"/>`;
    for (const a of [-90, -45, 0, 45, 90]) s += `<line x1="${cx}" y1="${cy}" x2="${p(a * Math.PI / 180).split(',')[0]}" y2="${p(a * Math.PI / 180).split(',')[1]}" class="${a === 0 ? 'mj' : ''}"/>`;
    s += `</g><text class="val" x="${cx - rad - 12}" y="${cy + 4}" text-anchor="end">L</text><text class="val" x="${cx + rad + 12}" y="${cy + 4}">R</text>`;
    const shift = Number.isFinite(bal) ? clamp(bal / 50, -1, 1) * (Math.PI / 4) : 0;
    ws.forEach((w, i) => {
      const half = isMono ? 0.02 : Math.min(Math.PI / 2, (Math.PI / 4) * Math.max(0.02, w));
      const rr = bands.length ? rad * (0.4 + (0.6 * (i + 1)) / ws.length) : rad;
      s += `<path class="${bands.length ? `fan b${i}` : 'fan'}" d="M${cx},${cy}L${p(shift - half, rr)}A${rr},${rr} 0 0 1 ${p(shift + half, rr)}Z"/>`;
      if (bands.length) { const [lx, ly] = p(shift + half, rr).split(','); s += `<text class="val" x="${(Number(lx) + 6).toFixed(1)}" y="${ly}">${i + 1}</text>`; }
    });
    if (bassMono && (cur(bassMono)?.v ?? 0) > bassMono.min) s += `<path class="fan core" d="M${cx},${cy}L${p(-0.05, rad * 0.32)}A${rad * 0.32},${rad * 0.32} 0 0 1 ${p(0.05, rad * 0.32)}Z"/>`;
    if (isMono) s += `<text class="lab" x="${cx}" y="${cy - rad / 2}" text-anchor="middle">Mono</text>`;
    g.innerHTML = s;
    if (r.width) ariaValue(st.box, nrm(r.width), pretty(txt(r.width)));
  };
  return { el: st.box, draw };
}

// ------------------------------------------------------------------ fader console
interface ConsoleRef { pid: string; fz: Fz; val: HTMLElement; col: HTMLElement; chip: HTMLButtonElement | null; last: string }

/** CLA, JJP, GW and OneKnob plugins are rows of faders, each with a Color choice under it: the page shows them so. */
function consoleViz(main: DeviceParam[], label: (p: DeviceParam) => string): VizRef {
  const box = el('div', 'viz console');
  const refs: ConsoleRef[] = [];
  const faders = main.filter(p => !p.q);
  const choices = main.filter(p => p.q);
  const top = el('div', 'cmodes');
  const row = el('div', 'crow');
  box.append(top, row);
  for (const c of choices.filter(c => !faders.some(f => sameBase(f, c)))) top.appendChild(choiceChip(c, label(c), true));
  if (!top.children.length) top.hidden = true;
  for (const p of faders) {
    const col = el('div', 'cfd');
    const fz = makeFz(false, 'none');
    const val = el('div', 'val');
    const name = el('div', 'cname', esc(label(p)));
    const chipP = choices.find(c => sameBase(p, c));
    const chip = chipP ? choiceChip(chipP, label(chipP), false) : null;
    col.append(name, fz.zone, val);
    // every column keeps a chip's room, so values and faders line up when only some faders have a Color
    if (chip) col.appendChild(chip);
    else if (choices.some(c => faders.some(f => sameBase(f, c)))) col.appendChild(el('div', 'chip ph'));
    ariaSlider(fz.zone, label(p), true);
    attachDrag(fz.zone, { axis: 'y', len: () => fz.travel, centerEl: fz.trk, capEl: fz.cap, paramId: () => p.id, doubleTapDefault: true });
    row.appendChild(col);
    refs.push({ pid: p.id, fz, val, col, chip, last: '' });
  }
  const draw = () => {
    const arm = armed();
    for (const r of refs) {
      const p = param(r.pid);
      if (!p) continue;
      placeCap(r.fz, norm(p, displayValue(p)));
      const w = writingParam(p.id);
      const k = `${p.s}|${p.a}|${w}|${arm}`;
      if (k === r.last) continue;
      r.last = k;
      r.val.textContent = pretty(p.s);
      ariaValue(r.fz.zone, norm(p, p.v), pretty(p.s));
      r.fz.led.className = `led a${p.a}`;
      r.fz.cap.className = w ? 'cap w' : 'cap';
      r.col.classList.toggle('w', w);
      r.col.classList.toggle('armed', arm && !w);
    }
    for (const c of box.querySelectorAll<HTMLButtonElement>('[data-pid]')) {
      const p = param(c.dataset.pid);
      const t = pretty(p?.s ?? '');
      const b = c.querySelector('b');
      if (b && b.textContent !== t) b.textContent = t;
    }
  };
  return { el: box, draw, full: true };
}
const baseOf = (n: string) => n.replace(/\s*(colou?r|mode|type)$/i, '').trim().toLowerCase();
const sameBase = (f: DeviceParam, c: DeviceParam) => baseOf(c.name) === f.name.trim().toLowerCase();

/** A choice as a button that opens the list of its values. */
export function choiceChip(p: DeviceParam, name: string, withName: boolean): HTMLButtonElement {
  const b = el('button', 'chip', `${withName ? `<small>${esc(name)}</small>` : ''}<b></b>`) as HTMLButtonElement;
  b.dataset.pid = p.id;
  b.setAttribute('aria-label', name);
  b.addEventListener('click', () => {
    const { sheet, close } = openSheet(esc(name));
    const list = el('div', 'pl');
    const c = param(p.id);
    (p.items ?? []).forEach((item, i) => {
      const on = c ? Math.round(c.v - c.min) === i : false;
      const x = el('button', on ? 'on' : '', esc(item));
      x.setAttribute('aria-pressed', String(on));
      x.addEventListener('click', () => { send({ t: 'touch', id: p.id }); send({ t: 'move', id: p.id, v: p.min + i }); send({ t: 'release', id: p.id }); close(); });
      list.appendChild(x);
    });
    sheet.appendChild(list);
  });
  return b;
}

// ------------------------------------------------------------------ channel strip
/** EQ curve and dynamics side by side: an SSL channel on one screen. */
function stripViz(page: DevicePage, m: PageModel, hooks: VizHooks): VizRef {
  const box = el('div', 'viz pair');
  const eq = eqViz(page, hooks, false);
  // the expander or gate of the strip, when it has one, shares the dynamics curve
  const th = page.params.find(p => /^(exp(ander)?|gate) ?thresh/i.test(p.name));
  const range = page.params.find(p => /^(exp(ander)?|gate) ?range/i.test(p.name));
  const dyn = dynViz(m, 'comp', true, th ? { th, range } : undefined);
  box.append(eq.el, dyn.el);
  return { el: box, draw: () => { eq.draw(); dyn.draw(); } };
}

// ------------------------------------------------------------------ choose
export function buildViz(page: DevicePage, m: PageModel, hooks: VizHooks, main: DeviceParam[]): VizRef | null {
  const f = m.family.id;
  switch (m.viz) {
    case 'eq8': return eqViz(page, hooks, true);
    case 'eq': return namedBands(page.params, isSidechain).length ? eqViz(page, hooks, false) : null;
    case 'dyn': {
      const kind = f === 'gate' ? 'gate' : f === 'limiter' ? 'limit' : f === 'clipper' ? 'clip' : 'comp';
      const need: Role = kind === 'limit' || kind === 'clip' ? 'ceiling' : 'threshold';
      return m.roles[need] || (kind !== 'comp' && m.io.in) ? dynViz(m, kind, true) : null;
    }
    case 'fixed': return m.io.in || m.io.out ? fixedViz(m) : null;
    case 'region': return regionViz(m, f === 'deess' ? 'deess' : f === 'lowend' ? 'lowend' : 'spectral');
    case 'multiband': return multibandViz(page);
    case 'time': return m.roles.decay || m.roles.time || f === 'combo' ? timeViz(page, m) : null;
    case 'shape': return (f === 'mod' ? m.roles.rate || m.roles.depth : m.roles.drive) ? shapeViz(m, page) : null;
    case 'stereo': return m.roles.width || page.params.some(p => /band \d width/i.test(p.name)) ? stereoViz(m, page) : null;
    case 'faders': return main.some(p => !p.q) ? consoleViz(main, m.label) : null;
    case 'strip': return namedBands(page.params, isSidechain).length && m.roles.threshold ? stripViz(page, m, hooks) : namedBands(page.params, isSidechain).length ? eqViz(page, hooks, false) : null;
    default: return null;
  }
}
