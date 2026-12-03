// Track workspace: the track's strip, a list with Automation and the track's devices, and one panel on the right that
// shows either the Automation faders (parameters pinned from any device, ridden together) or the chosen device's page.
// Automated and pinned parameters of every track also form the Automation layer.
import { IC } from '../icons.ts';
import { send } from '../net.ts';
import { el, esc } from '../format.ts';
import { store } from '../store.ts';
import type { Track } from '../protocol.ts';
import { ui } from './state.ts';
import { makeStrip, selectedDevice } from './strip.ts';
import type { StripRef } from './strip.ts';
import { openReturnSheet, toast } from './panels.ts';
import { buildDevicePanel, devicePanelSignature, drawDevicePanel } from './devicepage.ts';
import { drawParamFaders, makeParamFader } from './paramfaders.ts';
import type { ParamFaderRef } from './paramfaders.ts';
import { drawStatus, makeStatus } from './writing.ts';
import { deviceOn, toggleDevice } from '../press.ts';

export interface WorkspaceHooks {
  openDevice: (did: string) => void;
  openWindow: (did: string) => void;
  showAutomation: () => void;
  closeTrack: () => void;
  rebuild: () => void;
  /** The workspace strip's name: a double tap closes the track view. */
  nameBand: (nm: HTMLElement, tid: string) => void;
}

let faders: ParamFaderRef[] = [];
let rows: { did: string; el: HTMLElement }[] = [];
let autoRow: HTMLElement | null = null;
let status: HTMLElement | null = null;

const KIND_LABEL: Record<string, string> = { audio: 'Audio track', midi: 'MIDI track', group: 'Group', return: 'Return', master: 'Main' };
const devKind = (k: string) => (k === 'plugin' ? 'Plugin' : k === 'rack' ? 'Rack' : 'Live device');

export function trackViewSignature(): string {
  const t = store.tracks[ui.sel ?? ''];
  if (!t) return 'none';
  return [ui.dev ?? 'auto', t.params.map(p => p.id + (p.pin ? 'p' : '')).join(','), ui.picker, ui.pickerDev,
    ui.pickerDev ? store.dparams.get(ui.pickerDev)?.length ?? -1 : '', store.recent.map(r => r.id).join(','),
    ui.dev ? devicePanelSignature() : ''].join('|');
}

export function buildTrackView(strips: StripRef[], hooks: WorkspaceHooks): HTMLElement | null {
  faders = []; rows = []; autoRow = null; status = null;
  const t = store.tracks[ui.sel ?? ''];
  if (!t) { ui.view = ui.prevView; return null; }
  if (ui.dev && !t.devices.some(d => d.id === ui.dev)) ui.dev = null;
  const tv = el('div', 'tv');

  const hd = el('div', 'tvh');
  const back = el('button', 'tb tw', `${IC.back}<span>Mixer</span>`);
  back.addEventListener('click', hooks.closeTrack);
  status = makeStatus();
  hd.append(back, el('div', 'tvt', `<i style="background:${t.color}"></i><b>${esc(t.name)}</b><span>${KIND_LABEL[t.kind]}</span>`));
  if (t.kind === 'return') {
    const edit = el('button', 'tb tw', `${IC.edit}<span>Rename or delete</span>`);
    edit.addEventListener('click', () => openReturnSheet(t.id));
    hd.appendChild(edit);
  }
  hd.appendChild(status);
  tv.appendChild(hd);

  const c1 = el('div', 'tvc');
  const sr = makeStrip(t, 'track', { openTrack: () => {}, openDevice: hooks.openDevice, openWindow: hooks.openWindow, nameBand: hooks.nameBand });
  strips.push(sr);
  c1.appendChild(sr.el);
  tv.appendChild(c1);

  // the list: Automation first, then every device on the track
  const c2 = el('div', 'tvd');
  const list = el('div', 'dvl scroll');
  const shown = t.params.length;
  autoRow = el('button', 'dv auto', `<span class="pw">${IC.faders}</span><span class="dn"><b>Automation</b><small>Pinned, automated</small></span><span class="cnt">${shown}</span>`);
  autoRow.addEventListener('click', hooks.showAutomation);
  list.appendChild(autoRow);
  list.appendChild(el('div', 'dvsep'));
  for (const d of t.devices) {
    const row = el('div', 'dv');
    const pw = el('button', 'pw', IC.power);
    pw.setAttribute('aria-label', `Turn ${d.name} on or off`);
    pw.addEventListener('click', () => toggleDevice(d.id)); // on click: the device list scrolls
    const nb = el('button', 'dn', `<b>${esc(d.name)}</b><small>${devKind(d.k)}</small>`);
    nb.addEventListener('click', () => hooks.openDevice(d.id));
    row.append(pw, nb);
    list.appendChild(row);
    rows.push({ did: d.id, el: row });
  }
  if (!t.devices.length) list.appendChild(el('p', 'hint', 'No devices on this track.'));
  c2.appendChild(list);
  tv.appendChild(c2);

  // the panel
  const c3 = el('div', 'tvp');
  if (ui.dev) c3.appendChild(buildDevicePanel(t, { openWindow: hooks.openWindow, rebuild: hooks.rebuild }));
  else automationPanel(t, c3, hooks);
  tv.appendChild(c3);
  return tv;
}

