// Overlays: value bubbles above fingers, toasts, the offline notice, the history drawer, the layer editor and settings.
import { IC } from '../icons.ts';
import { forEachGrab, setBubble } from '../drag.ts';
import { latency, send, setPingFast } from '../net.ts';
import { el, esc, pretty, sendLetter } from '../format.ts';
import { param, store } from '../store.ts';
import { DENSITIES, prefs, savePrefs, SEND_KNOBS, SLOT_ROWS } from '../prefs.ts';
import type { HistoryEntry, Layer, LatencyStats } from '../protocol.ts';
import { MAX_RETURNS } from '../protocol.ts';
import { CUSTOM_LAYER, ui } from './state.ts';

const app = document.getElementById('app') as HTMLElement;

// ------------------------------------------------------------------ value bubbles
const bubbles = new Map<number, HTMLElement>();
setBubble((pid, x, y, text, fine) => {
  let b = bubbles.get(pid);
  if (!b) { b = el('div', 'bub', '<b></b><small></small>'); app.appendChild(b); bubbles.set(pid, b); }
  const r = app.getBoundingClientRect();
  b.style.left = `${Math.max(60, Math.min(r.width - 60, x - r.left))}px`;
  b.style.top = `${Math.max(64, y - r.top - 52)}px`;
  (b.firstChild as HTMLElement).textContent = pretty(text);
  (b.lastChild as HTMLElement).textContent = fine;
  b.classList.toggle('fine', fine !== '');
}, pid => { bubbles.get(pid)?.remove(); bubbles.delete(pid); });

export function drawBubbles(writing: boolean): void {
  forEachGrab((pid, id, fine) => {
    const b = bubbles.get(pid), p = param(id);
    if (!b || !p) return;
    (b.firstChild as HTMLElement).textContent = pretty(p.s);
    (b.lastChild as HTMLElement).textContent = fine || (writing ? 'Writing automation' : '');
    b.classList.toggle('fine', fine !== '');
  });
}

// ------------------------------------------------------------------ toast
let toastEl: HTMLElement | null = null;
let toastTimer = 0;
export function toast(text: string): void {
  if (!toastEl) { toastEl = el('div', 'toast'); toastEl.setAttribute('role', 'status'); app.appendChild(toastEl); }
  toastEl.textContent = text;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { if (toastEl) toastEl.hidden = true; }, 2400);
}

// ------------------------------------------------------------------ offline notice
let offEl: HTMLElement | null = null;
export function renderOffline(): void {
  const bridgeDown = store.net !== 'online';
  const liveDown = !bridgeDown && !store.live;
  const down = bridgeDown || liveDown || !store.ready;
  app.classList.toggle('offline', down);
  if (!down) { offEl?.remove(); offEl = null; return; }
  if (!offEl) { offEl = el('div', 'offl'); offEl.setAttribute('role', 'alert'); app.appendChild(offEl); }
  offEl.innerHTML = bridgeDown
    ? '<b>No connection to the bridge</b><p>Controls are locked so nothing is sent while offline. Reconnecting automatically. Check that the bridge is running on the computer and that the USB cable or Wireless debugging is connected.</p>'
    : liveDown
      ? '<b>Live is not connected</b><p>The bridge is running but Live does not answer. Open Live and choose Mixing Station as a Control Surface in Settings, Link, Tempo &amp; MIDI.</p>'
      : '<b>Loading the set</b><p>Reading tracks and devices from Live.</p>';
}

// ------------------------------------------------------------------ history drawer
let drawerEl: HTMLElement | null = null;
let listEl: HTMLElement | null = null;
export function renderDrawer(): void {
  if (!ui.drawer) { drawerEl?.remove(); drawerEl = listEl = null; return; }
  if (!drawerEl || !listEl) {
    drawerEl = el('aside', 'drawer');
    drawerEl.innerHTML = `<div class="drh"><b>Change history</b><button class="tb" aria-label="Close history">${IC.close}</button></div>
      <p>Each move from the tablet is one entry. Tap an entry to put the old value back. Recorded automation is undone with Undo.</p>`;
    drawerEl.querySelector('.drh button')?.addEventListener('click', () => { ui.drawer = false; renderDrawer(); });
    listEl = el('div', 'drl scroll');
    drawerEl.appendChild(listEl);
    app.appendChild(drawerEl);
  }
  const list = listEl;
  const top = list.scrollTop, height = list.scrollHeight;
  list.replaceChildren();
  if (!store.history.length) list.appendChild(el('p', '', 'No changes from the tablet yet. Move a fader and it shows up here.'));
  for (const e of [...store.history].reverse()) list.appendChild(historyRow(e));
  // new entries arrive on top; a scrolled list keeps the entries under the finger in place
  if (top > 0) list.scrollTop = top + (list.scrollHeight - height);
}

