// Relative multitouch drag for faders, knobs and pan:
// - the control moves only by how far the finger moves (no jump to the touch point);
// - moving the finger sideways away from the control slows the movement (1/2, 1/4, 1/8);
// - a fader grabbed beside its cap (on the track, the scale or next to it) moves at 1/4 speed, the cap at full speed;
// - one finger per control; a second finger on the same control is ignored;
// - every touch ends with a release: lift, pointercancel (system gestures), lost capture or a lost link.
import { send } from './net.ts';
import { clamp, denorm, norm } from './format.ts';
import { displayValue, holdLocal, param, releaseLocal, store } from './store.ts';
import { prefs } from './prefs.ts';
import type { Param } from './protocol.ts';

export interface DragConfig {
  axis: 'x' | 'y';
  /** Finger travel in CSS px for the full range. */
  len: () => number;
  /** Element whose centre line is the "on the control" reference for fine adjustment. */
  centerEl?: HTMLElement;
  /** A fader's cap: grabbing the fader anywhere else gives fine steps (Settings can turn this off). */
  capEl?: HTMLElement;
  paramId: () => string | null | undefined;
  /** Double tap resets to Live's default value (unless turned off in Settings). */
  doubleTapDefault?: boolean;
}

interface Grab {
  zone: HTMLElement;
  id: string;
  axis: 'x' | 'y';
  len: () => number;
  n: number;
  last: number;
  center: number;
  moved: number;
  f: number;
  base: number;   // speed set where the finger landed: 1 on the cap, OFF_CAP beside it
  dbl: boolean;
  downAt: number;
  touched: boolean;
  lastSend: number;
  pending: number | null;
  timer: number;
}

/** Moves go out at most this often per parameter (about 120 per second); the Remote Script reads OSC every 2 ms. */
export const SEND_MS = 8;
/** Chrome's pointerrawupdate arrives as soon as the touch screen reports, not once per frame like pointermove, so a
 *  move reaches Live up to a frame earlier. Only in secure contexts (http://localhost is one); elsewhere pointermove. */
export const MOVE_EVENT: 'pointerrawupdate' | 'pointermove' =
  typeof window !== 'undefined' && 'onpointerrawupdate' in window ? 'pointerrawupdate' : 'pointermove';
const TAP_MS = 250;         // a tap: lifted within this time, under 6 px of travel, nothing sent
const DOUBLE_TAP_MS = 320;  // second tap must land this soon after the first one lifted
const grabs = new Map<number, Grab>();
const heldZones = new Set<HTMLElement>();
const lastTap = new WeakMap<HTMLElement, number>();

export type BubbleShow = (pointerId: number, x: number, y: number, text: string, fine: string) => void;
let bubbleShow: BubbleShow = () => {};
let bubbleHide: (pointerId: number) => void = () => {};
export function setBubble(show: BubbleShow, hide: (pointerId: number) => void): void { bubbleShow = show; bubbleHide = hide; }

export const fineLabel = (f: number): string => (f === 0.5 ? 'Fine 1/2' : f === 0.25 ? 'Fine 1/4' : f === 0.125 ? 'Fine 1/8' : '');
const factor = (off: number): number => (off < 56 ? 1 : off < 120 ? 0.5 : off < 200 ? 0.25 : 0.125);
const OFF_CAP = 0.25;
const CAP_SLOP = 6; // px around the cap that still count as the cap

function onCap(cap: HTMLElement, x: number, y: number): boolean {
  const r = cap.getBoundingClientRect();
  return x >= r.left - CAP_SLOP && x <= r.right + CAP_SLOP && y >= r.top - CAP_SLOP && y <= r.bottom + CAP_SLOP;
}
export const activeDrags = (): number => grabs.size;
/** For the per-frame bubble refresh: Live's value text arrives a few ms after each move. */
export function forEachGrab(fn: (pointerId: number, paramId: string, fine: string) => void): void {
  for (const [pid, g] of grabs) fn(pid, g.id, fineLabel(g.f));
}

