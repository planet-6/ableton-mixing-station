// Transport bar, modeled on Live's control bar. Always visible.
import { IC } from '../icons.ts';
import { send } from '../net.ts';
import { beatsToPosition } from '../format.ts';
import { store } from '../store.ts';
import type { TransportAction } from '../protocol.ts';
import { ui } from './state.ts';
import { openSettings, renderDrawer } from './panels.ts';
import { onPress } from '../press.ts';

/** Transport keys act when pressed, like Live's; Undo, Redo, Re-enable, Simplify and the panels wait for release. */
const ON_PRESS = new Set(['play', 'stop', 'rec', 'overdub', 'autoArm', 'loop', 'metro']);

const top = document.getElementById('top') as HTMLElement;
let pos: HTMLElement, tempo: HTMLElement, sig: HTMLElement, conn: HTMLElement;
const buttons: Record<string, HTMLButtonElement> = {};
const last: Record<string, string> = {};

export function buildTop(): void {
  top.innerHTML = `
    <button class="conn" data-a="settings" aria-label="Connection and settings"><i></i><span role="status"></span><small></small>${IC.settings}</button>
    <div class="tgrp">
      <div class="lcd" data-k="tempo" aria-label="Tempo"></div>
      <div class="lcd" data-k="sig" aria-label="Time signature"></div>
      <button class="tb" data-a="metro" aria-label="Metronome">${IC.metro}</button>
    </div>
    <div class="tgrp">
      <div class="lcd pos" data-k="pos" aria-label="Song position"></div>
      <button class="tb" data-a="play" aria-label="Play">${IC.play}</button>
      <button class="tb" data-a="stop" aria-label="Stop">${IC.stop}</button>
      <button class="tb" data-a="rec" aria-label="Arrangement record">${IC.rec}</button>
      <button class="tb" data-a="overdub" aria-label="MIDI arrangement overdub">${IC.plus}</button>
      <button class="tb" data-a="autoArm" aria-label="Automation arm">${IC.autoarm}</button>
      <button class="tb" data-a="reenable" aria-label="Re-enable automation">${IC.reenable}</button>
      <button class="tb" data-a="loop" aria-label="Loop">${IC.loop}</button>
    </div>
    <div class="tgrp">
      <button class="tb" data-a="undo" aria-label="Undo">${IC.undo}</button>
      <button class="tb" data-a="redo" aria-label="Redo">${IC.redo}</button>
      <button class="tb tw" data-a="simplify" aria-label="Simplify the automation selected in Live">${IC.simplify}<span>Simplify</span></button>
      <button class="tb tw" data-a="hist">${IC.hist}<span>History</span></button>
    </div>`;
  conn = top.querySelector('.conn') as HTMLElement;
  pos = top.querySelector('[data-k="pos"]') as HTMLElement;
  tempo = top.querySelector('[data-k="tempo"]') as HTMLElement;
  sig = top.querySelector('[data-k="sig"]') as HTMLElement;
  top.querySelectorAll<HTMLButtonElement>('[data-a]').forEach(b => {
    buttons[b.dataset.a as string] = b;
    const a = b.dataset.a as string;
    const run = () => {
      if (a === 'hist') { ui.drawer = !ui.drawer; renderDrawer(); return; }
      if (a === 'settings') { openSettings(); return; }
      if (a === 'simplify') { send({ t: 'simplify' }); return; }
      send({ t: 'transport', action: a as TransportAction });
    };
    if (ON_PRESS.has(a)) onPress(b, run); else b.addEventListener('click', run);
  });
}

const set = (key: string, node: HTMLElement, text: string) => { if (last[key] !== text) { node.textContent = text; last[key] = text; } };

export function drawTop(): void {
  const s = store.song;
  const on: Record<string, boolean> = {
    play: Boolean(s.is_playing), rec: Boolean(s.record_mode), overdub: Boolean(s.arrangement_overdub),
    autoArm: Boolean(s.session_automation_record), reenable: Boolean(s.re_enable_automation_enabled),
    loop: Boolean(s.loop), metro: Boolean(s.metronome), hist: ui.drawer,
  };
  for (const [a, b] of Object.entries(buttons)) {
    if (!(a in on) || b.getAttribute('aria-pressed') === String(on[a])) continue;
    b.classList.toggle('on', on[a]);
    b.setAttribute('aria-pressed', String(on[a]));
  }
  buttons.undo.disabled = !s.can_undo;
  buttons.redo.disabled = !s.can_redo;
  buttons.reenable.disabled = !s.re_enable_automation_enabled;
  set('tempo', tempo, s.tempo ? s.tempo.toFixed(2) : '—');
  set('sig', sig, s.signature_numerator ? `${s.signature_numerator} / ${s.signature_denominator}` : '—');
  set('pos', pos, beatsToPosition(store.pos, s.signature_numerator, s.signature_denominator));
  const state = store.net !== 'online' ? 'off' : !store.live ? 'wait' : '';
  const label = store.net !== 'online' ? 'Offline' : !store.live ? 'No Live' : 'Connected';
  const sub = store.net !== 'online' ? 'reconnecting' : '';
  if (last.conn !== state + label + sub) {
    conn.className = `conn${state ? ` ${state}` : ''}`;
    (conn.querySelector('span') as HTMLElement).textContent = label;
    (conn.querySelector('small') as HTMLElement).textContent = sub;
    last.conn = state + label + sub;
  }
}
