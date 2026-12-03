// Layer bar, channel lane (with group frames and horizontal scrolling in the name band only),
// master strip, navigator, and rebuilding when the set's structure changes.
import { activeDrags } from '../drag.ts';
import { IC } from '../icons.ts';
import { send } from '../net.ts';
import { el, esc, sendLetter, textOn } from '../format.ts';
import { returnColor, store } from '../store.ts';
import { DENSITIES, PREFS_EVENT, prefs } from '../prefs.ts';
import type { Track } from '../protocol.ts';
import { CUSTOM_LAYER, WRITE_LAYER, ui } from './state.ts';
import { drawStrip, makeStrip, setSelectedDevice } from './strip.ts';
import type { StripRef } from './strip.ts';
import { buildTrackView, drawTrackView, trackViewSignature } from './trackview.ts';
import { buildWriteLayer, countShown, drawWriteLayer, writeLayerSignature } from './writelayer.ts';
import { openLayerSheet, openReturnSheet, toast } from './panels.ts';
import { nameDoubleTap, selectTrack } from '../press.ts';

const bank = document.getElementById('bank') as HTMLElement;
const lane = document.getElementById('lane') as HTMLElement;
const mst = document.getElementById('mst') as HTMLElement;
const app = document.getElementById('app') as HTMLElement;

let strips: StripRef[] = [];
let rail: HTMLElement | null = null;
let signature = '';
let pending = false;

// ------------------------------------------------------------------ what is visible
export function visibleTracks(): Track[] {
  const L = store.layout, T = store.tracks;
  const pick = (ids: string[]) => ids.map(id => T[id]).filter((t): t is Track => Boolean(t));
  if (ui.layer === WRITE_LAYER) return []; // parameters, not tracks: see writelayer.ts
  if (ui.layer === 'groups') return pick(L.tracks).filter(t => t.kind === 'group');
  if (ui.layer === 'returns' && ui.view !== 'sends') return pick(L.returns);
  if (ui.layer.startsWith(CUSTOM_LAYER)) {
    const layer = store.layers.find(l => CUSTOM_LAYER + l.name === ui.layer);
    if (layer) {
      const names = new Set(layer.tracks);
      return pick([...L.tracks, ...L.returns]).filter(t => names.has(t.name));
    }
  }
  ui.layer = 'tracks';
  // like Live's mixer: group tracks in place, their tracks hidden while the group is folded
  return pick(L.tracks).filter(t => !foldedAway(t));
}

/** True when any group above the track is folded. */
function foldedAway(t: Track): boolean {
  for (let p = t.parent ? store.tracks[t.parent] : undefined; p; p = p.parent ? store.tracks[p.parent] : undefined) {
    if (p.folded) return true;
  }
  return false;
}

/** Rows in the group band: the deepest nesting in the whole set (folded groups included), at least 1, at most 3. */
const MAX_BAR_ROWS = 3;
function barRows(): number {
  let deepest = 1;
  for (const id of store.layout.tracks) {
    const t = store.tracks[id];
    if (t?.kind !== 'group') continue;
    let level = 1;
    for (let p = t.parent; p; p = store.tracks[p]?.parent ?? null) level++;
    deepest = Math.max(deepest, level);
  }
  return Math.min(deepest, MAX_BAR_ROWS);
}

const inside = (t: Track, groupId: string): boolean => {
  for (let p = t.parent; p; p = store.tracks[p]?.parent ?? null) if (p === groupId) return true;
  return false;
};

function laneSignature(): string {
  const parts = [ui.view, ui.layer, ui.send, ui.sel, store.layout.returns.join(','), store.layers.length];
  for (const t of visibleTracks()) {
    parts.push(t.id, t.name, t.color, t.kind, t.parent ?? '', t.folded ? 'f' : '', t.sends.length, t.arm === null ? 'n' : 'a',
      t.devices.map(d => d.id + d.name).join('|'));
  }
  const m = store.tracks[store.layout.master];
  if (m) parts.push(m.devices.map(d => d.id + d.name).join('|'));
  if (ui.view === 'track') parts.push(trackViewSignature());
  else if (ui.layer === WRITE_LAYER) parts.push(writeLayerSignature());
  return parts.join('\u0001');
}

