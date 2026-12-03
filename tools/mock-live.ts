// Stand-in for the Mixing Station Remote Script, for UI work without Live: a small set with EQ Eight, Compressor,
// Utility, a compressor plugin and a plugin that shares no parameters (soothe3 before Configure).
// Usage: node tools/mock-live.ts   (then start the bridge as usual; stop this before opening Live)
import dgram from 'node:dgram';
import { decode, encodeDatagrams, PartJoiner } from '../bridge/src/osc.ts';
import type { OscArg } from '../bridge/src/osc.ts';

const LISTEN = 11030, REPLY = 11031;
const sock = dgram.createSocket('udp4');
// long texts go out in parts and come in as parts, exactly as with the Remote Script (see osc.ts)
const out = (address: string, args: OscArg[] = []) => { for (const b of encodeDatagrams(address, args)) sock.send(b, REPLY, '127.0.0.1'); };
const emit = (e: string, fields: Record<string, unknown> = {}) => out('/tm/ev', [JSON.stringify({ ...fields, e })]);
const parts = new PartJoiner();

type P = { id: string; name: string; v: number; s: string; min: number; max: number; d: number; a: 0 | 1 | 2; q: boolean; items?: string[]; fmt: (v: number) => string };
let n = 0;
const all = new Map<string, P>();
function prm(name: string, v: number, fmt: (v: number) => string, o: Partial<P> = {}): P {
  const p: P = { id: `P${(++n).toString(16)}`, name, v, s: '', min: 0, max: 1, d: v, a: 0, q: false, fmt, ...o };
  p.s = fmt(p.v);
  all.set(p.id, p);
  return p;
}
const choice = (name: string, items: string[], i: number) => prm(name, i, v => items[Math.round(v)] ?? '', { q: true, max: items.length - 1, items });
const toggle = (name: string, on: boolean) => choice(name, ['Off', 'On'], on ? 1 : 0);
const db = (lo: number, hi: number, digits = 1) => (v: number) => `${(lo + v * (hi - lo)).toFixed(digits)} dB`;
const hz = (lo: number, hi: number) => (v: number) => { const f = lo * (hi / lo) ** v; return f >= 1000 ? `${(f / 1000).toFixed(2)} kHz` : `${f.toFixed(0)} Hz`; };
const ms = (lo: number, hi: number) => (v: number) => `${(lo * (hi / lo) ** v).toFixed(v < 0.5 ? 2 : 1)} ms`;
const pct = (v: number) => `${Math.round(v * 100)} %`;
const plain = (lo: number, hi: number, digits = 2) => (v: number) => (lo + v * (hi - lo)).toFixed(digits);

// Live's volume taper, roughly
const TAPER: [number, number][] = [[0, -70], [0.1, -48], [0.2, -36], [0.3, -27], [0.4, -20], [0.5, -14.5], [0.6, -10], [0.7, -6], [0.775, -3], [0.85, 0], [1, 6]];
const volText = (v: number) => {
  if (v <= 0.0005) return '-inf dB';
  for (let i = 1; i < TAPER.length; i++) {
    const [x1, y1] = TAPER[i], [x0, y0] = TAPER[i - 1];
    if (v <= x1) return `${(y0 + (y1 - y0) * (v - x0) / (x1 - x0)).toFixed(1)} dB`;
  }
  return '6.0 dB';
};
const vol = (v = 0.85) => prm('Track Volume', v, volText, { d: 0.85 });
const pan = () => prm('Track Panning', 0, v => (Math.abs(v) < 0.01 ? 'C' : `${Math.round(Math.abs(v) * 50)}${v < 0 ? 'L' : 'R'}`), { min: -1, max: 1, d: 0 });
const sendP = (v = 0) => prm('Send', v, volText, { d: 0 });

type D = { id: string; name: string; cls: string; cdn: string; k: 'live' | 'plugin' | 'rack'; on: P; params: P[] };
let dn = 0;
function dev(name: string, cls: string, cdn: string, k: D['k'], params: P[]): D {
  return { id: `D${(++dn).toString(16)}`, name, cls, cdn, k, on: toggle('Device On', true), params };
}

