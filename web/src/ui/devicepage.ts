// Device panel: one frame for every device, like a mixing desk's channel screen. On top power, name and sections; then
// the family's graph (viz.ts), the main controls as cells (knob, switch or choice) and, always on the right, the
// In · Out · Mix faders. The family and the order come from profiles.ts. Every control can be pinned to the track's
// automation.
import { ARC, IC } from '../icons.ts';
import { attachDrag } from '../drag.ts';
import { send } from '../net.ts';
import { el, esc, norm, pretty } from '../format.ts';
import { displayValue, param, store } from '../store.ts';
import type { DeviceParam, Track } from '../protocol.ts';
import { ui } from './state.ts';
import { ariaSlider, ariaValue, makeFz, placeCap } from './strip.ts';
import type { Fz } from './strip.ts';
import { openSheet, toast } from './panels.ts';
import { familyOf, pageModel } from '../devices/profiles.ts';
import { buildViz } from './viz.ts';
import { deviceOn, onPress, toggleDevice } from '../press.ts';
import { armed, writingParam } from './writing.ts';

export interface PanelHooks {
  openWindow: (did: string) => void;
  rebuild: () => void;
}

interface Cell { pid: string; el: HTMLElement; a: SVGPathElement | null; p: SVGLineElement | null; val: HTMLElement; led: HTMLElement; re: HTMLButtonElement; pin: HTMLButtonElement; sw: boolean; last: string }
let cells: Cell[] = [];
let power: { did: string; el: HTMLButtonElement } | null = null;
let vizDraw: (() => void) | null = null;
let panelTrack = '';
interface IoRef { pid: string; fz: Fz; col: HTMLElement; val: HTMLElement; led: HTMLElement; re: HTMLButtonElement; pin: HTMLButtonElement; last: string }
let ios: IoRef[] = [];

const KNOB_DRAG_PX = 220;   // finger travel for a knob's full range
const STEP_PX = 28;         // finger travel per step of a choice

export function devicePanelSignature(): string {
  const d = store.devs.get(ui.dev ?? '');
  return [ui.dev, ui.section, d ? d.name + d.params.map(p => p.id).join(',') : 'loading'].join('|');
}

const kindLabel = (k: string) => (k === 'plugin' ? 'plugin' : k === 'rack' ? 'rack' : 'Live device');
const onOff = (p: DeviceParam) => !p.items || p.items.every(i => /^(on|off)$/i.test(i));
const isSwitch = (p: DeviceParam) => p.q && (p.items ? p.items.length === 2 : p.max - p.min === 1);
const pinned = (pid: string) => Boolean(store.tracks[panelTrack]?.params.find(x => x.id === pid)?.pin);

/** One whole gesture (one undo step, one history entry) that sets a parameter. */
function setGesture(pid: string, v: number): void {
  send({ t: 'touch', id: pid });
  send({ t: 'move', id: pid, v });
  send({ t: 'release', id: pid });
}