function historyRow(e: HistoryEntry): HTMLElement {
  if (e.kind === 'undo') return el('div', 'he note', `<time>${e.time}</time><b>${esc(e.what)} in Live</b><span>${esc(e.nowS)}</span>`);
  const text = `<time>${e.time}</time><b>${esc(e.track)}, ${esc(e.what)}</b><span>${esc(pretty(e.oldS))} → ${esc(pretty(e.nowS))}</span>`;
  if (e.recorded) return el('div', 'he note', `${text}<em>Recorded as automation. Use Undo.</em>`);
  const b = el('button', 'he', text);
  b.addEventListener('click', () => send({ t: 'revert', n: e.n }));
  return b;
}

// ------------------------------------------------------------------ sheets (layer editor, settings)
let sheetEl: HTMLElement | null = null;
export function openSheet(title: string): { sheet: HTMLElement; close: () => void } {
  sheetEl?.remove();
  const sheet = el('div', 'sheet');
  sheetEl = sheet;
  sheet.innerHTML = `<div class="drh">${title}<button class="tb" aria-label="Close">${IC.close}</button></div>`;
  const close = () => { sheet.remove(); if (sheetEl === sheet) sheetEl = null; };
  sheet.querySelector('.drh > button')?.addEventListener('click', close);
  app.appendChild(sheet);
  return { sheet, close };
}