/** Rebuild only when something structural changed, and never under a finger. */
export function requestRebuild(force = false): void {
  const sig = laneSignature();
  if (!force && sig === signature) return;
  if (activeDrags() > 0) { pending = true; return; }
  signature = sig;
  pending = false;
  buildLane();
}

// ------------------------------------------------------------------ actions shared with the track view
/** Leaves the track workspace for the mixer view it came from. */
function leaveDetail(): void {
  if (ui.view !== 'track') return;
  if (ui.dev) send({ t: 'page', id: null });
  ui.view = ui.prevView;
  ui.dev = null;
}

/** Shows a track in the workspace, with the right panel it had last time (Automation the first time). */
export function openTrack(tid: string): void {
  showPanel(tid, ui.panels[tid] ?? null);
}

function showPanel(tid: string, did: string | null): void {
  const t = store.tracks[tid];
  if (!t) return;
  if (did && !t.devices.some(d => d.id === did)) did = null;
  if (ui.view !== 'track') ui.prevView = ui.view;
  if (did !== ui.dev || ui.view !== 'track') ui.section = '';
  ui.view = 'track';
  ui.sel = tid;
  ui.dev = did;
  ui.panels[tid] = did;
  ui.picker = false;
  if (did) setSelectedDevice(did);
  send({ t: 'page', id: did });
  requestRebuild(true);
  buildBank();
}

export function closeTrack(): void {
  leaveDetail();
  ui.picker = false;
  requestRebuild(true);
  buildBank();
}

function toggleFold(tid: string): void {
  const t = store.tracks[tid];
  if (t) send({ t: 'track', id: tid, prop: 'fold', v: !t.folded });
}

/** Opens a device in the workspace's right panel (a device slot on a strip or a device in the list). */
export function openDevice(did: string): void {
  const t = Object.values(store.tracks).find(x => x.devices.some(d => d.id === did));
  if (t) showPanel(t.id, did);
}

/** The plugin window (or Live's Device View) on the computer; a second tap closes the window. */
function openWindow(did: string): void {
  setSelectedDevice(did);
  send({ t: 'devOpen', id: did });
}

/** After a reconnect the bridge no longer knows which device this tablet shows. */
export function resendPage(): void {
  if (ui.view === 'track' && ui.dev) send({ t: 'page', id: ui.dev });
}

const hooks = { openTrack, openDevice, openWindow, nameBand: attachNameBand, swipe: attachLaneSwipe };

/** The device slot area: a sideways swipe scrolls the lane, an up-and-down swipe scrolls the slots (the browser's own
 *  pan-y), a tap still reaches the slot buttons. Capture starts only once the swipe is sideways, so taps are untouched. */
function attachLaneSwipe(zone: HTMLElement): void {
  let g: { id: number; x: number; y: number; start: number; moving: boolean } | null = null;
  let swallow = false;
  zone.addEventListener('pointerdown', e => {
    if (g) return;
    g = { id: e.pointerId, x: e.clientX, y: e.clientY, start: ui.scroll, moving: false };
    swallow = false;
  });
  zone.addEventListener('pointermove', e => {
    if (!g || e.pointerId !== g.id) return;
    const dx = e.clientX - g.x, dy = e.clientY - g.y;
    if (!g.moving) {
      if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy)) return;
      g.moving = true;
      try { zone.setPointerCapture(e.pointerId); } catch { /* gone */ }
    }
    ui.scroll = g.start - dx;
    clampScroll();
    applyScroll();
  });
  const end = (e: PointerEvent) => {
    if (!g || e.pointerId !== g.id) return;
    if (g.moving) swallow = true;
    g = null;
  };
  zone.addEventListener('pointerup', end);
  zone.addEventListener('pointercancel', end);
  zone.addEventListener('lostpointercapture', end);
  // the click that ends a swipe must not open or switch a device
  zone.addEventListener('click', e => { if (swallow) { e.stopPropagation(); e.preventDefault(); swallow = false; } }, true);
}

