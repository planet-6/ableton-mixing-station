// Phase 0 probes against the Mixing Station Remote Script. Usage: node tools/phase0/phase0.ts <command> [args]
import { LiveClient } from '../../bridge/src/live-client.ts';
import type { OscArg } from '../../bridge/src/osc.ts';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const now = () => performance.now();
const live = new LiveClient();

function stats(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: s.length, min: +s[0].toFixed(1), median: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1), max: +s[s.length - 1].toFixed(1) };
}

function pairs(args: OscArg[]): Record<string, OscArg> {
  const o: Record<string, OscArg> = {};
  for (let i = 0; i + 1 < args.length; i += 2) o[String(args[i])] = args[i + 1];
  return o;
}

async function songState() { return pairs((await live.request('/tm/song/state')).args); }
async function paramGet(t: string, p: string) {
  const [, , value, min, max, text, automation, name] = (await live.request('/tm/param/get', [t, p])).args;
  return { value: Number(value), min: Number(min), max: Number(max), text: String(text), automation: Number(automation), name: String(name) };
}
async function summary() {
  const a = (await live.request('/tm/set/summary')).args;
  const rows = [];
  for (let i = 0; i < a.length; i += 7) {
    rows.push({ ref: String(a[i]), kind: String(a[i + 1]), name: String(a[i + 2]), color: '#' + Number(a[i + 3]).toString(16).padStart(6, '0'),
      parent: String(a[i + 4]), devices: Number(a[i + 5]), arm: Number(a[i + 6]) });
  }
  return rows;
}
async function devices(t: string) {
  const a = (await live.request('/tm/track/devices', [t])).args;
  const rows = [];
  for (let i = 1; i < a.length; i += 6) {
    rows.push({ name: String(a[i]), className: String(a[i + 1]), type: Number(a[i + 2]), active: Number(a[i + 3]), params: Number(a[i + 4]), firstParam: String(a[i + 5]) });
  }
  return rows;
}
const dir = async (path: string) => (await live.request('/tm/debug/dir', [path])).args.map(String);

const AUTOMATION = ['none', 'playing', 'overridden'];