const eqTypes = ['Low Cut 48', 'Low Cut 12', 'Low Shelf', 'Bell', 'Notch', 'High Shelf', 'High Cut 12', 'High Cut 48'];
function eq8(name: string): D {
  const bands: [boolean, number, number, number, number][] = [
    [true, 0, 0.18, 0.5, 0.2], [true, 2, 0.25, 0.62, 0.3], [true, 3, 0.45, 0.4, 0.45], [false, 3, 0.55, 0.5, 0.3],
    [true, 3, 0.7, 0.6, 0.5], [false, 3, 0.78, 0.5, 0.3], [true, 5, 0.85, 0.58, 0.3], [false, 7, 0.95, 0.5, 0.3]];
  const ps: P[] = [];
  bands.forEach(([on, type, f, g, q], i) => {
    const b = i + 1;
    ps.push(toggle(`${b} Filter On A`, on), choice(`${b} Filter Type A`, eqTypes, type), prm(`${b} Frequency A`, f, hz(10, 22000)),
      prm(`${b} Gain A`, g, db(-15, 15), { d: 0.5 }), prm(`${b} Q A`, q, plain(0.1, 18 ** 0.5 * 4.24, 2)));
  });
  bands.forEach((_, i) => { const b = i + 1; ps.push(toggle(`${b} Filter On B`, false), prm(`${b} Frequency B`, 0.5, hz(10, 22000)), prm(`${b} Gain B`, 0.5, db(-15, 15))); });
  ps.push(prm('Output Gain', 0.5, db(-12, 12)), prm('Scale', 1, pct, { max: 2 }), toggle('Adaptive Q', true),
    choice('Mode', ['Stereo', 'L/R', 'M/S'], 0), choice('Edit Mode', ['A', 'B'], 0), toggle('Oversampling', false));
  return dev(name, 'Eq8', 'EQ Eight', 'live', ps);
}
function compressor(name: string): D {
  return dev(name, 'Compressor2', 'Compressor', 'live', [
    prm('Threshold', 0.62, db(-60, 0)), prm('Ratio', 0.3, v => `${(1 + v * 9).toFixed(2)} : 1`), prm('Expansion Ratio', 0, plain(1, 2)),
    prm('Attack', 0.3, ms(0.01, 1000)), prm('Release', 0.4, ms(1, 3000)), toggle('Auto Release On/Off', false),
    prm('Output Gain', 0.5, db(-36, 36)), toggle('Makeup', true), prm('Dry/Wet', 1, pct), choice('Model', ['Peak', 'RMS', 'Expand'], 0),
    prm('Knee', 0.33, db(0, 18)), choice('LookAhead', ['0 ms', '1 ms', '10 ms'], 1), toggle('S/C On', false), prm('S/C Gain', 0.5, db(-24, 24)),
    prm('S/C Mix', 0, pct), toggle('S/C EQ On', false), choice('S/C EQ Type', eqTypes.slice(1, 7), 2), prm('S/C EQ Freq', 0.4, hz(30, 15000)),
    prm('S/C EQ Q', 0.3, plain(0.1, 12)), prm('S/C EQ Gain', 0.5, db(-15, 15)), toggle('S/C Listen', false), choice('Env Mode', ['Lin', 'Log'], 1)]);
}
function utility(): D {
  return dev('Utility', 'StereoGain', 'Utility', 'live', [toggle('Left Inv', false), toggle('Right Inv', false),
    choice('Channel Mode', ['Left', 'Stereo', 'Right', 'Swap'], 1), prm('Stereo Width', 0.25, v => `${Math.round(v * 400)} %`),
    toggle('Mono', false), toggle('Bass Mono', false), prm('Bass Freq', 0.3, hz(50, 500)), prm('Balance', 0.5, plain(-50, 50, 0)),
    prm('Gain', 0.5, db(-35, 35)), toggle('Mute', false), toggle('DC Filter', false)]);
}
function proC(): D {
  return dev('Pro-C 2', 'AuPluginDevice', 'Pro-C 2', 'plugin', [
    choice('Style', ['Clean', 'Classic', 'Opto', 'Vocal', 'Mastering', 'Bus', 'Punch', 'Pumping'], 3), prm('Threshold', 0.6, db(-60, 0, 2)),
    prm('Ratio', 0.2, v => `${(1 + v * 99).toFixed(2)}:1`), prm('Knee', 0.4, db(0, 72)), prm('Range', 1, db(0, 60)),
    prm('Attack', 0.3, ms(0.005, 250)), prm('Release', 0.4, ms(10, 2500)), prm('Lookahead', 0, ms(0.01, 20)), prm('Hold', 0, ms(0.01, 500)),
    prm('Output Level', 0.5, db(-36, 36)), prm('Dry Level', 0, db(-60, 36)), prm('Wet Level', 0.62, db(-36, 36)), toggle('Auto Gain', false)]);
}