function sendMove(g: Grab, p: Param): void {
  const v = denorm(p, g.n);
  if (!g.touched) { send({ t: 'touch', id: g.id }); g.touched = true; }
  const now = performance.now();
  if (now - g.lastSend >= SEND_MS) {
    g.lastSend = now;
    g.pending = null;
    send({ t: 'move', id: g.id, v });
  } else {
    g.pending = v;
    if (!g.timer) {
      g.timer = window.setTimeout(() => {
        g.timer = 0;
        if (g.pending != null) { g.lastSend = performance.now(); send({ t: 'move', id: g.id, v: g.pending }); g.pending = null; }
      }, SEND_MS - (now - g.lastSend));
    }
  }
}

function finish(pointerId: number, canSend: boolean): void {
  const g = grabs.get(pointerId);
  if (!g) return;
  grabs.delete(pointerId);
  heldZones.delete(g.zone);
  g.zone.classList.remove('held');
  clearTimeout(g.timer);
  bubbleHide(pointerId);
  const now = performance.now();
  const tap = !g.touched && g.moved < 6 && now - g.downAt < TAP_MS;
  if (canSend) {
    if (g.pending != null) send({ t: 'move', id: g.id, v: g.pending });
    if (g.touched) send({ t: 'release', id: g.id, latch: prefs.latch || undefined });
    else if (g.dbl && tap) send({ t: 'default', id: g.id });
  }
  // only a plain tap can start a double tap; a drag, a hold or the second tap of a pair starts nothing
  if (tap && !g.dbl) lastTap.set(g.zone, now); else lastTap.delete(g.zone);
  releaseLocal(g.id);
}

/** Ends every drag without talking to the bridge (it already released them when the link dropped). */
export function cancelAll(): void {
  for (const id of [...grabs.keys()]) finish(id, false);
}

export function attachDrag(zone: HTMLElement, cfg: DragConfig): void {
  zone.addEventListener('pointerdown', e => {
    if (store.net !== 'online' || !store.live || heldZones.has(zone)) return;
    const id = cfg.paramId();
    const p = param(id);
    if (!id || !p) return;
    e.preventDefault();
    try { zone.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    const ref = (cfg.centerEl ?? zone).getBoundingClientRect();
    const now = performance.now();
    const base = cfg.capEl && prefs.fineOffCap && !onCap(cfg.capEl, e.clientX, e.clientY) ? OFF_CAP : 1;
    const g: Grab = {
      zone, id, axis: cfg.axis, len: cfg.len, n: norm(p, displayValue(p)),
      last: cfg.axis === 'y' ? e.clientY : e.clientX,
      center: cfg.axis === 'y' ? ref.left + ref.width / 2 : ref.top + ref.height / 2,
      moved: 0, f: base, base, dbl: Boolean(cfg.doubleTapDefault) && prefs.doubleTap && now - (lastTap.get(zone) ?? -Infinity) < DOUBLE_TAP_MS,
      downAt: now, touched: false, lastSend: 0, pending: null, timer: 0,
    };
    grabs.set(e.pointerId, g);
    heldZones.add(zone);
    zone.classList.add('held');
    holdLocal(id, p.v);
    bubbleShow(e.pointerId, e.clientX, e.clientY, p.s, fineLabel(base));
  });
  // the value follows every report of the touch screen; the bubble is drawn once per frame
  zone.addEventListener(MOVE_EVENT, ev => {
    const e = ev as PointerEvent;
    const g = grabs.get(e.pointerId);
    if (!g || g.zone !== zone) return;
    const p = param(g.id);
    if (!p) return;
    const cur = g.axis === 'y' ? e.clientY : e.clientX;
    const off = Math.abs((g.axis === 'y' ? e.clientX : e.clientY) - g.center);
    g.f = Math.min(g.base, factor(off));
    let d = cur - g.last;
    g.last = cur;
    g.moved += Math.abs(d);
    if (g.axis === 'y') d = -d;
    const len = g.len();
    if (len > 0 && d !== 0 && g.moved >= 2) {
      g.n = clamp(g.n + (d / len) * g.f);
      holdLocal(g.id, denorm(p, g.n));
      sendMove(g, p);
    }
  });
  zone.addEventListener('pointermove', e => {
    const g = grabs.get(e.pointerId);
    const p = g && g.zone === zone ? param(g.id) : undefined;
    if (g && p) bubbleShow(e.pointerId, e.clientX, e.clientY, p.s, fineLabel(g.f));
  });
  const end = (e: PointerEvent) => finish(e.pointerId, true);
  zone.addEventListener('pointerup', end);
  zone.addEventListener('pointercancel', end);
  zone.addEventListener('lostpointercapture', end);
}
