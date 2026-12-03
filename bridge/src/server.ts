// Bridge: talks to the Mixing Station Remote Script over OSC/UDP and to tablets over WebSocket,
// serves the web app and keeps the change history.
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { readFile, stat } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { extname, join, normalize, resolve } from 'node:path';
import { LiveClient } from './live-client.ts';
import { acceptUpgrade } from './ws.ts';
import { simplifyEnvelope } from './simplify.ts';
import type { WsConnection } from './ws.ts';
import type {
  DevicePage, HistoryEntry, Layer, Layout, Param, RecentParam, Selected, Snapshot, Song, Taper, ToBridge, ToTablet, Track,
  TransportAction, WriteSet,
} from '../../web/src/protocol.ts';
import { MAX_RETURNS, PORT } from '../../web/src/protocol.ts';
import { dbToNorm, denorm, parseDb, sendLetter } from '../../web/src/format.ts';
import { EchoTimer, Samples } from '../../web/src/latency.ts';

const WEB_ROOT = resolve(import.meta.dirname, '../../web');
const LIVE_PING_MS = 500;
const LIVE_TIMEOUT_MS = 1600;
const HISTORY_MAX = 200;
const RECENT_MAX = 8;
const DIM_DB = 20;

// ------------------------------------------------------------------ model
/** devName is set for device parameters (the only ones that can be pinned or join a write set). */
type ParamRef = { track: string; what: string; param: Param; devName?: string };

const model = {
  live: false,
  syncing: false,
  song: {} as Song,
  layout: { tracks: [], returns: [], master: '', returnNames: [] } as Layout,
  tracks: {} as Record<string, Track>,
  pos: 0,
  sel: null as Selected | null,
  selTrack: null as string | null,
  taper: null as Taper | null,
  layers: [] as Layer[],
  devs: {} as Record<string, DevicePage>,
  sets: [] as WriteSet[],
  recent: [] as RecentParam[],
};
const params = new Map<string, ParamRef>();
/** A device's "Device On" parameter id -> its track id, so a value event finds its device without a search. */
const onParams = new Map<string, string>();
const history: HistoryEntry[] = [];
let historyN = 0;


function indexTrack(track: Track): void {
  const add = (p: Param, what: string) => params.set(p.id, { track: track.id, what, param: p });
  add(track.vol, 'Volume');
  add(track.pan, 'Pan');
  track.sends.forEach((s, i) => add(s, `Send ${sendLetter(i)}`));
  for (const p of track.params) params.set(p.id, { track: track.id, what: `${p.devName}: ${p.name}`, param: p, devName: p.devName });
  for (const d of track.devices) if (d.onP) onParams.set(d.onP, track.id);
}

/** Remembers a device parameter touched on the tablet or in Live, newest first. */
function noteRecent(id: string, track: string, devName: string, name: string): void {
  const trackName = model.tracks[track]?.name ?? '';
  if (!trackName || !devName) return;
  if (model.recent[0]?.id === id) return;
  model.recent = [{ id, track, trackName, devName, name }, ...model.recent.filter(r => r.id !== id)].slice(0, RECENT_MAX);
  broadcast({ t: 'recent', list: model.recent });
}

const DEBUG = process.env.TM_DEBUG === '1';

