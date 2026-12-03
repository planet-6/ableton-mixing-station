// Messages between the bridge and the tablet app (JSON over WebSocket). See PROTOCOL.md.

export type AutoState = 0 | 1 | 2; // none, automated, overridden

export interface Param {
  id: string;
  name: string;
  v: number;
  s: string;        // value text as Live shows it
  min: number;
  max: number;
  d: number;        // default value
  a: AutoState;
  q: boolean;       // quantized
}

export interface ShownParam extends Param {
  dev: string;
  devName: string;
  pin: boolean;
}

/** A parameter on a device page; quantized ones carry Live's value names. */
export interface DeviceParam extends Param {
  items?: string[];
}

/** Every parameter of a device open on a device page (Device On is the device's onP). */
export interface DevicePage {
  id: string;
  track: string | null;
  name: string;
  cls: string;      // Live's class name ("Eq8", "PluginDevice", …)
  cdn: string;      // class display name: the plugin's real name even when the device was renamed
  params: DeviceParam[];
}

export type DeviceKind = 'live' | 'plugin' | 'rack';

export interface Device {
  id: string;
  name: string;
  cls: string;
  k: DeviceKind;
  on: boolean;
  onP: string | null;
}

export type TrackKind = 'audio' | 'midi' | 'group' | 'return' | 'master';

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  color: string;
  parent: string | null;
  vol: Param;
  pan: Param;
  sends: Param[];
  devices: Device[];
  params: ShownParam[];
  mute?: boolean;
  solo?: boolean;
  mutedViaSolo?: boolean;
  arm: boolean | null;
  folded?: boolean;
}

export interface Layout {
  tracks: string[];
  returns: string[];
  master: string;
  returnNames: string[];
}

export interface Song {
  is_playing: boolean;
  record_mode: boolean;
  session_automation_record: boolean;
  re_enable_automation_enabled: boolean;
  arrangement_overdub: boolean;
  loop: boolean;
  metronome: boolean;
  tempo: number;
  signature_numerator: number;
  signature_denominator: number;
  can_undo: boolean;
  can_redo: boolean;
}

export interface Selected extends Param {
  track?: string;
  trackName?: string;
  dev?: string;
  devName?: string;
}

export interface HistoryEntry {
  n: number;
  time: string;       // HH:MM:SS
  track: string;      // track name
  what: string;       // "Volume", "Send A", "Solo", "EQ Eight", "Auto Filter: Frequency"; "Undo"/"Redo" for kind "undo"
  id: string;         // parameter, track or device id the entry reverts
  kind: 'param' | 'track' | 'device' | 'undo';  // "undo": Undo/Redo from the tablet, nowS lists what changed
  prop?: string;      // track property for kind "track"
  old: number;
  now: number;
  oldS: string;
  nowS: string;
  recorded: boolean;  // written while recording automation; revert only through Undo
}

/** Live's value text at 101 evenly spaced normalized values (index i = i / 100). */
export interface Taper {
  vol: string[];
  send?: string[];
}

/** A device parameter touched recently, on the tablet or with the mouse in Live; one tap pins it. */
export interface RecentParam {
  id: string;
  track: string;
  trackName: string;
  devName: string;
  name: string;
}

/** A named write set (a tab in the Automation layer): parameters ridden together, stored in the Live set by names
 *  ([track, device, parameter]) so it survives restarts. */
export interface WriteSet {
  name: string;
  items: [string, string, string][];
}

/** Custom layer, stored in the Live set. Tracks are referenced by name so layers survive restarts. */
export interface Layer {
  name: string;
  tracks: string[];
}

export interface Snapshot {
  t: 'hello';
  live: boolean;
  song: Song;
  layout: Layout;
  tracks: Record<string, Track>;
  pos: number;
  sel: Selected | null;
  history: HistoryEntry[];
  taper: Taper | null;
  layers: Layer[];
  devs: Record<string, DevicePage>;
  recent: RecentParam[];
  sets: WriteSet[];
  latched: string[];
  dim: boolean;
  selTrack: string | null;  // the track selected in Live
}

export type ToTablet =
  | Snapshot
  | { t: 'live'; connected: boolean }
  | { t: 'song'; song: Partial<Song> }
  | { t: 'track'; track: Track }
  | { t: 'layout'; layout: Layout }
  | { t: 'v'; id: string; v: number; s: string }
  | { t: 'a'; id: string; a: AutoState }
  | { t: 'm'; v: Record<string, [number, number]> }
  | { t: 'pos'; b: number }
  | { t: 'sel'; sel: Selected }
  | { t: 'selTrack'; id: string | null }   // the track selected in Live
  | { t: 'dparams'; dev: string; list: { id: string; name: string }[] }
  | { t: 'dev'; dev: DevicePage }
  | { t: 'devGone'; id: string }
  | { t: 'history'; history: HistoryEntry[] }
  | { t: 'toast'; text: string }
  | { t: 'layers'; layers: Layer[] }
  | { t: 'recent'; list: RecentParam[] }
  | { t: 'sets'; sets: WriteSet[] }
  | { t: 'dim'; on: boolean; db: number }  // the main volume is dimmed by db for listening
  | { t: 'latched'; ids: string[] }  // parameters still writing after release (Latch)
  | { t: 'pong'; ts: number; live?: LatencyStats | null; echo?: LatencyStats | null }; // bridge's measurements (latency.ts)

export type TransportAction =
  | 'play' | 'stop' | 'rec' | 'overdub' | 'autoArm' | 'reenable' | 'loop' | 'metro' | 'undo' | 'redo';

export type ToBridge =
  | { t: 'touch'; id: string }
  | { t: 'move'; id: string; v: number }
  | { t: 'release'; id: string; latch?: boolean }  // latch: keep writing until Stop or the loop wraps
  | { t: 'default'; id: string }
  | { t: 'track'; id: string; prop: 'mute' | 'solo' | 'arm' | 'fold'; v: boolean }  // fold: a group's fold state in Live
  | { t: 'devOn'; id: string; on: boolean }
  | { t: 'selectTrack'; id: string }               // selects the track in Live
  | { t: 'returnAdd'; name: string }               // a new return track at the end, named (Live's name when empty)
  | { t: 'returnName'; id: string; name: string }
  | { t: 'returnDel'; id: string }                 // deletes the return and every send to it (Live can undo it)
  | { t: 'devOpen'; id: string }
  | { t: 'dparams'; id: string }
  | { t: 'page'; id: string | null }  // the device this tablet shows on its device page (null: none)
  | { t: 'pin'; id: string; on: boolean }
  | { t: 'transport'; action: TransportAction }
  | { t: 'revert'; n: number }
  | { t: 'layers'; layers: Layer[] }
  | { t: 'sets'; sets: WriteSet[] }
  | { t: 'reenable'; id: string }   // re-enables one parameter's automation in Live
  | { t: 'dim' }                    // toggles Dim on the main volume
  | { t: 'simplify' }               // runs Live's Simplify Envelope on the selection under the mouse
  | { t: 'ping'; ts: number };

export const PORT = 8810;

/** Recent latency samples in ms: median, 95th percentile, how many. */
export interface LatencyStats { med: number; p95: number; n: number }
/** Live's return tracks run from A to L. */
export const MAX_RETURNS = 12;
