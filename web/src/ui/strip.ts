// One channel strip: device slots, send knobs, pan, fader with meter, value, activator, solo, arm, name band.
// Built once per structure change; values, meters and button states are refreshed every frame by drawStrip.
import { ARC, IC } from '../icons.ts';
import { attachDrag } from '../drag.ts';
import { send } from '../net.ts';
import { dbToNorm, el, esc, getTaper, mix, norm, pretty, SCALE_DB, sendLetter, textOn } from '../format.ts';
import { displayValue, isHeld, meters, returnColor, store } from '../store.ts';
import { prefs } from '../prefs.ts';
import type { Param, Track } from '../protocol.ts';
import { ui } from './state.ts';
import { toast } from './panels.ts';
import { deviceOn, onPress, toggleDevice, toggleTrack, trackFlag } from '../press.ts';

export type Ctx = 'lane' | 'track';
/** dB scale on a fader, read from Live's own volume or send value texts; none for device parameters. */
export type Scale = 'vol' | 'send' | 'none';
const LABEL_GAP = 14; // px between scale numbers; a mark closer than this keeps its line but no number
const LABEL_ORDER = [0, 6, -6, -12, -18, -24, -36, -48, -60, -30, -42, -54];
const SLOT_PITCH = 25; // 24 px row + 1 px gap
const CAP_H = 34;
const HOLD_MS = 400; // long press that switches a track off when Settings ask for it

export interface Fz { zone: HTMLElement; trk: HTMLElement; cap: HTMLElement; led: HTMLElement; mL: HTMLElement | null; mR: HTMLElement | null; travel: number; ticks: Scale; ticked: boolean; y: number; }

export interface StripRef {
  tid: string; ctx: Ctx; el: HTMLElement; fz: Fz; val: HTMLElement;
  pf: HTMLElement; ps: HTMLElement;
  knobs: { el: HTMLElement; a: SVGPathElement; p: SVGLineElement; last: number }[];
  act: HTMLButtonElement | null; so: HTMLButtonElement | null; ar: HTMLButtonElement | null;
  dim?: HTMLButtonElement; mnote?: HTMLElement;  // the main strip's Dim and the line under it
  nm: HTMLElement; slots: { did: string; el: HTMLElement }[];
  inMst: boolean;  // the main strip on the right keeps the unit in narrow strips
  cache: Record<string, unknown>;
}

export interface StripHooks {
  openTrack: (tid: string) => void;
  openDevice: (did: string) => void;
  /** Also opens the plugin window (or Live's Device View) on the computer; a second tap closes the window. */
  openWindow?: (did: string) => void;
  nameBand?: (nm: HTMLElement, tid: string) => void;
  /** Sideways swipe on the device slots scrolls the whole lane (mixer only). */
  swipe?: (zone: HTMLElement) => void;
  /** Group strips in the Tracks layer get a fold button where other tracks have arm (groups cannot arm). */
  fold?: (tid: string) => void;
}

export function makeFz(withMeter: boolean, withTicks: Scale): Fz {
  const zone = el('div', 'fz');
  const trk = el('div', 'trk'), cap = el('div', 'cap'), led = el('span', 'led');
  zone.append(trk, cap, led);
  let mL: HTMLElement | null = null, mR: HTMLElement | null = null;
  if (withMeter) { const m = el('div', 'mtr'); mL = el('i'); mR = el('i'); m.append(mL, mR); zone.appendChild(m); }
  return { zone, trk, cap, led, mL, mR, travel: 0, ticks: withTicks, ticked: false, y: NaN };
}

/** Marks a drag zone as a slider for assistive tech and test tools; values follow through ariaValue. */
export function ariaSlider(node: HTMLElement, label: string, vertical: boolean): void {
  node.setAttribute('role', 'slider');
  node.setAttribute('aria-label', label);
  node.setAttribute('aria-orientation', vertical ? 'vertical' : 'horizontal');
  node.setAttribute('aria-valuemin', '0');
  node.setAttribute('aria-valuemax', '100');
}
export function ariaValue(node: HTMLElement, n: number, text: string): void {
  node.setAttribute('aria-valuenow', String(Math.round(n * 100)));
  node.setAttribute('aria-valuetext', text);
}

