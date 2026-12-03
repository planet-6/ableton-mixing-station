// Buttons that act when pressed, like a console's keys, and show the state they asked for until Live answers.
import { send } from './net.ts';
import { device, expectFlag, shownFlag, store } from './store.ts';

/** Runs fn on pointerdown instead of on release (a tap is ~100 ms shorter that way). A click without a pointer
 *  before it (keyboard, assistive tech) still runs it. Only for buttons outside scrolling areas: a scroll that
 *  starts on the button would press it. */
export function onPress(b: HTMLElement, fn: () => void): void {
  b.addEventListener('pointerdown', e => {
    if (e.button !== 0 || (b as HTMLButtonElement).disabled) return;
    fn();
  });
  b.addEventListener('click', e => { if (e.detail === 0) fn(); });
}

/** Two taps on a track name within this time open (or close) the track view. */
const DOUBLE_TAP_MS = 350;
let lastNameTap = { tid: '', at: -Infinity };
/** A tap on a track name: true when it completes a double tap on the same track (and starts nothing new). */
export function nameDoubleTap(tid: string): boolean {
  const now = performance.now();
  const double = lastNameTap.tid === tid && now - lastNameTap.at < DOUBLE_TAP_MS;
  lastNameTap = double ? { tid: '', at: -Infinity } : { tid, at: now };
  return double;
}

type TrackFlag = 'mute' | 'solo' | 'arm';

/** A track's mute, solo or arm as the tablet shows it: what was just pressed, until Live reports it. */
export function trackFlag(tid: string, prop: TrackFlag): boolean {
  return shownFlag(tid, prop, Boolean(store.tracks[tid]?.[prop]));
}

export function toggleTrack(tid: string, prop: TrackFlag): void {
  if (!store.tracks[tid]) return;
  const v = !trackFlag(tid, prop);
  expectFlag(tid, prop, v);
  send({ t: 'track', id: tid, prop, v });
}

/** Selects a track in Live and shows it selected at once, before Live's answer arrives. */
export function selectTrack(tid: string): void {
  if (!store.tracks[tid]) return;
  store.selTrack = tid;
  send({ t: 'selectTrack', id: tid });
}


/** A device's on state as the tablet shows it; pass Live's state when the caller has the device at hand. */
export function deviceOn(did: string, live?: boolean): boolean {
  return shownFlag(did, 'on', live ?? Boolean(device(did)?.on));
}

export function toggleDevice(did: string): void {
  if (!device(did)) return;
  const on = !deviceOn(did);
  expectFlag(did, 'on', on);
  send({ t: 'devOn', id: did, on });
}