// One device per screen family, with the parameter names Live reports for them in Gregor's sets.
function plug(name: string, cdn: string, ps: P[]): D { return dev(name, 'AuPluginDevice', cdn, 'plugin', ps); }
const sslChannel = () => plug('SSLChannel Stereo', 'SSLChannel Stereo', [
  toggle('Analog', true), prm('CompThresh', 0.7, db(-20, 10)), prm('CompRatio', 0.3, x => `${(1 + x * 19).toFixed(1)}:1`), toggle('CompFast', false),
  prm('CompRelease', 0.4, x => `${(0.1 + x * 3.9).toFixed(2)} s`), prm('ExpThresh', 0.2, db(-30, 10)), prm('ExpRange', 0.5, db(0, 40)), toggle('ExpGate', false),
  prm('HP Frq', 0.25, hz(16, 350)), prm('LP Frq', 1, x => (x > 0.98 ? 'Off' : hz(3000, 22000)(x))),
  prm('LF Gain', 0.62, db(-15, 15)), prm('LF Frq', 0.35, hz(40, 600)), choice('LF Type', ['Shelf', 'Bell'], 0),
  prm('LMF Gain', 0.38, db(-15, 15)), prm('LMF Frq', 0.4, hz(200, 2500)), prm('LMF Q', 0.4, plain(0.5, 2.5)),
  prm('HMF Gain', 0.6, db(-15, 15)), prm('HMF Frq', 0.5, hz(600, 7000)), prm('HMF Q', 0.3, plain(0.5, 2.5)),
  choice('HF Type', ['Shelf', 'Bell'], 0), prm('HF Gain', 0.58, db(-15, 15)), prm('HF Frq', 0.6, hz(1500, 16000)),
  prm('Gain', 0.5, db(-20, 20)), prm('InputLevel', 0.5, db(-20, 20)), toggle('PhaseReverse', false)]);
const claDrums = () => plug('CLA Drums Stereo', 'CLA Drums Stereo', [
  choice('Drum Mode', ['Push', 'Wide', 'Tight'], 0), prm('Sensitivity', 0.6, db(-12, 12)), toggle('Phase Reverse', false), prm('Balance', 0.5, plain(-50, 50, 0)),
  prm('Bass', 0.55, db(-10, 10)), choice('Bass Color', ['Sub', 'Lower', 'Upper'], 0), prm('Treble', 0.6, db(-10, 10)), choice('Treble Color', ['Bite', 'Top', 'Roof'], 1),
  prm('Compress', 0.7, pct), choice('Compress Color', ['Push', 'Spank', 'Wall'], 0), prm('Reverb', 0.35, pct), choice('Reverb Color', ['Room', 'Hall', 'Chamber'], 0),
  prm('Gate', 0.2, pct), choice('Gate Color', ['Tight', 'Medium', 'Loose'], 0), prm('Delay', 0.1, pct), choice('Delay Color', ['Slap', 'Eighth', 'Quarter'], 0),
  prm('Output', 0.5, db(-24, 24))]);
const silencer = () => plug('Silencer', 'Silencer', [choice('Mode', ['Gate', 'Debleed'], 0), toggle('Sidechain', false), prm('Debleed', 0.5, pct),
  prm('Reduction', 0.6, db(0, 60)), prm('Length', 0.4, ms(5, 2000)), prm('Threshold', 0.45, db(-80, 0)), prm('Ghost', 0.2, pct), prm('Output Gain', 0.5, db(-24, 24))]);
const atlas = () => plug('Atlas Reverb Stereo', 'Atlas Reverb Stereo', [prm('Pre Delay', 0.1, ms(0.5, 250)), prm('Decay', 0.25, x => `${(0.2 + x * 9.8).toFixed(2)} s`),
  prm('Reverb Mix', 0.25, pct), prm('Output', 0.5, db(-24, 24)), prm('Damping Low Ratio', 0.5, pct), prm('Damping Low Freq', 0.3, hz(50, 1000)),
  prm('Damping High Ratio', 0.5, pct), prm('Damping High Freq', 0.6, hz(1000, 20000)), prm('EQ Low-F Freq', 0.3, hz(20, 1000)), prm('EQ Low-F Gain', 0.5, db(-12, 12)),
  prm('EQ Hi-F Freq', 0.7, hz(1000, 20000)), prm('EQ Hi-F Gain', 0.5, db(-12, 12)), prm('Size', 0.7, pct), prm('Density', 0.6, pct), prm('Depth', 0.3, pct),
  prm('Ducker Threshold', 0.5, db(-60, 0)), prm('Ducker Range', 0.3, db(0, 24)), prm('Ducker Release', 0.4, ms(10, 2000)), toggle('Ducker On', false), prm('Width', 0.5, x => `${Math.round(x * 200)} %`)]);
