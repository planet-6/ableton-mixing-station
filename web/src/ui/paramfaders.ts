// Faders for device parameters: the track's Automation panel and the Automation layer. Several can be ridden at once;
// each writes while touched (or until Stop with Latch). Overridden automation gets a Re-enable button of its own.
import { IC } from '../icons.ts';
import { attachDrag } from '../drag.ts';
import { send } from '../net.ts';
import { el, esc, norm, pretty } from '../format.ts';
import { displayValue, param } from '../store.ts';
import type { ShownParam, Track } from '../protocol.ts';
import { ariaSlider, ariaValue, makeFz, placeCap } from './strip.ts';
import type { Fz } from './strip.ts';
import { armed, writingParam } from './writing.ts';

interface Ref { pid: string; col: HTMLElement; fz: Fz; val: HTMLElement; li: HTMLElement; lt: HTMLElement; re: HTMLButtonElement; last: string }
const AUTO_LABEL = ['pinned', 'automated', 'overridden'];

export function makeParamFader(p: ShownParam, refs: Ref[], band?: Track): HTMLElement {
  const col = el('div', `prm${band ? ' band' : ''}`);
  if (band) {
    const b = el('div', 'pband', esc(band.name));
    b.style.setProperty('--c', band.color);
    col.appendChild(b);
  }
  const fz = makeFz(false, 'none');
  const val = el('div', 'val');
  const lab = el('div', 'plab', `<small>${esc(p.devName)}</small><b>${esc(p.name)}</b><span><i></i><em></em></span>`);
  // overridden automation: one tap gives this parameter back to its envelope
  const re = el('button', 'pre', 'Re-enable');
  re.setAttribute('aria-label', `Re-enable automation of ${p.name}`);
  re.hidden = true;
  re.addEventListener('click', () => send({ t: 'reenable', id: p.id }));
  (lab.querySelector('span') as HTMLElement).appendChild(re);
  if (p.pin) {
    const x = el('button', 'unp', IC.close);
    x.setAttribute('aria-label', `Unpin ${p.name}`);
    x.addEventListener('click', () => send({ t: 'pin', id: p.id, on: false }));
    lab.appendChild(x);
  }
  col.append(fz.zone, val, lab);
  ariaSlider(fz.zone, `${p.devName} ${p.name}`, true);
  attachDrag(fz.zone, { axis: 'y', len: () => fz.travel, centerEl: fz.trk, capEl: fz.cap, paramId: () => p.id, doubleTapDefault: true });
  refs.push({ pid: p.id, col, fz, val, li: lab.querySelector('span i') as HTMLElement, lt: lab.querySelector('em') as HTMLElement, re, last: '' });
  return col;
}

export function drawParamFaders(refs: Ref[]): void {
  const arm = armed();
  for (const r of refs) {
    const p = param(r.pid);
    if (!p) continue;
    placeCap(r.fz, norm(p, displayValue(p)));
    const w = writingParam(p.id);
    const key = `${p.s}|${p.a}|${w}|${arm}`;
    if (key === r.last) continue;
    r.last = key;
    r.val.textContent = pretty(p.s);
    ariaValue(r.fz.zone, norm(p, p.v), pretty(p.s));
    r.fz.led.className = `led a${p.a}`;
    r.li.className = `led a${p.a}`;
    r.lt.textContent = AUTO_LABEL[p.a] ?? '';
    r.re.hidden = p.a !== 2;
    r.lt.hidden = p.a === 2;
    r.fz.cap.className = w ? 'cap w' : 'cap';
    r.col.classList.toggle('armed', arm && !w);
    r.col.classList.toggle('w', w);
  }
}

export type ParamFaderRef = Ref;