function onLiveEvent(ev: Record<string, unknown>): void {
  if (DEBUG && ev.e !== 'm' && ev.e !== 'pos' && ev.e !== 'v') console.log('[ev]', ev.e, JSON.stringify(ev).length);
  switch (ev.e) {
    case 'song': {
      const { e, full, ...rest } = ev;
      if (full) model.song = rest as unknown as Song; else Object.assign(model.song, rest);
      if (latched.size && !isRecording()) releaseLatched(); // Stop, Record off or Automation Arm off ends a latched pass
      if (!model.syncing) broadcast({ t: 'song', song: rest as Partial<Song> });
      break;
    }
    case 'track': {
      const { e, ...rest } = ev;
      const track = rest as unknown as Track;
      const before = model.tracks[track.id];
      if (before && undoWatch) noteUndoTrack(before, track);
      model.tracks[track.id] = track;
      indexTrack(track);
      if (!model.syncing) broadcast({ t: 'track', track });
      break;
    }
    case 'layout': {
      const { e, ...rest } = ev;
      model.layout = rest as unknown as Layout;
      const keep = new Set([...model.layout.tracks, ...model.layout.returns, model.layout.master]);
      for (const id of Object.keys(model.tracks)) if (!keep.has(id)) delete model.tracks[id];
      if (!model.syncing) broadcast({ t: 'layout', layout: model.layout });
      break;
    }
    case 'v': {
      const id = String(ev.id), v = Number(ev.v), s = String(ev.s);
      const ref = params.get(id);
      if (ref) { ref.param.v = v; ref.param.s = s; }
      liveEcho.answered(id, performance.now());
      const ot = onParams.get(id);
      const t = ot ? model.tracks[ot] : undefined;
      const d = t?.devices.find(x => x.onP === id);
      if (t && d) {
        if (undoWatch && d.on !== v > 0.5) undoWatch.changed.add(`${t.name} ${d.name}`);
        d.on = v > 0.5;
      }
      if (ref) noteUndoChange(ref);
      if (!model.syncing) broadcast({ t: 'v', id, v, s });
      break;
    }
    case 'a': {
      const id = String(ev.id), a = Number(ev.a) as 0 | 1 | 2;
      const ref = params.get(id);
      if (ref) ref.param.a = a;
      if (!model.syncing) broadcast({ t: 'a', id, a });
      break;
    }
    case 'm': broadcast({ t: 'm', v: ev.v as Record<string, [number, number]> }); break;
    case 'pos': {
      const b = Number(ev.b);
      if (latched.size && model.song.is_playing && b < model.pos - 0.05) releaseLatched(); // the loop wrapped: one pass done
      model.pos = b;
      broadcast({ t: 'pos', b });
      break;
    }
    case 'sel': {
      const { e, ...rest } = ev;
      model.sel = rest as unknown as Selected;
      if (!model.syncing) {
        broadcast({ t: 'sel', sel: model.sel });
        if (model.sel.dev && model.sel.track) noteRecent(model.sel.id, model.sel.track, model.sel.devName ?? '', model.sel.name);
      }
      break;
    }
    case 'dev': {
      const { e, ...rest } = ev;
      const dev = rest as unknown as DevicePage;
      model.devs[dev.id] = dev;
      const track = dev.track ?? '';
      for (const p of dev.params) params.set(p.id, { track, what: `${dev.name}: ${p.name}`, param: p, devName: dev.name });
      if (!model.syncing) broadcast({ t: 'dev', dev });
      break;
    }
    case 'devGone': {
      delete model.devs[String(ev.id)];
      if (!model.syncing) broadcast({ t: 'devGone', id: String(ev.id) });
      break;
    }
    case 'seltrack':
      model.selTrack = ev.id ? String(ev.id) : null;
      if (!model.syncing) broadcast({ t: 'selTrack', id: model.selTrack });
      break;
    case 'dparams': broadcast({ t: 'dparams', dev: String(ev.dev), list: ev.list as { id: string; name: string }[] }); break;
    case 'taper': model.taper = { vol: ev.vol as string[], send: ev.send as string[] | undefined }; break;
    case 'data': {
      if ('layers' in ev) {
        try { model.layers = JSON.parse(String(ev.layers)) as Layer[]; } catch { model.layers = []; }
        if (!model.syncing) broadcast({ t: 'layers', layers: model.layers });
      }
      if ('sets' in ev) {
        try { model.sets = JSON.parse(String(ev.sets)) as WriteSet[]; } catch { model.sets = []; }
        if (!model.syncing) broadcast({ t: 'sets', sets: model.sets });
      }
      break;
    }
    case 'sync_end':
      model.syncing = false;
      for (const c of clients.keys()) sendSnapshot(c);
      break;
  }
}