const spaceRider = () => plug('Space Rider Stereo', 'Space Rider Stereo', [choice('Reverb Type', ['Plate', 'Hall', 'Room'], 0), toggle('Rider On/Off', true),
  prm('Rider Attack', 0.3, ms(1, 200)), prm('Rider Release', 0.4, ms(10, 2000)), prm('Rider Sensitivity', 0.5, pct), choice('Chorus Type', ['Wide', 'Deep'], 0),
  toggle('Ping Pong', false), prm('Chorus Input', 0.3, pct), prm('Chorus Width', 0.6, pct), prm('Chorus Intensity', 0.4, pct), prm('To Delay', 0.4, pct),
  prm('Delay Input', 0.5, pct), prm('Delay High Pass', 0.2, hz(20, 2000)), prm('Delay Low Pass', 0.8, hz(2000, 20000)), prm('Delay Fdbk', 0.35, pct),
  prm('To Reverb', 0.6, pct), prm('Reverb Input', 0.5, pct), prm('Reverb High Pass', 0.2, hz(20, 2000)), prm('Reverb Low Pass', 0.8, hz(2000, 20000)),
  prm('Reverb Decay Time', 0.2, x => `${(0.2 + x * 9.8).toFixed(2)} s`), prm('Reverb Pre Delay', 0.1, ms(0.5, 250)), prm('Reverb Damping', 0.5, pct),
  prm('Mix', 0.3, pct), prm('Output Gain', 0.5, db(-24, 24)), toggle('Chorus Bypass', false), toggle('Delay Bypass', false), toggle('Reverb Bypass', false)]);
const proL = () => plug('Pro-L 2', 'Pro-L 2', [prm('Gain', 0.2, db(0, 30)), prm('Lookahead', 0.2, ms(0.1, 5)), prm('Attack', 0.1, ms(0.01, 10)), prm('Release', 0.3, ms(1, 1000)),
  prm('Channel Link Transients', 0.75, pct), prm('Channel Link Release', 1, pct), choice('Dithering', ['Off', '16', '24'], 0), prm('Output Level', 0.97, db(-30, 0))]);
const freeClip = () => plug('Free Clip 2', 'Free Clip 2', [prm('In Gain', 0.6, db(-24, 24)), prm('Ceiling', 0.97, db(-24, 0)), choice('Wave Type', ['Hard', 'Smooth', 'Tanh', 'Sine'], 1),
  choice('Oversampling Factor', ['1x', '2x', '4x', '8x'], 2), prm('Out Gain', 0.5, db(-24, 24)), choice('Post Clip Type', ['None', 'Hard'], 1)]);
const u1176 = () => plug('UADx 1176 FET Compressor', 'UADx 1176 FET Compressor', [prm('Input', 0.55, plain(0, 48, 0)), prm('Output', 0.45, plain(0, 48, 0)),
  prm('Attack', 0.45, plain(1, 7, 1)), prm('Release', 0.7, plain(1, 7, 1)), choice('Ratio', ['4:1', '8:1', '12:1', '20:1', 'All'], 0), choice('Meter', ['GR', '+4', '+8', 'Off'], 0), toggle('Power', true)]);
const imager = () => plug('Ozone 11 Imager', 'Ozone 11 Imager', [prm('GAIN: Input L (Unlocked)', 0.5, db(-12, 12)), prm('GAIN: Output L (Unlocked)', 0.5, db(-12, 12)),
  toggle('IMG: Bypass', false), prm('IMG: Global Amount', 1, pct), toggle('IMG: Stereo/Main Enable Stereoizer', false),
  prm('IMG: Stereo/Main Band 1 Width Percent', 0.4, x => `${Math.round(x * 200 - 100)} %`), prm('IMG: Stereo/Main Band 2 Width Percent', 0.5, x => `${Math.round(x * 200 - 100)} %`),
  prm('IMG: Stereo/Main Band 3 Width Percent', 0.6, x => `${Math.round(x * 200 - 100)} %`), prm('IMG: Stereo/Main Band 4 Width Percent', 0.7, x => `${Math.round(x * 200 - 100)} %`)]);
const anina = () => plug('ANINA', 'ANINA', [prm('Amount', 0.42, pct), prm('Attack', 0.25, ms(0.1, 100)), prm('Release', 0.45, ms(10, 1000)), toggle('Freeze', false), toggle('Sidechain', false),
  toggle('Delta', false), choice('Blocksize', ['256', '512', '1024'], 1), prm('Tilt Amount', 0.5, db(-6, 6)), prm('Gain In', 0.5, db(-24, 24)), prm('Gain Out', 0.5, db(-24, 24)),
  toggle('Toggle Overlay', true), prm('Low Cut', 0.25, hz(20, 20000)), prm('High Cut', 0.85, hz(20, 20000)), prm('Gate Amount', 0, pct)]);