const commands: Record<string, (args: string[]) => Promise<void>> = {
  async ping(args) {
    const n = Number(args[0] ?? 100);
    const seq: number[] = [];
    for (let i = 0; i < n; i++) {
      const t0 = now();
      await live.request('/tm/ping', [`s${i}`]);
      seq.push(now() - t0);
    }
    console.log('sequential round trip ms', stats(seq));
    // spaced sends, like a fader at ~60 messages per second
    const spaced: number[] = [];
    await Promise.all(Array.from({ length: n }, async (_, i) => {
      await sleep(i * 16);
      const t0 = now();
      await live.request('/tm/ping', [`p${i}`], 5000);
      spaced.push(now() - t0);
    }));
    console.log('60 Hz stream round trip ms', stats(spaced));
  },

  async info() {
    console.log('song', await songState());
    const rows = await summary();
    console.table(rows);
    for (const r of rows) {
      const d = await devices(r.ref);
      if (d.length) { console.log(`devices on ${r.ref} ${r.name}`); console.table(d); }
    }
  },

  async probe() {
    for (const path of ['song', 'song.view', 'app.view', 'Live.Base', 'Live.PluginDevice', 'Live.DeviceParameter']) {
      console.log(`\n# ${path}\n${(await dir(path)).join(' ')}`);
    }
    for (const r of await summary()) {
      const list = await devices(r.ref);
      const i = list.findIndex(d => d.type !== undefined && /Plugin/i.test(d.className));
      if (i >= 0) {
        console.log(`\n# plugin device ${r.ref}:${i} (${list[i].name}, ${list[i].className})\n${(await dir(`device:${r.ref}:${i}`)).join(' ')}`);
        break;
      }
    }
    for (const name of ['Timer']) {
      try { console.log(`\n# Live.Base.${name}.__doc__\n${(await live.request('/tm/debug/doc', ['Live.Base', name])).args[1]}`); }
      catch (e) { console.log(`Live.Base.${name}: ${(e as Error).message}`); }
    }
  },

  // Time from a set command until Live's value listener reports it back
  async echo(args) {
    const [t, p] = [args[0] ?? 't0', args[1] ?? 'vol'];
    const orig = await paramGet(t, p);
    await live.request('/tm/param/listen', [t, p]);
    const lat: number[] = [];
    for (let i = 0; i < 40; i++) {
      const target = orig.value + (i % 2 ? -0.01 : 0.01);
      const t0 = now();
      const got = new Promise<void>(resolve => {
        const off = live.on('/tm/param/value', m => { if (m.args[0] === t && m.args[1] === p) { off(); resolve(); } });
      });
      live.send('/tm/param/set', [t, p, target]);
      await got;
      lat.push(now() - t0);
      await sleep(Math.random() * 100);
    }
    live.send('/tm/param/set', [t, p, orig.value]);
    live.send('/tm/param/unlisten', [t, p]);
    console.log(`set -> listener echo on ${t} ${p} ms`, stats(lat));
  },

  // Does a begin/end gesture pair become one undo step?
  async gesture(args) {
    const [t, p] = [args[0] ?? 't0', args[1] ?? 'vol'];
    type Mode = 'gesture' | 'undo step' | 'gesture + undo step' | 'nothing';
    const run = async (mode: Mode) => {
      const useGesture = mode.includes('gesture'), useStep = mode.includes('undo step');
      const v0 = (await paramGet(t, p)).value;
      if (useStep) live.send('/tm/song/call', ['begin_undo_step']);
      if (useGesture) live.send('/tm/param/begin_gesture', [t, p]);
      const steps = 30;
      for (let i = 1; i <= steps; i++) { live.send('/tm/param/set', [t, p, v0 - i * 0.005]); await sleep(40); }
      if (useGesture) live.send('/tm/param/end_gesture', [t, p]);
      if (useStep) live.send('/tm/song/call', ['end_undo_step']);
      await sleep(350);
      const v1 = (await paramGet(t, p)).value;
      await live.request('/tm/song/call', ['undo']);
      await sleep(300);
      const v2 = (await paramGet(t, p)).value;
      const stepsUndone = Math.round((v2 - v1) / 0.005);
      console.log(`${mode}: start ${v0.toFixed(4)}, after moves ${v1.toFixed(4)}, after one undo ${v2.toFixed(4)} -> ` +
        (Math.abs(v2 - v0) < 1e-3 ? 'whole move undone in one step' : `one undo reverted ${stepsUndone} of ${steps} moves`));
      live.send('/tm/param/set', [t, p, v0]);
      await sleep(300);
    };
    for (const mode of ['gesture', 'undo step', 'gesture + undo step', 'nothing'] as Mode[]) await run(mode);
  },

  async device(args) {
    const t = args[0] ?? 't0', d = Number(args[1] ?? 0);
    const before = (await devices(t))[d];
    console.log('before', before);
    live.send('/tm/param/set', [t, `d${d}.p0`, 0]);
    await sleep(300);
    console.log('after Device On = 0', (await devices(t))[d]);
    live.send('/tm/param/set', [t, `d${d}.p0`, before.active ? 1 : 0]);
    await sleep(300);
    console.log('restored', (await devices(t))[d]);
  },

  async select(args) {
    const t = args[0] ?? 't0', d = Number(args[1] ?? 0);
    console.log((await live.request('/tm/view/select_device', [t, d])).args);
  },

  async selparam(args) {
    const seconds = Number(args[0] ?? 30);
    console.log(`Touch parameters in Live for ${seconds} s (devices, mixer, plugin windows)...`);
    live.on('/tm/view/selected_parameter', m => console.log(new Date().toISOString().slice(11, 23), m.args));
    console.log('current', (await live.request('/tm/view/listen/selected_parameter')).args);
    await sleep(seconds * 1000);
  },

  // Records a multi-fader automation pass into the arrangement. Changes the set.
  async record(args) {
    if (!args.includes('--yes')) { console.log('This writes automation into the open set. Run with --yes on a test set.'); return; }
    const targets = args.filter(a => /^[tr]\d+$|^m$/.test(a));
    const refs = targets.length ? targets : ['t0', 't1'];
    const rows = await summary();
    if (rows.some(r => r.arm === 1)) { console.log('A track is armed; disarm all tracks so no audio or MIDI is recorded.'); return; }
    const s0 = await songState();
    if (s0.is_playing) { console.log('Stop the transport first.'); return; }
    const orig = await Promise.all(refs.map(t => paramGet(t, 'vol')));
    console.log('before', refs.map((t, i) => `${t} ${orig[i].text} automation=${AUTOMATION[orig[i].automation]}`));

    await live.request('/tm/song/set', ['session_automation_record', 1]);
    await live.request('/tm/song/set', ['record_mode', 1]);
    await live.request('/tm/song/call', ['start_playing']);
    await sleep(600);
    // several "fingers" at once, each its own gesture
    refs.forEach(t => live.send('/tm/param/begin_gesture', [t, 'vol']));
    const t0 = now();
    while (now() - t0 < 3000) {
      const ph = (now() - t0) / 1000;
      refs.forEach((t, i) => live.send('/tm/param/set', [t, 'vol', 0.55 + 0.25 * Math.sin(2 * Math.PI * (ph * 0.7 + i * 0.25))]));
      await sleep(16);
    }
    refs.forEach(t => live.send('/tm/param/end_gesture', [t, 'vol']));
    await sleep(500);
    await live.request('/tm/song/call', ['stop_playing']);
    await live.request('/tm/song/set', ['record_mode', 0]);
    await live.request('/tm/song/set', ['session_automation_record', Number(s0.session_automation_record)]);
    await sleep(400);
    const after = await Promise.all(refs.map(t => paramGet(t, 'vol')));
    console.log('after recording', refs.map((t, i) => `${t} automation=${AUTOMATION[after[i].automation]}`));

    // Moving an automated parameter while not recording should override it
    live.send('/tm/param/set', [refs[0], 'vol', 0.3]);
    await sleep(400);
    const over = await paramGet(refs[0], 'vol');
    console.log(`after manual move of ${refs[0]}: automation=${AUTOMATION[over.automation]}, song.re_enable_automation_enabled=${(await songState()).re_enable_automation_enabled}`);
    await live.request('/tm/song/call', ['re_enable_automation']);
    await sleep(400);
    console.log(`after re_enable_automation: ${refs[0]} automation=${AUTOMATION[(await paramGet(refs[0], 'vol')).automation]}`);
    console.log('The recorded automation stays in the set. Undo it in Live or close the set without saving.');
  },
};

const [cmd, ...rest] = process.argv.slice(2);
if (!cmd || !commands[cmd]) {
  console.log(`commands: ${Object.keys(commands).join(', ')}`);
  process.exit(cmd ? 1 : 0);
}
await live.open();
try {
  await live.request('/tm/ping', ['hello'], 1500);
} catch {
  console.error('No answer from Live on port 11030. Is Mixing Station selected as a Control Surface in Live?');
  live.close();
  process.exit(2);
}
try {
  await commands[cmd](rest);
} finally {
  live.close();
}