// ------------------------------------------------------------------ Live link
const live = new LiveClient();
live.onError = (address, message) => console.warn(`[live] ${address}: ${message}`);
let lastPong = 0;
// Settings > Latency: the heartbeat's round trip to the Remote Script, and moves until Live reports the new value
const livePing = new Samples();
const liveEcho = new EchoTimer();

function requestSync(): void {
  model.syncing = true;
  params.clear();
  onParams.clear();
  live.send('/tm/d/watch', [...new Set(pages.values())]); // a reloaded Remote Script forgets open pages
  live.send('/tm/sync');
}

async function liveLoop(): Promise<void> {
  live.on('/tm/ev', m => {
    try { onLiveEvent(JSON.parse(String(m.args[0]))); } catch (err) { console.warn('[live] bad event', err); }
  });
  live.on('/tm/ping', m => {
    lastPong = Date.now();
    // the heartbeat carries its send time ("t<ms>"); pings forwarded for tablets carry "hb"
    const token = String(m.args[0] ?? '');
    if (token.startsWith('t')) livePing.add(performance.now() - Number(token.slice(1)));
    if (!model.live) {
      model.live = true;
      console.log('[live] connected, syncing');
      requestSync();
    }
  });
  setInterval(() => {
    live.send('/tm/ping', [`t${performance.now()}`]);
    if (model.live && Date.now() - lastPong > LIVE_TIMEOUT_MS) {
      model.live = false;
      dim = null; // Live may come back with another set
      console.log('[live] lost');
      broadcast({ t: 'live', connected: false });
    }
  }, LIVE_PING_MS);
}

// ------------------------------------------------------------------ touches & history
type Touch = { client: number; old: number; oldS: string };
const touches = new Map<string, Touch>();

const clock = () => new Date().toTimeString().slice(0, 8);
const isRecording = () => Boolean(model.song.is_playing && model.song.record_mode && model.song.session_automation_record);

function addHistory(e: Omit<HistoryEntry, 'n' | 'time'>): void {
  history.push({ ...e, n: ++historyN, time: clock() });
  if (history.length > HISTORY_MAX) history.shift();
  broadcast({ t: 'history', history });
}

function touch(client: number, id: string): void {
  const ref = params.get(id);
  if (touches.has(id) || !ref) return;
  touches.set(id, { client, old: ref.param.v, oldS: ref.param.s });
  live.send('/tm/p/touch', [id]);
  if (ref.devName) noteRecent(id, ref.track, ref.devName, ref.param.name);
}

// Latch: a released parameter keeps its gesture open in Live, so it goes on writing until the pass ends
const latched = new Map<string, number>(); // parameter id -> client
function releaseLatched(client?: number): void {
  let changed = false;
  for (const [id, c] of latched) {
    if (client !== undefined && c !== client) continue;
    latched.delete(id);
    changed = true;
    release(id, true);
  }
  if (changed) broadcast({ t: 'latched', ids: [...latched.keys()] });
}

/** recorded: whether the gesture wrote automation; a latched pass ends at Stop, when recording is already off. */
function release(id: string, recorded = isRecording()): void {
  const t = touches.get(id);
  if (!t) return;
  touches.delete(id);
  live.send('/tm/p/release', [id]);
  // the final value arrives from Live a few ms later; record the entry once it has settled
  setTimeout(() => {
    const ref = params.get(id);
    if (!ref || Math.abs(ref.param.v - t.old) < 1e-6) return;
    addHistory({ track: model.tracks[ref.track]?.name ?? '', what: ref.what, id, kind: 'param',
      old: t.old, now: ref.param.v, oldS: t.oldS, nowS: ref.param.s, recorded });
  }, 60);
}

function releaseClient(client: number): void {
  releaseLatched(client);
  for (const [id, t] of touches) if (t.client === client) release(id);
}