const proDS = () => plug('Pro-DS', 'Pro-DS', [choice('Mode', ['Single Vocal', 'Allround'], 0), prm('Threshold', 0.55, db(-60, 0)), prm('Range', 0.3, db(0, 24)), prm('Stereo Link', 1, pct),
  prm('Lookahead', 0.3, ms(0.1, 15)), prm('High-Pass Frequency', 0.75, hz(20, 20000)), prm('Low-Pass Frequency', 0.92, hz(20, 20000)), prm('Input Level', 0.5, db(-24, 24)), prm('Output Level', 0.5, db(-24, 24))]);
const autoPan = () => dev('Auto Pan-Tremolo', 'AutoPan', 'Auto Pan-Tremolo', 'live', [choice('Mode', ['Panning', 'Tremolo'], 0), prm('LFO Amount', 0.6, pct),
  choice('LFO Wave', ['Sine', 'Triangle', 'Saw', 'Square'], 1), toggle('LFO Invert', false), prm('LFO Freq', 0.3, x => `${(0.01 + x * 10).toFixed(2)} Hz`), prm('LFO Phase', 0.5, x => `${Math.round(x * 360)}°`)]);
const decap = () => plug('Decapitator', 'Decapitator', [prm('Drive', 0.6, plain(0, 10, 1)), choice('Style', ['A', 'E', 'N', 'T', 'P'], 0), prm('Tone', 0.5, plain(-5, 5, 1)),
  prm('Low Cut', 0.1, hz(20, 500)), prm('High Cut', 0.9, hz(2000, 20000)), toggle('Punish', false), prm('Mix', 0.6, pct), prm('Output', 0.4, db(-24, 24))]);
const echoBoy = () => plug('EchoBoy', 'EchoBoy', [prm('Echo Time', 0.25, ms(1, 2000)), prm('Feedback', 0.4, pct), prm('Saturation', 0.3, pct), choice('Style', ['Tape', 'Space', 'Analog'], 0),
  prm('Input', 0.5, db(-24, 24)), prm('Output', 0.5, db(-24, 24)), prm('Mix', 0.3, pct)]);
const rack = () => dev('CLICK_Device', 'AudioEffectGroupDevice', 'Audio Effect Rack', 'rack', [prm('Accent', 0.6, pct), toggle("4th's", true), toggle("8th's", false),
  choice('Click Type', ['Wood', 'Beep', 'Cow'], 0), prm('Click Volume', 0.7, db(-24, 0)), choice('Counts Type', ['Voice', 'Off'], 0), prm('Counts Volume', 0.55, db(-24, 0)),
  ...[9, 10, 11, 12, 13, 14, 15, 16].map(i => prm(`Macro ${i}`, 0, pct)), choice('Chain Selector', ['1', '2'], 0)]);
const glue = () => dev('Glue Compressor', 'GlueCompressor', 'Glue Compressor', 'live', [prm('Threshold', 0.6, db(-40, 0)), prm('Range', 1, db(0, 70)), prm('Output', 0.5, db(-24, 24)),
  choice('Attack', ['0.01 ms', '0.1 ms', '0.3 ms', '1 ms', '3 ms', '10 ms', '30 ms'], 3), choice('Ratio', ['2', '4', '10'], 0), choice('Release', ['0.1 s', '0.2 s', '0.4 s', '0.6 s', '0.8 s', '1.2 s', 'Auto'], 6),
  prm('Dry/Wet', 1, pct), toggle('Peak Clip In', false), toggle('S/C On', false), prm('S/C Gain', 0.5, db(-24, 24)), prm('S/C Mix', 0, pct)]);
const multiband = () => dev('Multiband Dynamics', 'MultibandDynamics', 'Multiband Dynamics', 'live', [prm('Low-Mid Crossover', 0.25, hz(20, 20000)), prm('Mid-High Crossover', 0.62, hz(20, 20000)),
  prm('Amount', 1, pct), prm('Time', 0.5, pct), prm('Output Gain', 0.5, db(-24, 24)), prm('Dry/Wet', 1, pct),
  ...['Low', 'Mid', 'High'].flatMap(b => [prm(`Above Threshold (${b})`, 0.6, db(-60, 0)), prm(`Above Ratio (${b})`, 0.3, x => `${(1 + x * 9).toFixed(2)} : 1`), prm(`Input Gain (${b})`, 0.5, db(-24, 24))])]);
const reverbLive = () => dev('Reverb', 'Reverb', 'Reverb', 'live', [prm('Predelay', 0.15, ms(0.5, 250)), toggle('In Lo Cut On', true), prm('Decay Time', 0.3, x => `${(0.2 + x * 9.8).toFixed(2)} s`),
  prm('Room Size', 0.6, plain(0.2, 500, 1)), prm('Stereo Image', 0.8, x => `${Math.round(x * 120)}°`), prm('Diffusion', 0.5, pct), prm('Dry/Wet', 0.3, pct), toggle('Freeze On', false)]);