/** Parameter a strip's fader controls: the chosen send in "sends on faders", otherwise volume. */
export function faderParam(t: Track, ctx: Ctx): Param {
  if (ctx === 'lane' && ui.view === 'sends' && t.kind !== 'master' && t.kind !== 'return' && t.sends[ui.send]) return t.sends[ui.send];
  return t.vol;
}

export function placeCap(fz: Fz, n: number): void {
  if (!(fz.travel > 0)) {
    const h = fz.zone.offsetHeight;
    if (h <= 0) return;
    fz.travel = h - CAP_H - 12;
    if (fz.ticks !== 'none' && !fz.ticked) drawTicks(fz);
  }
  const y = 6 + (1 - n) * fz.travel;
  if (y !== fz.y) { fz.cap.style.transform = `translateY(${y}px)`; fz.y = y; }
}

/** Live's scale: a mark across the track every 6 dB and the number beside it, without a sign (above 0 is +).
 *  Live's taper squeezes the low end, so numbers go in by importance and skip spots too close to one already placed. */
function drawTicks(fz: Fz): void {
  if (fz.ticks === 'none') return;
  const taper = getTaper();
  const texts = fz.ticks === 'send' ? taper?.send : taper?.vol;
  const ys = new Map<number, number>();
  for (const db of SCALE_DB[fz.ticks]) {
    const n = dbToNorm(texts, db);
    if (n == null) continue;
    const y = 23 + (1 - n) * fz.travel;
    ys.set(db, y);
    const mark = el('i', db === 0 ? 'tm z' : 'tm');
    mark.style.top = `${y}px`;
    fz.zone.appendChild(mark);
  }
  const placed: number[] = [];
  for (const db of LABEL_ORDER) {
    const y = ys.get(db);
    if (y == null || placed.some(p => Math.abs(p - y) < LABEL_GAP)) continue;
    const label = el('span', 'tk', String(Math.abs(db)));
    label.style.top = `${y}px`;
    fz.zone.appendChild(label);
    placed.push(y);
  }
  fz.ticked = true;
}