// ------------------------------------------------------------------ name band: scroll or tap
function attachNameBand(nm: HTMLElement, tid: string): void {
  let g: { id: number; x: number; start: number; moving: boolean } | null = null;
  nm.addEventListener('pointerdown', e => {
    if (g) return;
    try { nm.setPointerCapture(e.pointerId); } catch { /* gone */ }
    g = { id: e.pointerId, x: e.clientX, start: ui.scroll, moving: false };
  });
  nm.addEventListener('pointermove', e => {
    if (!g || e.pointerId !== g.id) return;
    const dx = e.clientX - g.x;
    if (!g.moving && Math.abs(dx) > 8) g.moving = true;
    if (g.moving) { ui.scroll = g.start - dx; clampScroll(); applyScroll(); }
  });
  const up = (e: PointerEvent) => {
    if (!g || e.pointerId !== g.id) return;
    const was = g; g = null;
    if (was.moving || e.type !== 'pointerup') return;
    // a tap selects the track (here and in Live); a double tap opens it, and a double tap in the track view closes it
    if (nameDoubleTap(tid)) openTrack(tid); else selectTrack(tid);
  };
  nm.addEventListener('pointerup', up);
  nm.addEventListener('pointercancel', up);
  nm.addEventListener('lostpointercapture', up);
}

/** The track view's own strip: a double tap on its name closes the track view, like the one that opened it. */
function attachTrackViewName(nm: HTMLElement, tid: string): void {
  nm.addEventListener('pointerup', e => {
    if (e.button !== 0) return;
    if (nameDoubleTap(tid)) closeTrack();
  });
}

// ------------------------------------------------------------------ build
function buildLane(): void {
  strips = [];
  lane.replaceChildren();
  mst.replaceChildren();
  rail = null;
  app.classList.toggle('mode-sends', ui.view === 'sends');
  for (const d of DENSITIES) app.classList.toggle(`dens-${d}`, d === prefs.density);
  app.style.setProperty('--slot-rows', String(prefs.slotRows));
  // every strip keeps the same rows of send knobs (master and returns too), so all faders share one baseline
  app.style.setProperty('--send-rows', String(Math.max(1, Math.ceil(Math.min(prefs.sendKnobs, store.layout.returns.length) / 2))));
  app.style.setProperty('--rcol', returnColor(ui.send));
  app.style.setProperty('--gband', `${5 * barRows()}px`);

  const master = store.tracks[store.layout.master];
  if (master) { const r = makeStrip(master, 'lane', hooks); strips.push(r); mst.appendChild(r.el); }

  if (ui.view === 'track') {
    const tv = buildTrackView(strips, { openDevice, openWindow, closeTrack, nameBand: attachTrackViewName, rebuild: () => requestRebuild(true),
      showAutomation: () => { if (ui.sel) showPanel(ui.sel, null); } });
    if (tv) lane.appendChild(tv);
    buildNav();
    return;
  }
  if (ui.layer === WRITE_LAYER) {
    lane.appendChild(buildWriteLayer(() => requestRebuild(true)));
    buildNav();
    return;
  }

  rail = el('div', 'rail');
  lane.appendChild(rail);
  const list = visibleTracks();
  // Tracks and Groups layers: each group is a frame holding the group strip and, to its right, its tracks or
  // subgroups; nested groups nest, and each level draws its bar in its own row of the band under the strips
  const framed = ui.layer === 'tracks' || ui.layer === 'groups';
  const open: { id: string; box: HTMLElement }[] = [];
  for (const t of list) {
    const r = makeStrip(t, 'lane', ui.layer === 'tracks' && t.kind === 'group' ? { ...hooks, fold: toggleFold } : hooks);
    strips.push(r);
    if (!framed) { rail.appendChild(r.el); continue; }
    while (open.length && !inside(t, open[open.length - 1].id)) open.pop();
    const holder = open.length ? open[open.length - 1].box : rail;
    if (open.length) r.el.classList.add('in-grp');
    if (t.kind === 'group') {
      const box = el('div', `gbox${t.folded && ui.layer === 'tracks' ? ' folded' : ''}`); // Groups shows every group, folded or not
      box.dataset.g = t.id;
      box.style.setProperty('--gc', t.color);
      box.style.setProperty('--row', String(Math.min(open.length + 1, MAX_BAR_ROWS)));
      box.appendChild(r.el);
      holder.appendChild(box);
      open.push({ id: t.id, box });
    } else holder.appendChild(r.el);
  }
  if (ui.layer === 'returns') {
    // a tile after the last return: adds one (Live allows A to L)
    const add = el('button', 'addret', `${IC.plus}<span>Return</span>`);
    add.setAttribute('aria-label', 'Add a return track');
    add.addEventListener('click', () => openReturnSheet(null));
    rail.appendChild(add);
  } else if (!list.length) {
    const msg = ui.layer === 'groups' ? 'This set has no groups.' : 'No tracks in this layer.';
    lane.appendChild(el('div', 'empty-lane', msg));
  }
  clampScroll();
  applyScroll();
  buildNav();
}