const alterBoy = () => plug('Little AlterBoy', 'Little AlterBoy', [prm('Pitch', 0.62, x => `${Math.round(x * 24 - 12)} st`), prm('Formant', 0.5, plain(-12, 12, 1)), toggle('Robot', false),
  prm('Drive', 0, plain(0, 10, 1)), prm('Output', 0.5, db(-24, 24)), prm('Mix', 1, pct)]);
type T = { id: string; kind: string; name: string; color: string; parent: string | null; vol: P; pan: P; sends: P[]; devices: D[]; mute?: boolean; solo?: boolean; arm: boolean | null; pins?: Set<string> };
const tracks: T[] = [
  { id: 'T1', kind: 'audio', name: 'Kick', color: '#ff3a34', parent: null, vol: vol(0.8), pan: pan(), sends: [sendP(0.2)], devices: [eq8('Kick EQ'), compressor('Kick Comp'), proC()], mute: false, solo: false, arm: false },
  { id: 'T2', kind: 'audio', name: 'Lead Vocal', color: '#5480e4', parent: null, vol: vol(0.78), pan: pan(), sends: [sendP(0.5)], devices: [dev('soothe3', 'AuPluginDevice', 'soothe3', 'plugin', []), utility(), eq8('Vox EQ')], mute: false, solo: false, arm: false },
  { id: 'T5', kind: 'audio', name: 'Snare', color: '#f5a623', parent: null, vol: vol(0.8), pan: pan(), sends: [sendP(0.3)], devices: [sslChannel(), silencer(), claDrums(), glue()], mute: false, solo: false, arm: false },
  { id: 'T6', kind: 'audio', name: 'Gtr', color: '#7ed36b', parent: null, vol: vol(0.75), pan: pan(), sends: [sendP(0.1)], devices: [autoPan(), decap(), echoBoy(), alterBoy(), plug('InTrigger Stereo', 'InTrigger Stereo', []), plug('Harmony Engine', 'Harmony Engine', [])], mute: false, solo: false, arm: false },
  { id: 'T7', kind: 'audio', name: 'Vox Bus', color: '#c46be0', parent: null, vol: vol(0.8), pan: pan(), sends: [sendP(0.4)], devices: [anina(), proDS(), spaceRider(), multiband(), rack()], mute: false, solo: false, arm: false },
  { id: 'T8', kind: 'audio', name: 'Mix Bus', color: '#9aa4b1', parent: null, vol: vol(0.85), pan: pan(), sends: [], devices: [u1176(), imager(), freeClip(), proL(), plug('Youlean Loudness Meter 2', 'Youlean Loudness Meter 2', [])], mute: false, solo: false, arm: false },
  // plain tracks so the mixer looks like a real set
  { id: 'T9', kind: 'audio', name: 'Hats', color: '#ffd23f', parent: null, vol: vol(0.68), pan: pan(), sends: [sendP(0.15)], devices: [eq8('Hats EQ')], mute: false, solo: false, arm: false },
  { id: 'T10', kind: 'audio', name: 'OH', color: '#e8c547', parent: null, vol: vol(0.72), pan: pan(), sends: [sendP(0.25)], devices: [eq8('OH EQ'), compressor('OH Comp')], mute: false, solo: false, arm: false },
  { id: 'T11', kind: 'audio', name: 'Bass', color: '#ff8a3d', parent: null, vol: vol(0.79), pan: pan(), sends: [], devices: [eq8('Bass EQ'), compressor('Bass Comp'), utility()], mute: false, solo: false, arm: false },
  { id: 'T12', kind: 'audio', name: 'Keys', color: '#4fb0a5', parent: null, vol: vol(0.7), pan: pan(), sends: [sendP(0.35)], devices: [eq8('Keys EQ')], mute: false, solo: false, arm: false },
  { id: 'T13', kind: 'audio', name: 'Pad', color: '#6c8cff', parent: null, vol: vol(0.62), pan: pan(), sends: [sendP(0.55)], devices: [eq8('Pad EQ'), utility()], mute: false, solo: false, arm: false },
  { id: 'T14', kind: 'audio', name: 'BV', color: '#8f7ae5', parent: null, vol: vol(0.66), pan: pan(), sends: [sendP(0.6)], devices: [eq8('BV EQ'), compressor('BV Comp')], mute: false, solo: false, arm: false },
  { id: 'T3', kind: 'return', name: 'A-Reverb', color: '#3fc5c5', parent: null, vol: vol(), pan: pan(), sends: [], devices: [atlas(), reverbLive()], mute: false, solo: false, arm: null },
  { id: 'T4', kind: 'master', name: 'Main', color: '#bfbfbf', parent: null, vol: vol(), pan: pan(), sends: [], devices: [], arm: null },
];
const json = (p: P) => ({ id: p.id, name: p.name, v: p.v, s: p.s, min: p.min, max: p.max, d: p.d, a: p.a, q: p.q });
// shown parameters, as the Remote Script reports them: automated ones plus pinned ones
const shownParams = (t: T) => t.devices.flatMap(d => d.params.filter(p => p.a || t.pins?.has(p.id))
  .map(p => ({ ...json(p), dev: d.id, devName: d.name, pin: Boolean(t.pins?.has(p.id)) })));