/** A whole-gesture parameter change made by the bridge itself (default value, revert). */
function setParamGesture(id: string, value: number): void {
  live.send('/tm/p/touch', [id]);
  live.send('/tm/p/set', [id, value]);
  live.send('/tm/p/release', [id]);
}

// Dim: the main volume down by DIM_DB for listening, back up on the second tap. Live has no dim of its own, so the bridge
// moves the main fader and remembers what it did: the value before, and whether that fader was playing automation.
let dim: { prev: number; low: number; cut: number; auto: boolean } | null = null;

function toggleDim(c: WsConnection): void {
  const master = model.tracks[model.layout.master];
  const vol = master ? params.get(master.vol.id)?.param ?? master.vol : undefined; // the indexed copy gets Live's updates
  const say = (text: string) => c.send(JSON.stringify({ t: 'toast', text } satisfies ToTablet));
  if (!vol) { say('Live is not connected.'); return; }
  // a fader move now would be written into the main track's automation
  if (isRecording()) { say('Dim is locked while automation is recording. Stop first.'); return; }
  if (!dim) {
    const db = parseDb(vol.s);
    const target = Number.isFinite(db) ? dbToNorm(model.taper?.vol, db - DIM_DB) : null;
    if (target === null) { say(Number.isFinite(db) ? 'Live has not sent its volume scale yet.' : 'The main volume is already at −∞.'); return; }
    const low = denorm(vol, Math.max(0, target));
    dim = { prev: vol.v, low, cut: DIM_DB, auto: vol.a === 1 };
    setParamGesture(vol.id, low);
  } else {
    const d = dim;
    if (d.auto) live.send('/tm/p/re_enable', [vol.id]); // hand the fader back to its envelope
    else if (Math.abs(vol.v - d.low) < 1e-4) setParamGesture(vol.id, d.prev);
    else {
      // moved while dimmed: keep the move and add the cut back on top of it
      const db = parseDb(vol.s);
      const up = Number.isFinite(db) ? dbToNorm(model.taper?.vol, db + d.cut) : null;
      setParamGesture(vol.id, up === null ? d.prev : denorm(vol, Math.min(1, up)));
    }
    dim = null;
  }
  broadcast({ t: 'dim', on: Boolean(dim), db: DIM_DB });
}

// After Undo/Redo, report which parameters changed so the tablet can say what was undone
let undoWatch: { label: string; changed: Set<string>; timer: NodeJS.Timeout } | null = null;
function watchUndo(label: string): void {
  if (undoWatch) clearTimeout(undoWatch.timer);
  const w = { label, changed: new Set<string>(), timer: setTimeout(() => {
    const list = [...w.changed];
    const summary = list.length ? `${list.slice(0, 3).join(', ')}${list.length > 3 ? ` +${list.length - 3}` : ''}` : 'a change made in Live';
    broadcast({ t: 'toast', text: list.length ? `${label}: ${summary}` : `${label} in Live` });
    addHistory({ track: '', what: label, id: '', kind: 'undo', old: 0, now: 0, oldS: '', nowS: summary, recorded: false });
    undoWatch = null;
  }, 350) };
  undoWatch = w;
}
function noteUndoChange(ref: ParamRef): void {
  // automation playback also moves parameters; only report what Undo/Redo itself changed
  if (ref.param.a === 1 && model.song.is_playing) return;
  if (undoWatch && !touches.has(ref.param.id)) undoWatch.changed.add(`${model.tracks[ref.track]?.name ?? ''} ${ref.what}`);
}
function noteUndoTrack(before: Track, after: Track): void {
  if (!undoWatch) return;
  const props = [['mute', 'Activator'], ['solo', 'Solo'], ['arm', 'Arm']] as const;
  for (const [prop, label] of props) if (before[prop] !== after[prop]) undoWatch.changed.add(`${after.name} ${label}`);
  for (const d of after.devices) {
    const old = before.devices.find(x => x.id === d.id);
    if (old && old.on !== d.on) undoWatch.changed.add(`${after.name} ${d.name}`);
  }
}