function automationPanel(t: Track, c3: HTMLElement, hooks: WorkspaceHooks): void {
  const ph = el('div', 'tvph', `<div><b>Automation on ${esc(t.name)}</b><span>Ride several at once; each writes while touched. All tracks together are in the Automation layer.</span></div>`);
  const add = el('button', `bk${ui.picker ? ' on' : ' ic'}`, ui.picker ? 'Done' : `${IC.plus}<span>Parameter</span>`);
  add.addEventListener('click', () => { ui.picker = !ui.picker; ui.pickerDev = null; hooks.rebuild(); });
  ph.appendChild(add);
  c3.appendChild(ph);
  c3.appendChild(recentBar());
  if (ui.picker) c3.appendChild(picker(t, hooks));
  else if (t.params.length) {
    const row = el('div', 'prow');
    for (const p of t.params) row.appendChild(makeParamFader(p, faders));
    c3.appendChild(row);
  } else {
    c3.appendChild(el('p', 'hint', 'Nothing pinned on this track yet. Open a device on the left and tap the pin on a control, tap one under Recently touched, or add one with + Parameter.'));
  }
}

/** Parameters touched lately, on the tablet or with the mouse in Live; tap to pin. */
function recentBar(): HTMLElement {
  const bar = el('div', 'rcb');
  bar.appendChild(el('span', 'rcl', 'Recently touched'));
  const chips = el('div', 'rcc');
  if (!store.recent.length) chips.appendChild(el('span', 'rce', 'Touch a device parameter here or in Live and it shows up here.'));
  for (const r of store.recent) {
    const isPinned = Boolean(store.tracks[r.track]?.params.find(p => p.id === r.id)?.pin);
    const b = el('button', `rc${isPinned ? ' on' : ''}`, `${IC.pin}<span><small>${esc(r.trackName)} · ${esc(r.devName)}</small>${esc(r.name)}</span>`);
    b.setAttribute('aria-pressed', String(isPinned));
    b.addEventListener('click', () => {
      send({ t: 'pin', id: r.id, on: !isPinned });
      toast(isPinned ? `Unpinned ${r.devName}: ${r.name}` : `Pinned ${r.devName}: ${r.name} on ${r.trackName}`);
    });
    chips.appendChild(b);
  }
  bar.appendChild(chips);
  return bar;
}

function picker(t: Track, hooks: WorkspaceHooks): HTMLElement {
  const w = el('div', 'pick scroll');
  if (!t.devices.length) { w.appendChild(el('p', 'hint', 'This track has no devices.')); return w; }
  const devs = el('div', 'pl');
  for (const d of t.devices) {
    const b = el('button', ui.pickerDev === d.id ? 'on' : '', esc(d.name));
    b.addEventListener('click', () => {
      ui.pickerDev = d.id;
      if (!store.dparams.has(d.id)) send({ t: 'dparams', id: d.id });
      hooks.rebuild();
    });
    devs.appendChild(b);
  }
  w.append(el('h5', '', 'Device'), devs);
  if (ui.pickerDev) {
    const list = store.dparams.get(ui.pickerDev);
    const dev = t.devices.find(d => d.id === ui.pickerDev);
    w.appendChild(el('h5', '', `${esc(dev?.name ?? '')} parameters`));
    if (!list) w.appendChild(el('p', 'hint', 'Loading parameters…'));
    else {
      const pl = el('div', 'pl');
      for (const item of list) {
        const shown = t.params.find(p => p.id === item.id);
        const b = el('button', shown ? 'on' : '', esc(item.name));
        b.addEventListener('click', () => {
          if (shown && !shown.pin) { toast(`${item.name} has automation, so it stays on the tablet.`); return; }
          send({ t: 'pin', id: item.id, on: !shown });
        });
        pl.appendChild(b);
      }
      w.appendChild(pl);
    }
  }
  return w;
}

export function drawTrackView(): void {
  if (status) drawStatus(status);
  drawParamFaders(faders);
  if (ui.dev) drawDevicePanel();
  const t = store.tracks[ui.sel ?? ''];
  if (!t) return;
  if (autoRow) {
    const cls = `dv auto${ui.dev ? '' : ' sel'}`;
    if (autoRow.className !== cls) { autoRow.className = cls; autoRow.setAttribute('aria-pressed', String(!ui.dev)); }
  }
  for (const row of rows) {
    const d = t.devices.find(x => x.id === row.did);
    if (!d) continue;
    const on = deviceOn(d.id, d.on);
    const cls = `dv ${on ? 'on' : 'off'}${ui.dev === d.id ? ' sel' : ''}${selectedDevice === d.id && ui.dev !== d.id ? ' live' : ''}`;
    if (row.el.className !== cls) { row.el.className = cls; row.el.firstElementChild?.setAttribute('aria-pressed', String(on)); }
  }
}