const trackJson = (t: T) => ({ id: t.id, kind: t.kind, name: t.name, color: t.color, parent: t.parent, vol: json(t.vol), pan: json(t.pan),
  sends: t.sends.map(json), params: shownParams(t), arm: t.arm, ...(t.kind === 'master' ? {} : { mute: t.mute, solo: t.solo, mutedViaSolo: false }),
  devices: t.devices.map(d => ({ id: d.id, name: d.name, cls: d.cls, k: d.k, on: d.on.v > 0.5, onP: d.on.id })) });
// a few parameters with automation, one of them overridden, and a couple pinned
const byName = (t: T, dev: string, name: string) => t.devices.find(d => d.name === dev)?.params.find(p => p.name === name) as P;
byName(tracks[0], 'Kick Comp', 'Threshold').a = 1;
tracks[1].vol.a = 1; // volume automation on Lead Vocal
byName(tracks[0], 'Kick EQ', '2 Gain A').a = 2;
tracks[0].pins = new Set([byName(tracks[0], 'Kick EQ', '2 Gain A').id, byName(tracks[0], 'Pro-C 2', 'Ratio').id]);
tracks[1].pins = new Set([byName(tracks[1], 'Utility', 'Stereo Width').id]);
// MOCK_BIG=1: every EQ Eight parameter on Kick automated, so its track event is far over one UDP datagram
if (process.env.MOCK_BIG === '1') for (const p of tracks[0].devices[0].params) p.a = 1;
const devices = new Map(tracks.flatMap(t => t.devices.map(d => [d.id, { d, t }] as const)));
const song = { is_playing: false, record_mode: false, session_automation_record: false, re_enable_automation_enabled: false,
  arrangement_overdub: false, loop: false, metronome: false, tempo: 120, signature_numerator: 4, signature_denominator: 4, can_undo: true, can_redo: false };
let pages: string[] = [];
let rn = 0;
let selTrack: string | null = 'T1';
let layersText = '[]', setsText = '[]';
let pos = 64;
const ownerOf = (id: string) => { for (const t of tracks) for (const d of t.devices) if (d.params.some(p => p.id === id)) return { t, d }; return null; };

function sendPages(): void {
  for (const id of pages) {
    const x = devices.get(id);
    if (!x) { emit('devGone', { id }); continue; }
    emit('dev', { id, track: x.t.id, name: x.d.name, cls: x.d.cls, cdn: x.d.cdn,
      params: x.d.params.map(p => ({ ...json(p), ...(p.items ? { items: p.items } : {}) })) });
  }
}
function sync(): void {
  emit('song', { full: true, ...song });
  for (const t of tracks) emit('track', trackJson(t));
  const returns = tracks.filter(t => t.kind === 'return');
  emit('layout', { tracks: ['T1', 'T5', 'T9', 'T10', 'T11', 'T6', 'T12', 'T13', 'T2', 'T14', 'T7', 'T8'], returns: returns.map(t => t.id), master: 'T4', returnNames: returns.map(t => t.name) });
  emit('taper', { vol: Array.from({ length: 101 }, (_, i) => volText(i / 100)), send: Array.from({ length: 101 }, (_, i) => volText(i / 100)) });
  emit('data', { layers: layersText, sets: setsText });
  sendPages();
  emit('seltrack', { id: selTrack });
  emit('sync_end');
}
function setValue(id: string, v: number): void {
  const p = all.get(id);
  if (!p) return;
  const x = Math.max(p.min, Math.min(p.max, v));
  p.v = p.q ? Math.round(x) : x;
  p.s = p.fmt(p.v);
  emit('v', { id, v: p.v, s: p.s });
}