export function buildDevicePanel(t: Track, hooks: PanelHooks): HTMLElement {
  cells = []; ios = []; power = null; vizDraw = null; panelTrack = t.id;
  const body = el('div', 'dpb');
  const dev = t.devices.find(d => d.id === ui.dev);
  if (!dev) { body.appendChild(el('p', 'hint', 'This device is no longer on the track. Pick another one on the left.')); return body; }
  const page = store.devs.get(dev.id);
  const model = page ? pageModel(page) : null;
  if (model && !model.sections.some(s => s.key === ui.section)) ui.section = model.first;

  // device bar: power, name with family and type, sections, the window on the computer
  const bar = el('div', 'dpbar');
  const pw = el('button', 'pw', IC.power);
  pw.setAttribute('aria-label', `Turn ${dev.name} on or off`);
  onPress(pw, () => toggleDevice(dev.id));
  power = { did: dev.id, el: pw };
  const type = model?.type ?? '';
  const fam = page ? familyOf(page).label : '';
  const what = type && type !== dev.name ? type : kindLabel(dev.k);
  bar.append(pw, el('div', 'dpn', `<b>${esc(dev.name)}</b><small>${fam ? `${esc(fam)} · ` : ''}${esc(what)}</small>`));
  const secs = el('div', 'secs');
  for (const s of (model?.sections.length ?? 0) > 1 ? model?.sections ?? [] : []) {
    const on = s.key === ui.section;
    const b = el('button', `bk${on ? ' on' : ''}`, esc(s.label));
    b.setAttribute('aria-pressed', String(on));
    b.addEventListener('click', () => { ui.section = s.key; hooks.rebuild(); });
    secs.appendChild(b);
  }
  bar.appendChild(secs);
  const win = el('button', 'bk ic', `${IC.window}<span>${dev.k === 'plugin' ? 'Plugin window' : 'Show in Live'}</span>`);
  win.addEventListener('click', () => hooks.openWindow(dev.id));
  bar.appendChild(win);
  body.appendChild(bar);

  if (!page || !model) { body.appendChild(el('p', 'hint', 'Loading parameters from Live…')); return body; }
  if (!page.params.length) {
    if (familyOf(page).id === 'meter') {
      // a meter has nothing to set, and Live sends no readings from plugins: its window is the place to look
      body.appendChild(el('div', 'dpempty', `<b>${esc(dev.name)} is a meter.</b><p>Live sends no readings from plugins to the tablet, so it shows only in its own window. Tap <b>Plugin window</b> to open it on the computer.</p>`));
    } else body.appendChild(configureGuide(dev.name, familyOf(page).configure, familyOf(page).label));
    return body;
  }

  const area = el('div', 'dpm');
  const left = el('div', 'dpl');
  const section = model.sections.find(s => s.key === ui.section) ?? model.sections[0];
  const main = model.sections.find(s => s.key === 'main')?.params ?? [];
  const viz = buildViz(page, model, { rebuild: hooks.rebuild }, main);
  // a fader console is its own main section; its other sections are plain cells
  const showViz = viz && (!viz.full || section?.key === 'main');
  if (viz && showViz) { left.appendChild(viz.el); vizDraw = viz.draw; if (viz.full) viz.el.classList.add('full'); }
  if (!(viz?.full && section?.key === 'main')) {
    const grid = el('div', `pgrid scroll${showViz ? '' : ' tall'}`);
    for (const p of section?.params ?? []) grid.appendChild(cell(p, model.label(p), dev.name));
    left.appendChild(grid);
  }
  area.appendChild(left);
  if (model.io.in || model.io.out || model.io.mix) area.appendChild(ioColumn(model.io, dev.name));
  body.appendChild(area);
  return body;
}

/** A plugin that shares nothing yet: what to do in Live, and which controls its kind of plugin wants on the tablet. */
function configureGuide(name: string, picks: string[] | undefined, family: string): HTMLElement {
  const box = el('div', 'dpempty', `<b>${esc(name)} shares no parameters with Live yet.</b>
    <ol>
      <li>Open the plugin in Live and click <b>Configure</b> in its device title bar.</li>
      <li>On the plugin window, touch each control you want here (up to 128). They show up on the tablet right away.</li>
      <li>Click Configure again to finish. Live keeps the choice in this set; save the device as a Live preset to have it in other sets too.</li>
    </ol>`);
  if (picks?.length) {
    box.appendChild(el('p', 'cfgh', `Good picks for a ${esc(family.toLowerCase())}:`));
    const list = el('div', 'cfgl');
    for (const p of picks) list.appendChild(el('span', '', esc(p)));
    box.appendChild(list);
  }
  return box;
}

// ------------------------------------------------------------------ In · Out · Mix
/** The column every page has in the same place: input, output and mix as faders. What a device lacks stays
 *  as an empty slot, so the other two never move. */