function transport(action: TransportAction): void {
  const s = model.song;
  const set = (prop: string, v: boolean) => live.send('/tm/song/set', [prop, v ? 1 : 0]);
  switch (action) {
    case 'play': live.send('/tm/song/call', ['start_playing']); break;
    case 'stop':
      // like Live: a second Stop returns to the start
      if (s.is_playing) live.send('/tm/song/call', ['stop_playing']);
      else live.send('/tm/song/set', ['current_song_time', 0]);
      break;
    case 'rec':
      if (s.record_mode) set('record_mode', false);
      else { set('record_mode', true); if (!s.is_playing) live.send('/tm/song/call', ['start_playing']); }
      break;
    case 'overdub': set('arrangement_overdub', !s.arrangement_overdub); break;
    case 'autoArm': set('session_automation_record', !s.session_automation_record); break;
    case 'reenable': live.send('/tm/song/call', ['re_enable_automation']); break;
    case 'loop': set('loop', !s.loop); break;
    case 'metro': set('metronome', !s.metronome); break;
    case 'undo': watchUndo('Undo'); live.send('/tm/song/call', ['undo']); break;
    case 'redo': watchUndo('Redo'); live.send('/tm/song/call', ['redo']); break;
  }
}

function revert(n: number): void {
  const e = history.find(h => h.n === n);
  if (!e || e.recorded || e.kind === 'undo') return;
  if (e.kind === 'param') setParamGesture(e.id, e.old);
  else if (e.kind === 'track' && e.prop) live.send('/tm/t/set', [e.id, e.prop, e.old ? 1 : 0]);
  else if (e.kind === 'device') live.send('/tm/d/on', [e.id, e.old ? 1 : 0]);
  addHistory({ ...e, what: `${e.what} (restored)`, old: e.now, now: e.old, oldS: e.nowS, nowS: e.oldS, recorded: false });
}

// ------------------------------------------------------------------ tablets
const clients = new Map<WsConnection, number>();
/** Mixer windows of the Mac app (their user agent carries MixingStationMac); /status counts them apart from tablets. */
const macWindows = new Set<WsConnection>();

// Device pages: each tablet shows at most one device; Live listens to the union of them
const pages = new Map<number, string>();
function sendPages(): void {
  const ids = [...new Set(pages.values())];
  for (const id of Object.keys(model.devs)) if (!ids.includes(id)) delete model.devs[id];
  live.send('/tm/d/watch', ids);
}

function broadcast(msg: ToTablet): void {
  if (!clients.size) return;
  const text = JSON.stringify(msg);
  for (const c of clients.keys()) c.send(text);
}

function sendSnapshot(c: WsConnection): void {
  const snap: Snapshot = { t: 'hello', live: model.live && !model.syncing, song: model.song, layout: model.layout,
    tracks: model.tracks, pos: model.pos, sel: model.sel, history, taper: model.taper, layers: model.layers, devs: model.devs,
    recent: model.recent, sets: model.sets, latched: [...latched.keys()], dim: Boolean(dim), selTrack: model.selTrack };
  c.send(JSON.stringify(snap));
}

