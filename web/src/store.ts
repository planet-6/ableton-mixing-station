// Mirror of the Live set as the bridge reports it. Live is the source of truth: the store only changes
// from bridge messages; touches keep a short-lived local value so a fader never jumps under the finger.
import type {
  Device, DevicePage, HistoryEntry, RecentParam, WriteSet, Layer, Layout, Param, Selected, Song, ToTablet, Track,
} from './protocol.ts';
import { setTaper } from './format.ts';

export type Change = 'all' | 'structure' | 'track' | 'song' | 'history' | 'sel' | 'conn' | 'dparams' | 'layers' | 'toast' | 'dev'
  | 'recent' | 'sets';
type Listener = (change: Change, detail?: string) => void;

export const store = {
  net: 'connecting' as 'connecting' | 'online' | 'offline',
  live: false,
  ready: false,
  song: {} as Song,
  layout: { tracks: [], returns: [], master: '', returnNames: [] } as Layout,
  tracks: {} as Record<string, Track>,
  pos: 0,
  sel: null as Selected | null,
  history: [] as HistoryEntry[],
  layers: [] as Layer[],
  dparams: new Map<string, { id: string; name: string }[]>(),
  devs: new Map<string, DevicePage>(),  // devices open on a device page, every parameter
  recent: [] as RecentParam[],
  sets: [] as WriteSet[],
  latched: new Set<string>(),           // parameters still writing after release (Latch)
  dim: false,                           // main volume dimmed for listening (the bridge moved the fader)
  dimDb: 20,
};

const params = new Map<string, Param>();
const devicesByOnParam = new Map<string, Device>();
export const meters = new Map<string, [number, number]>();

/** Values held by a finger (or just released) win over Live's echo for that parameter. */
const local = new Map<string, { v: number; until: number }>();
export const holdLocal = (id: string, v: number): void => { local.set(id, { v, until: Infinity }); };
export const releaseLocal = (id: string): void => {
  const l = local.get(id);
  if (l) l.until = performance.now() + 250;
};
export function displayValue(p: Param): number {
  const l = local.get(p.id);
  if (l) {
    if (performance.now() < l.until) return l.v;
    local.delete(p.id);
  }
  return p.v;
}
export const isHeld = (id: string): boolean => local.get(id)?.until === Infinity;

export const param = (id: string | null | undefined): Param | undefined => (id ? params.get(id) : undefined);

function index(t: Track): void {
  for (const p of [t.vol, t.pan, ...t.sends, ...t.params]) params.set(p.id, p);
  for (const d of t.devices) if (d.onP) devicesByOnParam.set(d.onP, d);
}

const listeners = new Set<Listener>();
export const subscribe = (fn: Listener): (() => void) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = (c: Change, detail?: string): void => { for (const fn of listeners) fn(c, detail); };

export function setNet(state: typeof store.net): void {
  if (store.net === state) return;
  store.net = state;
  if (state !== 'online') store.ready = false;
  emit('conn');
}

export function apply(msg: ToTablet): void {
  switch (msg.t) {
    case 'hello':
      store.live = msg.live;
      store.song = msg.song;
      store.layout = msg.layout;
      store.tracks = msg.tracks;
      store.pos = msg.pos;
      store.sel = msg.sel;
      store.history = msg.history;
      store.layers = msg.layers ?? [];
      setTaper(msg.taper);
      params.clear(); devicesByOnParam.clear();
      for (const t of Object.values(store.tracks)) index(t);
      store.devs = new Map(Object.entries(msg.devs ?? {}));
      store.recent = msg.recent ?? [];
      store.sets = msg.sets ?? [];
      store.latched = new Set(msg.latched ?? []);
      store.dim = Boolean(msg.dim);
      for (const d of store.devs.values()) for (const p of d.params) params.set(p.id, p);
      store.ready = true;
      emit('all');
      break;
    case 'live':
      store.live = msg.connected;
      if (!msg.connected) store.ready = false;
      emit('conn');
      break;
    case 'song':
      Object.assign(store.song, msg.song);
      emit('song');
      break;
    case 'track': {
      store.tracks[msg.track.id] = msg.track;
      index(msg.track);
      emit('track', msg.track.id);
      break;
    }
    case 'layout':
      store.layout = msg.layout;
      emit('structure');
      break;
    case 'v': {
      const p = params.get(msg.id);
      if (p) { p.v = msg.v; p.s = msg.s; }
      const d = devicesByOnParam.get(msg.id);
      if (d) d.on = msg.v > 0.5;
      break;
    }
    case 'a': {
      const p = params.get(msg.id);
      if (p) p.a = msg.a;
      break;
    }
    case 'm':
      for (const [id, lr] of Object.entries(msg.v)) meters.set(id, lr);
      break;
    case 'pos': store.pos = msg.b; break;
    case 'sel': store.sel = msg.sel; emit('sel'); break;
    case 'dev':
      store.devs.set(msg.dev.id, msg.dev);
      for (const p of msg.dev.params) params.set(p.id, p);
      emit('dev', msg.dev.id);
      break;
    case 'devGone': store.devs.delete(msg.id); emit('dev', msg.id); break;
    case 'dparams': store.dparams.set(msg.dev, msg.list); emit('dparams', msg.dev); break;
    case 'history': store.history = msg.history; emit('history'); break;
    case 'layers': store.layers = msg.layers; emit('layers'); break;
    case 'toast': emit('toast', msg.text); break;
    case 'recent': store.recent = msg.list; emit('recent'); break;
    case 'sets': store.sets = msg.sets; emit('sets'); break;
    case 'latched': store.latched = new Set(msg.ids); break;
    case 'dim': store.dim = msg.on; store.dimDb = msg.db; emit('song'); break;
    case 'pong': break;
  }
}

export const trackOf = (id: string): Track | undefined => store.tracks[id];
export const returnColor = (i: number): string => store.tracks[store.layout.returns[i]]?.color ?? 'var(--over)';
export const anyHeld = (): boolean => [...local.values()].some(l => l.until === Infinity);
/** Parameters under a finger right now. */
export const heldIds = (): string[] => [...local].filter(([, l]) => l.until === Infinity).map(([id]) => id);