function ioColumn(io: { in?: DeviceParam; out?: DeviceParam; mix?: DeviceParam }, devName: string): HTMLElement {
  const box = el('div', 'dio');
  const slots: [string, DeviceParam | undefined][] = [['In', io.in], ['Out', io.out], ['Mix', io.mix]];
  for (const [name, p] of slots) {
    const col = el('div', `iof${p ? '' : ' off'}`);
    col.appendChild(el('div', 'ion', name));
    const fz = makeFz(false, 'none');
    col.appendChild(fz.zone);
    const val = el('div', 'iov', p ? '' : '–');
    col.appendChild(val);
    box.appendChild(col);
    if (!p) { fz.cap.hidden = true; continue; }
    const pname = p.name;
    ariaSlider(fz.zone, `${name}: ${pname}`, true);
    attachDrag(fz.zone, { axis: 'y', len: () => fz.travel, centerEl: fz.trk, capEl: fz.cap, paramId: () => p.id, doubleTapDefault: true });
    col.title = pname;
    const foot = el('div', 'iob');
    const pin = el('button', 'cpin', IC.pin) as HTMLButtonElement;
    pin.setAttribute('aria-label', `Pin ${devName}: ${pname} to the track's automation`);
    pin.addEventListener('click', () => {
      const on = !pinned(p.id);
      send({ t: 'pin', id: p.id, on });
      toast(on ? `Pinned ${devName}: ${pname}. It is in the track’s Automation and the Automation layer.` : `Unpinned ${devName}: ${pname}`);
    });
    const re = el('button', 'cre', IC.reenable) as HTMLButtonElement;
    re.setAttribute('aria-label', `Re-enable automation of ${pname}`);
    re.hidden = true;
    re.addEventListener('click', () => send({ t: 'reenable', id: p.id }));
    const led = el('i', 'led');
    foot.append(pin, led, re);
    col.appendChild(foot);
    ios.push({ pid: p.id, fz, col, val, led, re, pin, last: '' });
  }
  return box;
}

// ------------------------------------------------------------------ cells
/** Corner buttons every cell has: pin to the track's automation (left), re-enable overridden automation (right). */
function corners(c: HTMLElement, p: DeviceParam, name: string, devName: string): { pin: HTMLButtonElement; re: HTMLButtonElement } {
  const pin = el('button', 'cpin', IC.pin);
  pin.setAttribute('aria-label', `Pin ${devName}: ${name} to the track's automation`);
  pin.addEventListener('pointerdown', e => e.stopPropagation());
  pin.addEventListener('click', e => {
    e.stopPropagation();
    const on = !pinned(p.id);
    send({ t: 'pin', id: p.id, on });
    toast(on ? `Pinned ${devName}: ${name}. It is in the track’s Automation and the Automation layer.` : `Unpinned ${devName}: ${name}`);
  });
  const re = el('button', 'cre', IC.reenable);
  re.setAttribute('aria-label', `Re-enable automation of ${name}`);
  re.hidden = true;
  re.addEventListener('pointerdown', e => e.stopPropagation());
  re.addEventListener('click', e => { e.stopPropagation(); send({ t: 'reenable', id: p.id }); });
  c.append(pin, re);
  return { pin, re };
}

function cell(p: DeviceParam, name: string, devName: string): HTMLElement {
  const led = el('i', 'led');
  if (isSwitch(p)) {
    const b = el('div', 'pcell sw', `<span class="pn">${esc(name)}</span><button class="pv" aria-label="${esc(name)}"></button>`);
    b.appendChild(led);
    const { pin, re } = corners(b, p, name, devName);
    (b.querySelector('.pv') as HTMLElement).addEventListener('click', () => {
      const cur = param(p.id);
      if (cur) setGesture(p.id, cur.v > cur.min ? cur.min : cur.max);
    });
    cells.push({ pid: p.id, el: b, a: null, p: null, val: b.querySelector('.pv') as HTMLElement, led, re, pin, sw: onOff(p), last: '' });
    return b;
  }
  if (p.q) {
    // a choice: drag to step through, tap for the list
    const c = el('div', 'pcell ch', `<span class="pn">${esc(name)}</span><b class="pv"></b><span class="pch">${IC.fwd}</span>`);
    c.appendChild(led);
    const { pin, re } = corners(c, p, name, devName);
    ariaSlider(c, name, true);
    const steps = Math.max(1, p.max - p.min);
    attachDrag(c, { axis: 'y', len: () => Math.min(480, Math.max(120, steps * STEP_PX)), centerEl: c, paramId: () => p.id });
    let down = { x: 0, y: 0 };
    c.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY }; });
    c.addEventListener('click', e => {
      if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6 || !p.items?.length) return;
      openChoice(p, name);
    });
    cells.push({ pid: p.id, el: c, a: null, p: null, val: c.querySelector('.pv') as HTMLElement, led, re, pin, sw: false, last: '' });
    return c;
  }
  const k = el('div', 'pcell kn', `<span class="pn">${esc(name)}</span><svg viewBox="0 0 36 36"><path class="kt" d="${ARC}"/><path class="ka" d="${ARC}" pathLength="100" stroke-dasharray="0 100"/><line class="kp" x1="18" y1="18" x2="18" y2="7"/></svg><b class="pv"></b>`);
  k.appendChild(led);
  const { pin, re } = corners(k, p, name, devName);
  ariaSlider(k, name, true);
  attachDrag(k, { axis: 'y', len: () => KNOB_DRAG_PX, centerEl: k, paramId: () => p.id, doubleTapDefault: true });
  cells.push({ pid: p.id, el: k, a: k.querySelector('.ka') as SVGPathElement, p: k.querySelector('.kp') as SVGLineElement,
    val: k.querySelector('.pv') as HTMLElement, led, re, pin, sw: false, last: '' });
  return k;
}