sock.on('message', buf => {
  for (const part of decode(buf)) {
    const m = parts.accept(part);
    if (!m) continue;
    const a = m.args;
    switch (m.address) {
      case '/tm/ping': out('/tm/ping', [String(a[0] ?? ''), Date.now() / 1000]); break;
      case '/tm/sync': sync(); break;
      case '/tm/p/set': setValue(String(a[0]), Number(a[1])); break;
      case '/tm/p/default': { const p = all.get(String(a[0])); if (p && !p.q) setValue(p.id, p.d); break; }
      case '/tm/d/on': { const x = devices.get(String(a[0])); if (x) setValue(x.d.on.id, a[1] ? 1 : 0); break; }
      case '/tm/d/watch': pages = a.map(String); sendPages(); break;
      case '/tm/d/open': out('/tm/d/open', [String(a[0]), devices.get(String(a[0]))?.d.k === 'plugin' ? 'window' : 'device_view']); break;
      case '/tm/pin': {
        const o = ownerOf(String(a[0]));
        if (!o) break;
        o.t.pins ??= new Set();
        if (a[1]) o.t.pins.add(String(a[0])); else o.t.pins.delete(String(a[0]));
        emit('track', trackJson(o.t));
        break;
      }
      case '/tm/p/re_enable': { const p = all.get(String(a[0])); if (p && p.a === 2) { p.a = 1; emit('a', { id: p.id, a: 1 }); } break; }
      case '/tm/data/layers': layersText = String(a[0]); emit('data', { layers: layersText }); break;
      case '/tm/data/sets': setsText = String(a[0]); emit('data', { sets: setsText }); break;
      case '/tm/song/set': {
        const prop = String(a[0]) as keyof typeof song;
        if (prop === 'current_song_time' as string) { pos = Number(a[1]); break; }
        if (prop in song) { (song as Record<string, unknown>)[prop] = typeof song[prop] === 'boolean' ? Boolean(a[1]) : Number(a[1]); emit('song', { [prop]: song[prop] }); }
        break;
      }
      case '/tm/song/call': {
        const m = String(a[0]);
        if (m === 'start_playing' || m === 'continue_playing') { song.is_playing = true; emit('song', { is_playing: true }); }
        if (m === 'stop_playing') { song.is_playing = false; emit('song', { is_playing: false }); }
        break;
      }
      case '/tm/t/select': if (tracks.some(t => t.id === String(a[0]))) { selTrack = String(a[0]); emit('seltrack', { id: selTrack }); } break;
      case '/tm/t/set': {
        const t = tracks.find(x => x.id === String(a[0]));
        const prop = String(a[1]) as 'mute' | 'solo' | 'arm';
        if (t) { (t as Record<string, unknown>)[prop] = Boolean(a[2]); emit('track', trackJson(t)); }
        break;
      }
      // return tracks: added before the main track, with a send on every audio track; Live resyncs after either
      case '/tm/r/add': {
        const at = tracks.findIndex(t => t.kind === 'master');
        const letter = String.fromCharCode(65 + tracks.filter(t => t.kind === 'return').length);
        const colors = ['#e07a5f', '#81b29a', '#f2cc8f', '#9b8cff'];
        tracks.splice(at, 0, { id: `R${++rn}`, kind: 'return', name: String(a[0] ?? '') || `${letter}-Return`, color: colors[rn % colors.length],
          parent: null, vol: vol(), pan: pan(), sends: [], devices: [], mute: false, solo: false, arm: null });
        for (const t of tracks) if (t.kind !== 'return' && t.kind !== 'master') t.sends.push(sendP(0));
        sync();
        break;
      }
      case '/tm/r/name': { const t = tracks.find(x => x.id === String(a[0]) && x.kind === 'return'); if (t) { t.name = String(a[1]); emit('track', trackJson(t)); } break; }
      case '/tm/r/del': {
        const rets = tracks.filter(t => t.kind === 'return');
        const i = rets.findIndex(t => t.id === String(a[0]));
        if (i < 0) break;
        tracks.splice(tracks.indexOf(rets[i]), 1);
        for (const t of tracks) if (t.kind !== 'return' && t.kind !== 'master' && t.sends.length > i) t.sends.splice(i, 1);
        sync();
        break;
      }
      default: break; // touch, release, song calls: nothing to model
    }
  }
});
setInterval(() => {
  const v: Record<string, [number, number]> = {};
  for (const t of tracks) { const l = Math.max(0, 0.55 + Math.random() * 0.2 - (1 - t.vol.v)); v[t.id] = [l, l * 0.97]; }
  emit('m', { v });
  if (song.is_playing) { pos += 0.12; if (pos > 80) pos = 64; emit('pos', { b: Math.round(pos * 1000) / 1000 }); } // loops bars 17-20
}, 60);
sock.bind(LISTEN, '127.0.0.1', () => console.log(`Mock Live on udp ${LISTEN}, replies to ${REPLY}`));