function onTabletMessage(c: WsConnection, msg: ToBridge): void {
  const client = c.id;
  switch (msg.t) {
    case 'ping':
      c.send(JSON.stringify({ t: 'pong', ts: msg.ts, live: livePing.stats(), echo: liveEcho.samples.stats() } satisfies ToTablet));
      live.send('/tm/ping', ['hb']);
      break;
    case 'touch': touch(client, msg.id); break;
    case 'move': {
      const ref = params.get(msg.id);
      if (!ref) break;
      const v = Math.min(ref.param.max, Math.max(ref.param.min, msg.v));
      liveEcho.moved(msg.id, performance.now());
      live.send('/tm/p/set', [msg.id, v]);
      break;
    }
    case 'release': {
      const t = touches.get(msg.id);
      if (msg.latch && t && isRecording() && !latched.has(msg.id)) {
        latched.set(msg.id, t.client);
        broadcast({ t: 'latched', ids: [...latched.keys()] });
      } else if (!latched.has(msg.id)) release(msg.id);
      break;
    }
    case 'default': {
      const ref = params.get(msg.id);
      if (!ref || ref.param.q) break;
      const old = ref.param.v, oldS = ref.param.s;
      setParamGesture(msg.id, ref.param.d);
      setTimeout(() => {
        if (Math.abs(ref.param.v - old) < 1e-6) return;
        addHistory({ track: model.tracks[ref.track]?.name ?? '', what: ref.what, id: msg.id, kind: 'param',
          old, now: ref.param.v, oldS, nowS: ref.param.s, recorded: isRecording() });
      }, 80);
      break;
    }
    case 'track': {
      const t = model.tracks[msg.id];
      if (!t) break;
      if (msg.prop === 'fold') { live.send('/tm/t/set', [msg.id, 'fold_state', msg.v ? 1 : 0]); break; } // view only, no history
      const old = Boolean(t[msg.prop]);
      live.send('/tm/t/set', [msg.id, msg.prop, msg.v ? 1 : 0]);
      const label = msg.prop === 'mute' ? 'Activator' : msg.prop === 'solo' ? 'Solo' : 'Arm';
      // the activator is on when the track is not muted
      const show = (v: boolean) => msg.prop === 'mute' ? (v ? 'off' : 'on') : (v ? 'on' : 'off');
      addHistory({ track: t.name, what: label, id: msg.id, kind: 'track', prop: msg.prop,
        old: old ? 1 : 0, now: msg.v ? 1 : 0, oldS: show(old), nowS: show(msg.v), recorded: false });
      break;
    }
    case 'devOn': {
      const t = Object.values(model.tracks).find(x => x.devices.some(d => d.id === msg.id));
      const d = t?.devices.find(x => x.id === msg.id);
      if (!t || !d) break;
      live.send('/tm/d/on', [msg.id, msg.on ? 1 : 0]);
      addHistory({ track: t.name, what: d.name, id: msg.id, kind: 'device', old: d.on ? 1 : 0, now: msg.on ? 1 : 0,
        oldS: d.on ? 'on' : 'off', nowS: msg.on ? 'on' : 'off', recorded: false });
      break;
    }
    case 'devOpen': {
      const t = Object.values(model.tracks).find(x => x.devices.some(d => d.id === msg.id));
      const d = t?.devices.find(x => x.id === msg.id);
      live.request('/tm/d/open', [msg.id]).then(m => {
        const how = String(m.args[1]);
        const text = how === 'window' ? `Opened ${d?.name ?? 'plugin'} window on the computer`
          : how === 'closed' ? `Closed ${d?.name ?? 'plugin'} window`
          : how === 'device_view' ? `${d?.name ?? 'Device'} is shown in Live's Device View` : 'Device not found';
        c.send(JSON.stringify({ t: 'toast', text } satisfies ToTablet));
      }).catch(() => c.send(JSON.stringify({ t: 'toast', text: 'Live did not answer' } satisfies ToTablet)));
      break;
    }
    case 'dparams': live.send('/tm/d/params', [msg.id]); break;
    case 'selectTrack': if (model.tracks[msg.id]) live.send('/tm/t/select', [msg.id]); break;
    case 'returnAdd':
      if (model.layout.returns.length >= MAX_RETURNS) { c.send(JSON.stringify({ t: 'toast', text: `Live allows ${MAX_RETURNS} return tracks.` } satisfies ToTablet)); break; }
      live.send('/tm/r/add', [msg.name.slice(0, 40)]);
      break;
    case 'returnName': live.send('/tm/r/name', [msg.id, msg.name.slice(0, 40)]); break;
    case 'returnDel': {
      const name = model.tracks[msg.id]?.name;
      if (!name || !model.layout.returns.includes(msg.id)) break;
      live.send('/tm/r/del', [msg.id]);
      broadcast({ t: 'toast', text: `Deleted return ${name}. Undo in Live brings it back.` });
      break;
    }
    case 'page':
      if (msg.id) pages.set(client, msg.id); else pages.delete(client);
      sendPages();
      break;
    case 'pin': live.send('/tm/pin', [msg.id, msg.on ? 1 : 0]); break;
    case 'transport': transport(msg.action); break;
    case 'revert': revert(msg.n); break;
    case 'layers': live.send('/tm/data/layers', [JSON.stringify(msg.layers.slice(0, 16))]); break;
    case 'sets': live.send('/tm/data/sets', [JSON.stringify(msg.sets.slice(0, 16))]); break;
    case 'reenable': live.send('/tm/p/re_enable', [msg.id]); break;
    case 'dim': toggleDim(c); break;
    case 'simplify':
      simplifyEnvelope().then(text => c.send(JSON.stringify({ t: 'toast', text } satisfies ToTablet)));
      break;
  }
}

