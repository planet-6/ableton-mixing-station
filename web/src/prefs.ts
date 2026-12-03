// Per-tablet settings, kept in this browser only. Storage may be unavailable (private mode); defaults apply then.
export const prefs = {
  /** Double tap on a fader, knob or pan returns it to Live's default value. */
  doubleTap: true,
  /** The activator switches a track off only after a long press, so a stray touch cannot silence it. */
  holdActivator: false,
  /** Strip width: wide 84 px (about 12 strips on the tablet), medium 68 px (about 15), narrow 56 px (about 19). */
  density: 'medium' as Density,
  /** Device slot rows per strip; more devices scroll inside the slot column. Fewer rows give longer faders. */
  slotRows: 6,
  /** Send knobs per strip, two in a row like Live's mixer; "sends on faders" covers the rest. */
  sendKnobs: 6,
  /** A fader grabbed beside its cap moves at 1/4 speed for fine moves; the cap itself moves at full speed. */
  fineOffCap: true,
  /** Touch writes automation while a finger is down; Latch keeps writing after release until Stop or the loop wraps. */
  latch: false,
};
export type Density = 'wide' | 'medium' | 'narrow';
export const DENSITIES: Density[] = ['wide', 'medium', 'narrow'];
export const SLOT_ROWS = [4, 6, 8, 10];
export const SEND_KNOBS = [2, 4, 6, 8];

const KEY = 'mixing-station-prefs';
const OLD_KEY = 'device-pages-prefs'; // before the rename; read once so a tablet keeps its settings
export const PREFS_EVENT = 'mixing-station-prefs';
try { Object.assign(prefs, JSON.parse(localStorage.getItem(KEY) ?? localStorage.getItem(OLD_KEY) ?? '{}')); } catch { /* defaults */ }
if (!DENSITIES.includes(prefs.density)) prefs.density = 'medium';
if (!SLOT_ROWS.includes(prefs.slotRows)) prefs.slotRows = 6;
if (!SEND_KNOBS.includes(prefs.sendKnobs)) prefs.sendKnobs = 6;

/** Stores the settings and tells the UI to redraw with them. */
export function savePrefs(): void {
  try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* kept for this session only */ }
  window.dispatchEvent(new Event(PREFS_EVENT));
}
