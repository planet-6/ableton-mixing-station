// Write set layer: pinned parameters from every track and device side by side, colored by track, so one pass can
// write several of them at once. Named sets narrow it to a group (stored in the Live set by names).
import { IC } from '../icons.ts';
import { send } from '../net.ts';
import { el, esc } from '../format.ts';
import { store } from '../store.ts';
import type { ShownParam, Track, WriteSet } from '../protocol.ts';
import { ui } from './state.ts';
import { openSheet, toast } from './panels.ts';
import { drawParamFaders, makeParamFader } from './paramfaders.ts';
import type { ParamFaderRef } from './paramfaders.ts';
import { drawStatus, makeStatus } from './writing.ts';

const MAX_SETS = 16; // the bridge stores at most this many in the set
let faders: ParamFaderRef[] = [];
let status: HTMLElement | null = null;

type Item = { t: Track; p: ShownParam };

/** Every pinned parameter, in Live's track order. */
function allPinned(): Item[] {
  const L = store.layout;
  const out: Item[] = [];
  for (const id of [...L.tracks, ...L.returns, L.master]) {
    const t = store.tracks[id];
    if (t) for (const p of t.params) if (p.pin) out.push({ t, p });
  }
  return out;
}
const key = (i: Item): [string, string, string] => [i.t.name, i.p.devName, i.p.name];
const same = (a: [string, string, string], b: [string, string, string]) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

function shownItems(): { items: Item[]; missing: number } {
  const all = allPinned();
  const set = store.sets.find(s => s.name === ui.writeSet);
  if (!set) { ui.writeSet = ''; return { items: all, missing: 0 }; }
  const items = all.filter(i => set.items.some(k => same(k, key(i))));
  return { items, missing: set.items.length - items.length };
}

export function writeLayerSignature(): string {
  return [ui.writeSet, store.sets.map(s => s.name + s.items.length).join(','), allPinned().map(i => i.p.id).join(',')].join('|');
}

export function buildWriteLayer(rebuild: () => void): HTMLElement {
  faders = [];
  const wl = el('div', 'wl');
  const hd = el('div', 'wlh');
  const tabs = el('div', 'secs');
  const tab = (name: string, label: string) => {
    const on = ui.writeSet === name;
    const b = el('button', `bk${on ? ' on' : ''}${on && name ? ' ed' : ''}`, `<span>${esc(label)}</span>${on && name ? IC.edit : ''}`);
    b.setAttribute('aria-pressed', String(on));
    if (on && name) b.setAttribute('aria-label', `Edit set ${label}`);
    b.addEventListener('click', () => {
      if (on && name) { openSetSheet(name); return; }
      ui.writeSet = name; rebuild();
    });
    tabs.appendChild(b);
  };
  tab('', 'All pinned');
  for (const s of store.sets) tab(s.name, s.name);
  const add = el('button', 'bk add', `${IC.plus}<span>Set</span>`);
  add.addEventListener('click', () => openSetSheet(null));
  tabs.appendChild(add);
  status = makeStatus();
  hd.append(el('b', '', 'Write set'), tabs, status);
  wl.appendChild(hd);

  const { items, missing } = shownItems();
  if (!items.length) {
    wl.appendChild(el('div', 'empty-lane', ui.writeSet
      ? 'None of this set’s parameters are pinned right now. Pin them on a device page, or edit the set.'
      : 'Nothing pinned yet. Open a track, pick a device and tap the pin on a control. Every pinned parameter shows up here, from all tracks.'));
    return wl;
  }
  const row = el('div', 'prow wrow');
  for (const i of items) row.appendChild(makeParamFader(i.p, faders, i.t));
  wl.appendChild(row);
  if (missing) wl.appendChild(el('p', 'tvnote', `${missing} ${missing === 1 ? 'parameter of this set is' : 'parameters of this set are'} not pinned right now.`));
  return wl;
}

export function drawWriteLayer(): void {
  if (status) drawStatus(status);
  drawParamFaders(faders);
}

function openSetSheet(existing: string | null): void {
  const set: WriteSet = existing ? structuredClone(store.sets.find(s => s.name === existing) ?? { name: existing, items: [] })
    : { name: `Set ${store.sets.length + 1}`, items: [] };
  const { sheet, close } = openSheet(`<input aria-label="Set name" maxlength="24" value="${esc(set.name)}">`);
  sheet.insertAdjacentHTML('beforeend', '<p class="err" role="alert" hidden></p><p class="note">Choose pinned parameters for this set.</p><div class="pl scroll"></div><div class="acts"></div>');
  const input = sheet.querySelector('input') as HTMLInputElement;
  input.addEventListener('pointerdown', e => e.stopPropagation());
  const err = sheet.querySelector('.err') as HTMLElement;
  const fail = (text: string) => { err.textContent = text; err.hidden = false; };
  input.addEventListener('input', () => { err.hidden = true; });
  const pl = sheet.querySelector('.pl') as HTMLElement;
  const chosen = allPinned().map(i => ({ i, on: set.items.some(k => same(k, key(i))) }));
  if (!chosen.length) pl.appendChild(el('p', 'hint', 'Pin parameters on device pages first.'));
  for (const c of chosen) {
    const b = el('button', c.on ? 'on' : '', `<i style="--c:${c.i.t.color}"></i>${esc(c.i.t.name)} · ${esc(c.i.p.devName)}: ${esc(c.i.p.name)}`);
    b.setAttribute('aria-pressed', String(c.on));
    b.addEventListener('click', () => { c.on = !c.on; b.classList.toggle('on', c.on); b.setAttribute('aria-pressed', String(c.on)); err.hidden = true; });
    pl.appendChild(b);
  }
  const acts = sheet.querySelector('.acts') as HTMLElement;
  if (existing) {
    const del = el('button', 'bk', 'Delete set');
    del.addEventListener('click', () => {
      send({ t: 'sets', sets: store.sets.filter(s => s.name !== existing) });
      ui.writeSet = '';
      toast(`Deleted set ${existing}`);
      close();
    });
    acts.appendChild(del);
  }
  const save = el('button', 'bk on', 'Save set');
  save.addEventListener('click', () => {
    const name = input.value.trim() || set.name;
    if (store.sets.some(s => s.name.toLowerCase() === name.toLowerCase() && s.name !== existing)) { fail(`A set called ${name} already exists. Choose another name.`); return; }
    const items = chosen.filter(c => c.on).map(c => key(c.i));
    if (!items.length) { fail('Choose at least one parameter for this set.'); return; }
    if (!existing && store.sets.length >= MAX_SETS) { fail(`A Live set holds up to ${MAX_SETS} write sets. Delete one first.`); return; }
    // keep items of this set that are not pinned right now, so unpinning for a moment does not lose them
    const kept = existing ? set.items.filter(k => !allPinned().some(i => same(k, key(i)))) : [];
    const next = store.sets.map(s => (s.name === existing ? { name, items: [...items, ...kept] } : s));
    if (!existing) next.push({ name, items });
    send({ t: 'sets', sets: next });
    ui.writeSet = name;
    toast(`Saved set ${name} in the Live set`);
    close();
  });
  acts.appendChild(save);
}