// ------------------------------------------------------------------ HTTP
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.ts': 'text/javascript; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
};
const tsCache = new Map<string, { mtime: number; code: string }>();

async function serveStatic(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const rel = normalize(decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
  const file = join(WEB_ROOT, rel);
  if (!file.startsWith(WEB_ROOT)) { res.writeHead(403).end(); return; }
  try {
    const st = await stat(file);
    const ext = extname(file);
    let body: string | Buffer;
    if (ext === '.ts') {
      const hit = tsCache.get(file);
      if (hit && hit.mtime === st.mtimeMs) body = hit.code;
      else {
        body = stripTypeScriptTypes(await readFile(file, 'utf8'), { mode: 'strip' });
        tsCache.set(file, { mtime: st.mtimeMs, code: body });
      }
    } else body = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[ext] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
  }
}

function onRequest(req: IncomingMessage, res: ServerResponse): void {
  // the Mac app asks this for the status it shows in its menus
  if (req.url === '/status') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
    res.end(JSON.stringify({ live: model.live && !model.syncing, tablets: clients.size - macWindows.size }));
    return;
  }
  serveStatic(req, res).catch(() => res.writeHead(500).end());
}

function onUpgrade(req: IncomingMessage, socket: Duplex): void {
  if (!req.url?.startsWith('/ws')) { socket.destroy(); return; }
  const c = acceptUpgrade(req, socket);
  if (!c) return;
  clients.set(c, c.id);
  if (String(req.headers['user-agent'] ?? '').includes('MixingStationMac')) macWindows.add(c);
  c.onMessage = text => {
    try { onTabletMessage(c, JSON.parse(text) as ToBridge); } catch (err) { console.warn('[tablet] bad message', err); }
  };
  c.onClose = () => { clients.delete(c); macWindows.delete(c); releaseClient(c.id); if (pages.delete(c.id)) sendPages(); };
  if (model.live && !model.syncing) sendSnapshot(c);
  else c.send(JSON.stringify({ t: 'live', connected: false } satisfies ToTablet));
}

await live.open();
await liveLoop();
// Only this Mac: tablets come in through adb reverse (to localhost), the Mac app's window is local too. Nobody else on
// the network can open the mixer or move anything in Live. Both loopbacks, since "localhost" may resolve to either.
const listen = (host: string, required: boolean): Promise<void> => new Promise((resolve, reject) => {
  const srv = createServer(onRequest);
  srv.on('upgrade', onUpgrade);
  srv.once('error', err => (required ? reject(err) : resolve())); // no IPv6 loopback: IPv4 alone is enough
  srv.listen(PORT, host, () => resolve());
});
await listen('127.0.0.1', true);
await listen('::1', false);
console.log(`Ableton Mixing Station bridge on http://localhost:${PORT} (this Mac only)`);