function openChoice(p: DeviceParam, name: string): void {
  const { sheet, close } = openSheet(esc(name));
  const list = el('div', 'pl');
  const cur = param(p.id);
  (p.items ?? []).forEach((item, i) => {
    const on = cur ? Math.round(cur.v - cur.min) === i : false;
    const b = el('button', on ? 'on' : '', esc(item));
    b.setAttribute('aria-pressed', String(on));
    b.addEventListener('click', () => { setGesture(p.id, p.min + i); close(); });
    list.appendChild(b);
  });
  sheet.appendChild(list);
}

// ------------------------------------------------------------------ per frame
export function drawDevicePanel(): void {
  const arm = armed();
  for (const c of cells) {
    const p = param(c.pid);
    if (!p) continue;
    const n = norm(p, displayValue(p));
    const w = writingParam(p.id);
    const pin = pinned(p.id);
    const key = `${n.toFixed(4)}|${p.s}|${p.a}|${w}|${arm}|${pin}`;
    if (key === c.last) continue;
    c.last = key;
    c.val.textContent = pretty(p.s);
    c.led.className = `led a${p.a}`;
    c.re.hidden = p.a !== 2;
    c.led.hidden = p.a === 2;
    c.pin.classList.toggle('on', pin);
    c.pin.setAttribute('aria-pressed', String(pin));
    if (c.a && c.p) {
      c.a.setAttribute('stroke-dasharray', `${(n * 100).toFixed(1)} 100`);
      c.p.setAttribute('transform', `rotate(${-135 + n * 270} 18 18)`);
    }
    if (c.sw) {
      const on = p.v > p.min;
      c.el.classList.toggle('on', on);
      c.val.setAttribute('aria-pressed', String(on));
    }
    if (c.el.getAttribute('role') === 'slider') ariaValue(c.el, n, pretty(p.s));
    c.el.classList.toggle('w', w);
    c.el.classList.toggle('armed', arm && !w);
  }
  for (const r of ios) {
    const p = param(r.pid);
    if (!p) continue;
    placeCap(r.fz, norm(p, displayValue(p)));
    const w = writingParam(p.id);
    const pin = pinned(p.id);
    const key = `${p.s}|${p.a}|${w}|${arm}|${pin}`;
    if (key === r.last) continue;
    r.last = key;
    r.val.textContent = pretty(p.s);
    ariaValue(r.fz.zone, norm(p, p.v), pretty(p.s));
    r.led.className = `led a${p.a}`;
    r.led.hidden = p.a === 0 || p.a === 2;
    r.re.hidden = p.a !== 2;
    r.pin.classList.toggle('on', pin);
    r.pin.setAttribute('aria-pressed', String(pin));
    r.fz.cap.className = w ? 'cap w' : 'cap';
    r.col.classList.toggle('w', w);
    r.col.classList.toggle('armed', arm && !w);
  }
  const t = store.tracks[panelTrack];
  if (t && power) {
    const d = t.devices.find(x => x.id === power?.did);
    const on = Boolean(d) && deviceOn(power.did, d?.on);
    if (power.el.classList.contains('on') !== on) { power.el.classList.toggle('on', on); power.el.setAttribute('aria-pressed', String(on)); }
  }
  // a graph that trips over an odd value text must not stop the whole screen from drawing
  try { vizDraw?.(); } catch (err) { console.error('[viz]', err); vizDraw = null; }
}