// ------------------------------------------------------------------ scrolling and navigator
function clampScroll(): void {
  if (!rail) { ui.scroll = 0; return; }
  ui.scroll = Math.max(0, Math.min(ui.scroll, rail.offsetWidth - lane.clientWidth));
}
function applyScroll(): void {
  if (rail) rail.style.transform = `translateX(${-ui.scroll}px)`;
  drawNav();
}

let navK = 1;
function buildNav(): void {
  const nav = bank.querySelector('.nav') as HTMLElement | null;
  if (!nav) return;
  nav.querySelectorAll('i').forEach(i => i.remove());
  if (!rail) { nav.style.visibility = 'hidden'; return; }
  nav.style.visibility = '';
  navK = nav.clientWidth / Math.max(1, rail.offsetWidth);
  const rr = rail.getBoundingClientRect();
  for (const node of rail.querySelectorAll<HTMLElement>('.strip')) {
    const nr = node.getBoundingClientRect();
    const c = el('i');
    c.style.left = `${(nr.left - rr.left) * navK}px`;
    c.style.width = `${Math.max(2, nr.width * navK - 2)}px`;
    c.style.background = store.tracks[node.dataset.id ?? '']?.color ?? 'transparent';
    nav.insertBefore(c, nav.firstChild);
  }
  drawNav();
}
function drawNav(): void {
  const vp = bank.querySelector('.navvp') as HTMLElement | null;
  if (!vp || !rail) return;
  vp.style.left = `${ui.scroll * navK}px`;
  vp.style.width = `${Math.min(1, lane.clientWidth / Math.max(1, rail.offsetWidth)) * (vp.parentElement?.clientWidth ?? 0)}px`;
}
function attachNav(nav: HTMLElement): void {
  let id: number | null = null;
  const go = (e: PointerEvent) => {
    ui.scroll = (e.clientX - nav.getBoundingClientRect().left) / navK - lane.clientWidth / 2;
    clampScroll(); applyScroll();
  };
  nav.addEventListener('pointerdown', e => { if (!rail) return; id = e.pointerId; try { nav.setPointerCapture(id); } catch { /* gone */ } go(e); });
  nav.addEventListener('pointermove', e => { if (e.pointerId === id) go(e); });
  nav.addEventListener('pointerup', () => { id = null; });
  nav.addEventListener('pointercancel', () => { id = null; });
}

// ------------------------------------------------------------------ layer bar
/** A send selector: Live's return letter on the return's color; names only when they fit (3 returns or fewer) or for the chosen one. */
const sendButton = (compact: boolean) => (r: Track, i: number): string => {
  const letter = sendLetter(i);
  const on = ui.view === 'sends' && ui.send === i;
  const name = r.name.replace(new RegExp(`^${letter}[-\\s]+`), ''); // Live names returns "A-Reverb"
  const label = !compact || on ? `<span>${esc(name)}</span>` : '';
  return `<button class="sb${on ? ' on' : ''}${label ? '' : ' sq'}" data-s="${i}" aria-pressed="${on}" aria-label="Send ${letter}, ${esc(r.name)}, on faders" style="--rc:${r.color};--rct:${textOn(r.color)}"><b>${letter}</b>${label}</button>`;
};

let bankHtml = '';
/** The layer bar; rebuilt only when what it shows changed (every track change from Live calls this, and a rebuild
 *  measures every strip for the navigator). */