export function makeStrip(t: Track, ctx: Ctx, hooks: StripHooks): StripRef {
  const isM = t.kind === 'master', isR = t.kind === 'return';
  const sendMode = ctx === 'lane' && ui.view === 'sends' && !isM && !isR;
  const sendL = sendLetter(ui.send);
  const st = el('div', `strip k-${t.kind}`);
  st.dataset.id = t.id;
  const r: StripRef = {
    tid: t.id, ctx, el: st, fz: makeFz(true, sendMode ? 'send' : 'vol'), val: el('div', 'val'), pf: el('div', 'pf'), ps: el('span'),
    knobs: [], act: null, so: null, ar: null, nm: el('div', 'name'), slots: [], inMst: isM && ctx === 'lane', cache: {},
  };

  // device slots: as many rows as Settings ask for; more devices scroll inside the column
  const slotw = el('div', 'slotw');
  const slots = el('div', 'slots');
  for (const d of t.devices) {
    const s = el('div', 'slot');
    const pw = el('button', 'pw');
    pw.setAttribute('aria-label', `Turn ${d.name} on or off`);
    pw.addEventListener('click', () => toggleDevice(d.id)); // on click: the slot column scrolls
    const nm = el('button', 'sn', esc(d.name));
    nm.addEventListener('click', () => { hooks.openDevice(d.id); hooks.openWindow?.(d.id); });
    s.append(pw, nm);
    slots.appendChild(s);
    r.slots.push({ did: d.id, el: s });
  }
  slotw.appendChild(slots);
  if (t.devices.length > prefs.slotRows) {
    // count of devices below the visible rows; follows the scroll
    const more = el('span', 'smore');
    const count = () => {
      const below = t.devices.length - Math.floor((slots.scrollTop + slots.clientHeight + 2) / SLOT_PITCH);
      more.textContent = below > 0 ? `+${below}` : '';
    };
    slots.addEventListener('scroll', count, { passive: true });
    more.textContent = `+${t.devices.length - prefs.slotRows}`;
    slotw.appendChild(more);
  }
  st.appendChild(slotw);
  if (hooks.swipe) hooks.swipe(slotw);

  // send knobs, two in a row like Live's mixer (A B, C D, …); "sends on faders" covers the rest
  const sends = el('div', 'sends');
  if (!isM && !isR) {
    t.sends.slice(0, prefs.sendKnobs).forEach((sp, i) => {
      const k = el('div', 'knob', `<svg viewBox="0 0 36 36"><path class="kt" d="${ARC}"/><path class="ka" d="${ARC}" pathLength="100" stroke-dasharray="0 100"/><line class="kp" x1="18" y1="18" x2="18" y2="7"/></svg><span>${sendLetter(i)}</span>`);
      k.style.setProperty('--rc', returnColor(i));
      ariaSlider(k, `${t.name} send ${sendLetter(i)}`, true);
      attachDrag(k, { axis: 'y', len: () => 160, centerEl: k, paramId: () => store.tracks[t.id]?.sends[i]?.id, doubleTapDefault: true });
      r.knobs.push({ el: k, a: k.querySelector('.ka') as SVGPathElement, p: k.querySelector('.kp') as SVGLineElement, last: -1 });
      sends.appendChild(k);
      void sp;
    });
  }
  st.appendChild(sends);

  // pan
  const pan = el('div', 'pan');
  pan.append(r.pf, el('div', 'pc'), r.ps);
  ariaSlider(pan, `${t.name} pan`, false);
  attachDrag(pan, { axis: 'x', len: () => 220, paramId: () => store.tracks[t.id]?.pan.id, doubleTapDefault: true });
  st.appendChild(pan);

  // fader
  ariaSlider(r.fz.zone, `${t.name} ${sendMode ? `send ${sendL}` : 'volume'}`, true);
  if (sendMode) r.fz.zone.appendChild(el('span', 'sl', sendL)); // which send the fader controls; the scale beside it is the send's
  attachDrag(r.fz.zone, {
    axis: 'y', len: () => r.fz.travel, centerEl: r.fz.trk, capEl: r.fz.cap, doubleTapDefault: true,
    paramId: () => { const cur = store.tracks[t.id]; return cur ? faderParam(cur, ctx).id : null; },
  });
  st.append(r.fz.zone, r.val);

  if (isM) {
    // Dim sits where other strips have the activator; the line below says what it did
    r.dim = el('button', 'act dim', 'Dim') as HTMLButtonElement;
    r.dim.setAttribute('aria-label', 'Dim the main output');
    onPress(r.dim, () => send({ t: 'dim' }));
    r.mnote = el('div', 'mst-note', 'Main out');
    st.append(r.dim, r.mnote);
  } else {
    r.act = el('button', 'act', isR ? sendLetter(store.layout.returns.indexOf(t.id)) : String(store.layout.tracks.indexOf(t.id) + 1));
    r.act.setAttribute('aria-label', `Track activator ${t.name}`);
    // acts on press; with "hold to switch off" in Settings, switching off waits for a long press instead
    let holdTimer = 0;
    const act = r.act;
    act.addEventListener('pointerdown', e => {
      if (e.button !== 0 || !store.tracks[t.id]) return;
      if (prefs.holdActivator && !trackFlag(t.id, 'mute')) {
        try { act.setPointerCapture(e.pointerId); } catch { /* gone */ } // a release beside the button still lets go
        clearTimeout(holdTimer);
        holdTimer = window.setTimeout(() => { holdTimer = 0; toggleTrack(t.id, 'mute'); }, HOLD_MS);
        return;
      }
      toggleTrack(t.id, 'mute');
    });
    const cancelHold = (hint: boolean) => {
      if (!holdTimer) return;
      clearTimeout(holdTimer);
      holdTimer = 0;
      if (hint) toast('Hold the activator to switch the track off');
    };
    act.addEventListener('pointerup', () => cancelHold(true));
    act.addEventListener('pointercancel', () => cancelHold(false));
    act.addEventListener('click', e => { if (e.detail === 0) toggleTrack(t.id, 'mute'); });
    st.appendChild(r.act);
    const sa = el('div', 'sa');
    r.so = el('button', 'solo', 'S');
    r.so.setAttribute('aria-label', `Solo ${t.name}`);
    onPress(r.so, () => toggleTrack(t.id, 'solo'));
    r.ar = el('button', 'arm', IC.armc);
    r.ar.setAttribute('aria-label', `Arm ${t.name}`);
    if (t.arm === null && hooks.fold) {
      // folded: the group's tracks are hidden (also in Live); the chevron points where they would open
      const fold = hooks.fold;
      r.ar = el('button', 'fold', t.folded ? IC.fwd : IC.back);
      // the group's color: darkened while open, grayed while folded; the arrow picks the readable text color
      const bg = /^#[0-9a-f]{6}$/i.test(t.color) ? (t.folded ? mix(t.color, '#474747', 0.82) : mix(t.color, '#000000', 0.28)) : '#474747';
      r.ar.style.setProperty('--fb', bg);
      r.ar.style.setProperty('--ft', textOn(bg));
      r.ar.setAttribute('aria-label', `${t.folded ? 'Unfold' : 'Fold'} group ${t.name}`);
      r.ar.setAttribute('aria-expanded', String(!t.folded));
      r.ar.addEventListener('click', () => fold(t.id));
    } else if (t.arm === null) { r.ar.disabled = true; r.ar.classList.add('blank'); r.ar.innerHTML = ''; }
    else onPress(r.ar, () => toggleTrack(t.id, 'arm'));
    sa.append(r.so, r.ar);
    st.appendChild(sa);
  }

  if (!isM) { // the main track stays neutral gray, as in the approved preview
    r.nm.style.setProperty('--c', t.color);
    r.nm.style.setProperty('--ct', textOn(t.color));
  }
  r.nm.innerHTML = `<span>${esc(t.name)}</span>`;
  if (hooks.nameBand) hooks.nameBand(r.nm, t.id);
  st.appendChild(r.nm);
  return r;
}

