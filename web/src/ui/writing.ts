// Automation write state, shown the same way on device cells, automation faders and the write layer:
// armed (Record and Automation Arm on: red outline), writing (finger down while playing, or latched: solid red),
// and one status line that names what is being written.
import { el, esc } from '../format.ts';
import { heldIds, isHeld, store } from '../store.ts';

export const armed = (): boolean => Boolean(store.song.record_mode && store.song.session_automation_record);
export const recording = (): boolean => armed() && Boolean(store.song.is_playing);
export const writingParam = (id: string): boolean => store.latched.has(id) || (isHeld(id) && recording());

/** "Kick Comp: Threshold" for any parameter the tablet knows by id. */
export function paramLabel(id: string): string {
  for (const t of Object.values(store.tracks)) {
    const p = t.params.find(x => x.id === id);
    if (p) return `${p.devName}: ${p.name}`;
  }
  for (const d of store.devs.values()) {
    const p = d.params.find(x => x.id === id);
    if (p) return `${d.name}: ${p.name}`;
  }
  return '';
}

export function makeStatus(): HTMLElement {
  const s = el('div', 'wst', '<i></i><span></span>');
  s.setAttribute('role', 'status');
  return s;
}

export function drawStatus(node: HTMLElement): void {
  // only device parameters are named here; the strip's own fader shows its writing state on the cap
  const writing = [...new Set([...store.latched, ...(recording() ? heldIds() : [])])].filter(id => paramLabel(id));
  let cls = 'wst', text = 'Not writing automation';
  if (writing.length) {
    cls = 'wst w';
    const names = writing.map(paramLabel).filter(Boolean);
    text = `Writing ${names.slice(0, 2).join(', ')}${names.length > 2 ? ` +${names.length - 2}` : ''}${store.latched.size ? ' (latched until Stop)' : ''}`;
  } else if (recording()) { cls = 'wst r'; text = 'Recording: touch a control to write it'; }
  else if (armed()) { cls = 'wst r'; text = 'Armed: press Play, then touch a control'; }
  const key = cls + text;
  if (node.dataset.k === key) return;
  node.dataset.k = key;
  node.className = cls;
  (node.lastElementChild as HTMLElement).innerHTML = esc(text);
}