export function buildBank(force = false): void {
  const returns = store.layout.returns.map(id => store.tracks[id]).filter((t): t is Track => Boolean(t));
  const automation = countShown();
  const layers = [{ id: 'tracks', label: 'Tracks' }, { id: 'groups', label: 'Groups' }, { id: 'returns', label: 'Returns' },
    { id: WRITE_LAYER, label: `Automation${automation ? ` ${automation}` : ''}` },
    ...store.layers.map(l => ({ id: CUSTOM_LAYER + l.name, label: l.name }))];
  const layerButton = (b: { id: string; label: string }): string => {
    const on = ui.layer === b.id && ui.view !== 'track';
    // the shown custom layer carries a pencil: tapping it again opens its editor
    const edit = on && b.id.startsWith(CUSTOM_LAYER);
    return `<button class="bk${on ? ' on' : ''}${edit ? ' ed' : ''}" data-b="${esc(b.id)}" aria-pressed="${on}"${edit ? ` aria-label="Edit layer ${esc(b.label)}"` : ''}${b.id === 'returns' && ui.view === 'sends' ? ' disabled' : ''}><span>${esc(b.label)}</span>${edit ? IC.edit : ''}</button>`;
  };
  const html = `
    <div class="banks">${layers.map(layerButton).join('')}<button class="bk add" data-b="+">${IC.plus}<span>Layer</span></button></div>
    <div class="nav" aria-label="Channel navigator"><div class="navvp"></div></div>
    <div class="sendsel"><span class="lbl">Sends on faders</span>${returns.map(sendButton(returns.length > 3)).join('')}</div>`;
  if (!force && html === bankHtml) return;
  bankHtml = html;
  bank.innerHTML = html;
  bank.querySelectorAll<HTMLButtonElement>('[data-b]').forEach(b => b.addEventListener('click', () => {
    const id = b.dataset.b ?? 'tracks';
    if (id === '+') { openLayerSheet(null); return; }
    if (id.startsWith(CUSTOM_LAYER) && ui.layer === id && ui.view !== 'track') { openLayerSheet(id.slice(CUSTOM_LAYER.length)); return; }
    ui.layer = id;
    ui.scroll = 0;
    leaveDetail();
    if (id === WRITE_LAYER && ui.view === 'sends') ui.view = 'mixer'; // the Automation layer shows parameters, not sends
    requestRebuild(true);
    buildBank();
  }));
  bank.querySelectorAll<HTMLButtonElement>('[data-s]').forEach(b => b.addEventListener('click', () => {
    const i = Number(b.dataset.s);
    leaveDetail();
    if (ui.view === 'sends' && ui.send === i) ui.view = 'mixer';
    else {
      ui.view = 'sends'; ui.send = i; ui.sendRet = store.layout.returns[i] ?? '';
      if (ui.layer === 'returns' || ui.layer === WRITE_LAYER) ui.layer = 'tracks';
      toast(`Faders now control the send to ${store.tracks[store.layout.returns[i]]?.name ?? 'the return'}`);
    }
    requestRebuild(true);
    buildBank();
  }));
  attachNav(bank.querySelector('.nav') as HTMLElement);
  buildNav();
}

/** Scrolls the lane so a track selected in Live is on screen (not under a finger, not in the track view). */
export function revealTrack(tid: string): void {
  if (!rail || ui.view === 'track' || activeDrags() > 0) return;
  const node = rail.querySelector<HTMLElement>(`.strip[data-id="${CSS.escape(tid)}"]`);
  if (!node) return;
  const left = node.getBoundingClientRect().left - rail.getBoundingClientRect().left;
  const width = node.offsetWidth, view = lane.clientWidth;
  if (left >= ui.scroll && left + width <= ui.scroll + view) return;
  ui.scroll = left < ui.scroll ? left - width : left + 2 * width - view;
  clampScroll();
  applyScroll();
}

// ------------------------------------------------------------------ per frame
export function drawMixer(): void {
  if (pending && activeDrags() === 0) requestRebuild(true);
  const s = store.song;
  const writing = Boolean(s.is_playing && s.record_mode && s.session_automation_record);
  for (const r of strips) drawStrip(r, writing);
  if (ui.view === 'track') drawTrackView();
  else if (ui.layer === WRITE_LAYER && !rail) drawWriteLayer();
}

window.addEventListener('resize', () => { requestRebuild(true); buildBank(true); });
window.addEventListener(PREFS_EVENT, () => { requestRebuild(true); buildBank(true); });
lane.addEventListener('wheel', e => {
  const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.shiftKey ? e.deltaY : 0;
  if (!d || !rail) return;
  e.preventDefault();
  ui.scroll += d; clampScroll(); applyScroll();
}, { passive: false });