const setClass = (r: StripRef, key: string, node: Element, cls: string): void => {
  if (r.cache[key] !== cls) { node.setAttribute('class', cls); r.cache[key] = cls; }
};
const setText = (r: StripRef, key: string, node: Element, text: string): void => {
  if (r.cache[key] !== text) { node.textContent = text; r.cache[key] = text; }
};
const setPressed = (r: StripRef, key: string, node: Element, on: boolean): void => {
  if (r.cache[key] !== on) { node.setAttribute('aria-pressed', String(on)); r.cache[key] = on; }
};
const setAria = (r: StripRef, key: string, node: HTMLElement, n: number, text: string): void => {
  if (r.cache[key] !== text) { ariaValue(node, n, text); r.cache[key] = text; }
};

/** Silent because something else is soloed: Live's own muted-via-solo flag on the track or any group above it.
 *  The soloed track, the groups it sits in and the tracks inside a soloed group stay audible. */
function soloedOut(t: Track): boolean {
  for (let x: Track | undefined = t; x; x = x.parent ? store.tracks[x.parent] : undefined) if (x.mutedViaSolo) return true;
  return false;
}

export function drawStrip(r: StripRef, writing: boolean): void {
  const t = store.tracks[r.tid];
  if (!t) return;
  const p = faderParam(t, r.ctx);
  const fn = norm(p, displayValue(p));
  placeCap(r.fz, fn);
  setText(r, 'val', r.val, prefs.density === 'narrow' && !r.inMst ? pretty(p.s).replace(/ dB$/, '') : pretty(p.s));
  setAria(r, 'fzA', r.fz.zone, fn, pretty(p.s));
  setClass(r, 'led', r.fz.led, `led a${p.a}`);
  const held = isHeld(p.id);
  setClass(r, 'cap', r.fz.cap, held && writing ? 'cap w' : 'cap');

  const pn = norm(t.pan, displayValue(t.pan));
  if (r.cache.pan !== pn) {
    const c = pn * 2 - 1;
    r.pf.style.left = `${50 + Math.min(0, c) * 50}%`;
    r.pf.style.width = `${Math.abs(c) * 50}%`;
    r.cache.pan = pn;
  }
  setText(r, 'ps', r.ps, t.pan.s === 'C' && !isHeld(t.pan.id) ? '' : t.pan.s);
  setAria(r, 'panA', r.pf.parentElement as HTMLElement, pn, t.pan.s);

  r.knobs.forEach((k, i) => {
    const sp = t.sends[i];
    if (!sp) return;
    const n = norm(sp, displayValue(sp));
    if (k.last !== n) {
      k.a.setAttribute('stroke-dasharray', `${(n * 100).toFixed(1)} 100`);
      k.p.setAttribute('transform', `rotate(${-135 + n * 270} 18 18)`);
      k.last = n;
    }
    setAria(r, `k${i}A`, k.el, n, pretty(sp.s));
  });

  if (r.dim && r.mnote) {
    setClass(r, 'dim', r.dim, store.dim ? 'act dim on' : 'act dim');
    setPressed(r, 'dimP', r.dim, store.dim);
    setText(r, 'mnote', r.mnote, store.dim ? `Dimmed −${store.dimDb} dB` : 'Main out');
  }
  if (r.act) { const mute = trackFlag(t.id, 'mute'); setClass(r, 'act', r.act, mute ? 'act' : 'act on'); setPressed(r, 'actP', r.act, !mute); }
  if (r.so) { const solo = trackFlag(t.id, 'solo'); setClass(r, 'so', r.so, `solo${solo ? ' on' : ''}`); setPressed(r, 'soP', r.so, solo); }
  if (r.ar && t.arm !== null) { const arm = trackFlag(t.id, 'arm'); setClass(r, 'ar', r.ar, `arm${arm ? ' on' : ''}`); setPressed(r, 'arP', r.ar, arm); }
  setClass(r, 'nm', r.nm, `name${r.ctx === 'lane' && ui.sel === t.id && ui.view === 'track' ? ' sel' : ''}`);
  const cur = r.ctx === 'lane' && store.selTrack === t.id; // selected in Live: the whole strip lighter, as in Live
  if (r.cache.cur !== cur) { r.el.classList.toggle('cur', cur); r.cache.cur = cur; }

  for (const s of r.slots) {
    const d = t.devices.find(x => x.id === s.did);
    if (!d) continue;
    const on = deviceOn(d.id, d.on);
    setClass(r, `s${s.did}`, s.el, `slot ${on ? 'on' : 'off'}${selectedDevice === d.id ? ' sel' : ''}`);
    setPressed(r, `p${s.did}`, s.el.firstElementChild as Element, on);
  }

  const m = meters.get(t.id);
  if (r.fz.mL && r.fz.mR) {
    const [l, rr] = m ?? [0, 0];
    setClass(r, 'mtr', r.fz.mL.parentElement as Element, soloedOut(t) ? 'mtr out' : 'mtr');
    if (r.cache.ml !== l) { r.fz.mL.style.clipPath = `inset(${(1 - Math.min(1, l)) * 100}% 0 0 0)`; r.cache.ml = l; }
    if (r.cache.mr !== rr) { r.fz.mR.style.clipPath = `inset(${(1 - Math.min(1, rr)) * 100}% 0 0 0)`; r.cache.mr = rr; }
  }
}

/** Device the tablet last opened; highlighted in slots like Live's selection. */
export let selectedDevice: string | null = null;
export const setSelectedDevice = (id: string | null): void => { selectedDevice = id; };