/** Adds a return track (existing null) or renames or deletes one. Delete asks once more inside the sheet. */
export function openReturnSheet(existing: string | null): void {
  const t = existing ? store.tracks[existing] : undefined;
  if (existing && !t) return;
  const count = store.layout.returns.length;
  const letter = sendLetter(t ? store.layout.returns.indexOf(t.id) : count);
  const { sheet, close } = openSheet(`<input aria-label="Return name" maxlength="40" placeholder="${letter}-Reverb" value="${esc(t?.name ?? '')}">`);
  sheet.insertAdjacentHTML('beforeend', `<p class="err" role="alert" hidden></p><p class="note">${t
    ? `Return ${letter}. Deleting it also deletes every track's send ${letter}; Undo in Live brings both back.`
    : `Adds return ${letter} at the end, with a send ${letter} on every track. Empty name: Live names it.`}</p><div class="acts"></div>`);
  const input = sheet.querySelector('input') as HTMLInputElement;
  input.addEventListener('pointerdown', e => e.stopPropagation());
  const err = sheet.querySelector('.err') as HTMLElement;
  const fail = (text: string) => { err.textContent = text; err.hidden = false; };
  const acts = sheet.querySelector('.acts') as HTMLElement;
  if (!t && count >= MAX_RETURNS) { fail(`Live allows ${MAX_RETURNS} return tracks (A to L). Delete one first.`); return; }
  if (t) {
    let armedDelete = false;
    const del = el('button', 'bk', 'Delete return');
    del.addEventListener('click', () => {
      if (!armedDelete) {
        armedDelete = true;
        del.textContent = `Delete ${t.name} and its sends`;
        del.classList.add('danger');
        return;
      }
      send({ t: 'returnDel', id: t.id });
      close();
    });
    acts.appendChild(del);
  }
  const save = el('button', 'bk on', t ? 'Rename' : 'Add return');
  const commit = () => {
    const name = input.value.trim();
    if (t) {
      if (!name) { fail('Type a name for the return.'); return; }
      if (name !== t.name) send({ t: 'returnName', id: t.id, name });
    } else {
      send({ t: 'returnAdd', name });
      toast(`Adding return ${letter}${name ? ` ${name}` : ''}`);
    }
    close();
  };
  save.addEventListener('click', commit);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') commit(); });
  input.addEventListener('input', () => { err.hidden = true; });
  acts.appendChild(save);
  if (!t) input.focus();
}

const BUILT_IN = ['tracks', 'groups', 'returns'];
const MAX_LAYERS = 16; // the bridge stores at most this many in the set

export function openLayerSheet(existing: string | null): void {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const nameProblem = (name: string): string | null => {
    if (BUILT_IN.some(b => same(b, name))) return `${name} is a built-in layer. Choose another name.`;
    if (store.layers.some(l => same(l.name, name) && l.name !== existing)) return `A layer called ${name} already exists. Choose another name.`;
    return null;
  };
  let n = store.layers.length + 1;
  while (nameProblem(`Layer ${n}`)) n++;
  const layer: Layer = existing ? structuredClone(store.layers.find(l => l.name === existing) ?? { name: existing, tracks: [] })
    : { name: `Layer ${n}`, tracks: [] };
  const { sheet, close } = openSheet(`<input aria-label="Layer name" maxlength="24" value="${esc(layer.name)}">`);
  sheet.insertAdjacentHTML('beforeend', '<p class="err" role="alert" hidden></p><div class="pl scroll"></div><div class="acts"></div>');
  const input = sheet.querySelector('input') as HTMLInputElement;
  input.addEventListener('pointerdown', e => e.stopPropagation());
  const err = sheet.querySelector('.err') as HTMLElement;
  const fail = (text: string) => { err.textContent = text; err.hidden = false; };
  input.addEventListener('input', () => { err.hidden = true; });
  const pl = sheet.querySelector('.pl') as HTMLElement;
  const chosen = new Set(layer.tracks);
  for (const id of [...store.layout.tracks, ...store.layout.returns]) {
    const t = store.tracks[id];
    if (!t) continue;
    const b = el('button', chosen.has(t.name) ? 'on' : '', `<i style="--c:${t.color}"></i>${esc(t.name)}`);
    b.setAttribute('aria-pressed', String(chosen.has(t.name)));
    b.addEventListener('click', () => {
      if (chosen.has(t.name)) chosen.delete(t.name); else chosen.add(t.name);
      b.classList.toggle('on', chosen.has(t.name));
      b.setAttribute('aria-pressed', String(chosen.has(t.name)));
      err.hidden = true;
    });
    pl.appendChild(b);
  }
  const acts = sheet.querySelector('.acts') as HTMLElement;
  if (existing) {
    const del = el('button', 'bk', 'Delete layer');
    del.addEventListener('click', () => {
      send({ t: 'layers', layers: store.layers.filter(l => l.name !== existing) });
      ui.layer = 'tracks';
      toast(`Deleted layer ${existing}`);
      close();
    });
    acts.appendChild(del);
  }
  const save = el('button', 'bk on', 'Save layer');
  save.addEventListener('click', () => {
    const name = input.value.trim() || layer.name;
    const problem = nameProblem(name);
    if (problem) { fail(problem); return; }
    const order = [...store.layout.tracks, ...store.layout.returns].map(id => store.tracks[id]?.name).filter(x => x && chosen.has(x)) as string[];
    if (!order.length) { fail('Choose at least one track for this layer.'); return; }
    if (!existing && store.layers.length >= MAX_LAYERS) { fail(`A set holds up to ${MAX_LAYERS} layers. Delete one first.`); return; }
    const next = store.layers.map(l => (l.name === existing ? { name, tracks: order } : l));
    if (!existing) next.push({ name, tracks: order });
    send({ t: 'layers', layers: next });
    ui.layer = CUSTOM_LAYER + name;
    toast(`Saved layer ${name} in the Live set`);
    close();
  });
  acts.appendChild(save);
}

export function openSettings(): void {
  const { sheet } = openSheet('<b>Settings</b>');
  const list = el('div', 'opts scroll');
  const choice = <T extends string | number>(name: string, note: string, values: readonly T[], label: (v: T) => string,
    get: () => T, set: (v: T) => void): void => {
    const row = el('div', 'opt', `<span><b>${name}</b><small>${note}</small></span>`);
    const seg = el('div', 'seg');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', name);
    const buttons = values.map(v => {
      const b = el('button', '', label(v));
      b.addEventListener('click', () => { set(v); savePrefs(); show(); });
      seg.appendChild(b);
      return b;
    });
    const show = () => buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(values[i] === get())));
    show();
    row.appendChild(seg);
    list.appendChild(row);
  };
  choice('Strip width', 'Narrower strips fit more tracks on the screen. Every control stays on the strip.', DENSITIES,
    d => d[0].toUpperCase() + d.slice(1), () => prefs.density, d => { prefs.density = d; });
  choice('Device slots', 'Rows of device slots per strip. More devices than rows scroll inside the strip; fewer rows give longer faders.',
    SLOT_ROWS, n => String(n), () => prefs.slotRows, n => { prefs.slotRows = n; });
  choice('Send knobs', 'Send knobs per strip, two in a row like Live. More knobs give shorter faders; Sends on faders reaches every send.',
    SEND_KNOBS, n => String(n), () => prefs.sendKnobs, n => { prefs.sendKnobs = n; });
  choice('Automation writing', 'Touch writes while your finger is down. Latch keeps writing the last value after you let go, until Stop or the end of the loop.',
    ['touch', 'latch'] as const, v => (v === 'touch' ? 'Touch' : 'Latch'), () => (prefs.latch ? 'latch' : 'touch'), v => { prefs.latch = v === 'latch'; });
  const opts: { key: 'doubleTap' | 'holdActivator' | 'fineOffCap'; name: string; note: string }[] = [
    { key: 'fineOffCap', name: 'Fine moves beside the cap', note: 'Grab a fader anywhere but its cap and it moves at a quarter of the speed. Grab the cap for full speed.' },
    { key: 'doubleTap', name: 'Double tap resets to default', note: 'Double tap a fader, knob or pan to return it to Live’s default value.' },
    { key: 'holdActivator', name: 'Hold to switch a track off', note: 'The activator switches a track off only after a long press. Switching it back on stays a tap.' },
  ];
  for (const o of opts) {
    const b = el('button', 'opt', `<span><b>${o.name}</b><small>${o.note}</small></span><i></i>`);
    b.setAttribute('role', 'switch');
    const show = () => { b.setAttribute('aria-checked', String(prefs[o.key])); (b.lastElementChild as HTMLElement).textContent = prefs[o.key] ? 'On' : 'Off'; };
    b.addEventListener('click', () => { prefs[o.key] = !prefs[o.key]; savePrefs(); show(); });
    show();
    list.appendChild(b);
  }
  sheet.appendChild(list);
  sheet.appendChild(el('p', 'note', `Settings are kept on this tablet. The bridge runs at ${esc(location.host)}.`));
  list.prepend(latencyBlock(sheet));
}

/** Settings > Latency: measured while the sheet is open (pings four times a second meanwhile). Each value is the
 *  median of the recent samples, with the slowest 5 % under it; good, so-so and slow get their own color. */
function latencyBlock(sheet: HTMLElement): HTMLElement {
  const box = el('div', 'lat');
  box.appendChild(el('b', 'lath', 'Latency'));
  const rows: { name: string; note: string; ok: number; slow: number; get: () => { s: LatencyStats | null; extra?: string } }[] = [
    { name: 'This screen ↔ bridge', note: 'Over the USB cable a few ms. High or uneven: Wi-Fi debugging, use the cable.', ok: 6, slow: 15,
      get: () => ({ s: latency.ws.stats() }) },
    { name: 'Bridge ↔ Live', note: 'The Remote Script answering. High: Live is busy drawing; close plugin windows.', ok: 6, slow: 12,
      get: () => ({ s: latency.live }) },
    { name: 'Fader → Live → this screen', note: 'Move a fader to measure. What you hear also waits for Live’s audio buffer (Live: Settings > Audio).', ok: 12, slow: 25,
      get: () => ({ s: latency.echo.samples.stats(), extra: latency.liveEcho ? `Live alone ${latency.liveEcho.med} ms` : '' }) },
  ];
  const cells = rows.map(r => {
    const row = el('div', 'opt', `<span><b>${r.name}</b><small>${r.note}</small></span><i class="latv"><em>…</em><small></small></i>`);
    box.appendChild(row);
    return { r, v: row.querySelector('em') as HTMLElement, sub: row.querySelector('.latv small') as HTMLElement, i: row.querySelector('.latv') as HTMLElement };
  });
  const draw = () => {
    for (const c of cells) {
      const { s, extra } = c.r.get();
      c.v.textContent = s ? `${s.med} ms` : '…';
      c.sub.textContent = s ? [`95 %: ${s.p95}`, extra].filter(Boolean).join(' · ') : extra ?? '';
      c.i.className = `latv${!s ? '' : s.med <= c.r.ok ? ' ok' : s.med <= c.r.slow ? ' so' : ' slow'}`;
    }
  };
  setPingFast(true);
  draw();
  const timer = window.setInterval(() => {
    if (!sheet.isConnected) { clearInterval(timer); setPingFast(false); return; }
    draw();
  }, 250);
  return box;
}
