// Screen families: every device and plugin gets one of these, and the family decides the graph on top of its page
// and the main controls under it. A plugin is matched by its real name first (the names come from Live's plugin
// database on this Mac, see docs/plugin-catalog.md), then by the roles its parameters play, so an unknown plugin
// with a Threshold and a Ratio still gets the compressor page.
import type { Role, RoleMap } from './roles.ts';

export type Viz = 'eq' | 'dyn' | 'fixed' | 'region' | 'multiband' | 'time' | 'shape' | 'stereo' | 'faders' | 'strip' | 'none';

export interface Family {
  id: string;
  label: string;          // shown under the device name
  viz: Viz;
  main: Role[];           // main controls, in page order (In, Out and Mix have their own column)
  configure?: string[];   // what to pick in Live's Configure when the plugin shares nothing yet
  extra?: RegExp;         // controls of one well-known plugin that belong with the main ones (Silencer's Debleed)
}

const F = (id: string, label: string, viz: Viz, main: Role[], configure?: string[], extra?: RegExp): Family => ({ id, label, viz, main, configure, extra });

export const FAMILIES: Record<string, Family> = {
  eq: F('eq', 'Band EQ', 'eq', ['mode']),
  spectral: F('spectral', 'Spectral EQ', 'region', ['amount', 'depth', 'attack', 'release', 'tone', 'lowcut', 'highcut', 'delta', 'freeze', 'mode'],
    ['Depth', 'Sharpness', 'Selectivity', 'Attack', 'Release', 'Mix', 'Delta']),
  deess: F('deess', 'De-esser', 'region', ['threshold', 'range', 'freq', 'lowcut', 'highcut', 'attack', 'release', 'mode']),
  multiband: F('multiband', 'Multiband dynamics', 'multiband', ['amount', 'attack', 'release', 'threshold', 'ratio', 'mode'],
    ['each band\'s Frequency, Threshold and Range', 'Attack', 'Release', 'Mix', 'Output'], /cross|xover|split|^time$/i),
  lowend: F('lowend', 'Low end', 'region', ['freq', 'amount', 'drive', 'mode']),
  comp: F('comp', 'Compressor', 'dyn', ['threshold', 'ratio', 'knee', 'attack', 'release', 'range', 'lookahead', 'mode']),
  fixed: F('fixed', 'Fixed-threshold compressor', 'fixed', ['ratio', 'attack', 'release', 'mode', 'tone']),
  gate: F('gate', 'Gate', 'dyn', ['threshold', 'range', 'attack', 'hold', 'release', 'lookahead', 'mode'], undefined, /^(debleed|ghost|flip|return|hysteresis)$/i),
  limiter: F('limiter', 'Limiter', 'dyn', ['ceiling', 'release', 'attack', 'lookahead', 'mode']),
  clipper: F('clipper', 'Clipper', 'dyn', ['ceiling', 'mode', 'knee']),
  rider: F('rider', 'Rider', 'none', ['threshold', 'range', 'sensitivity', 'attack', 'release', 'mode']),
  transient: F('transient', 'Transient shaper', 'none', ['attack', 'release', 'sensitivity', 'drive', 'mode']),
  reverb: F('reverb', 'Reverb', 'time', ['predelay', 'decay', 'size', 'damping', 'width', 'mode']),
  delay: F('delay', 'Delay', 'time', ['time', 'feedback', 'tone', 'width', 'mode']),
  combo: F('combo', 'Multi-effect', 'time', ['mode'], undefined, /^(to (chorus|delay|reverb)|(chorus|delay|reverb) (input|mix|send)|(reverb )?decay time|reverb decay time|delay fdbk|delay time( ms)?)$/i),
  saturation: F('saturation', 'Saturation', 'shape', ['drive', 'tone', 'mode', 'lowcut', 'highcut']),
  mod: F('mod', 'Modulation', 'shape', ['rate', 'depth', 'feedback', 'mode'], undefined, /^(lfo )?(wave|waveform|shape|phase|sync(ed)?|offset)$/i),
  amp: F('amp', 'Amp', 'none', ['drive', 'tone', 'mode']),
  stereo: F('stereo', 'Stereo', 'stereo', ['width', 'balance', 'freq', 'amount', 'mode'], undefined, /^(bass )?mono$|^mute$|^channel mode$|band \d width/i),
  pitch: F('pitch', 'Pitch', 'none', ['pitch', 'formant', 'key', 'mode', 'rate'], ['Key', 'Scale', 'Voice levels', 'Mix']),
  faders: F('faders', 'Fader console', 'faders', []),
  strip: F('strip', 'Channel strip', 'strip', ['threshold', 'ratio', 'attack', 'release', 'lowcut', 'highcut']),
  trigger: F('trigger', 'Drum trigger', 'none', ['sensitivity', 'threshold', 'mode'], ['Sensitivity', 'Threshold', 'Mix', 'Output']),
  restore: F('restore', 'Restoration', 'none', ['threshold', 'amount', 'range', 'mode']),
  rack: F('rack', 'Rack', 'none', []),
  suite: F('suite', 'Suite', 'none', ['mode'], ['the main control of each module you use (Maximizer Threshold and Ceiling, EQ bands, Imager width)']),
  meter: F('meter', 'Meter', 'none', []),
  instrument: F('instrument', 'Instrument', 'none', ['mode']),
  creative: F('creative', 'Effect', 'none', ['mode']),
  generic: F('generic', 'Device', 'none', ['mode']),
};

// Plugin and device names to families; first match wins. Mono/Stereo variants are folded before matching.
const BY_NAME: [string, RegExp][] = [
  ['rider', /^(Vocal Rider|Bass Rider|PlaylistRider|MV2|MaxxVolume|AutoMixPodcaster|IDX)/],
  ['creative', /^(Corpus|Resonators|Spectral Resonator|Spectral Time|Beat Repeat|Crystallizer|HalfTime|Vocoder|Morphoder|Serum 2 FX)/],
  ['meter', /^(Spectrum|Tuner|Youlean|Insight|PAZ|WLM|VU Meter|Dorrough|Tonal Balance|Free Meter|Key Detector|Abbey Road TG Meter|GTR Tuner|F6-RTA)/],
  ['rack', /^(Audio Effect Rack|Instrument Rack|Drum Rack|MIDI Effect Rack)$/],
  ['suite', /^(Ozone 11$|Ozone$|CLA MixHub|StudioVerse|EffectRack|Guitar Rig|Helix|GTR (Solo )?Tool Rack|MultiMod Rack|Abbey Road TG Mastering|Immersive Wrapper|CLA Nx|Nx|NX|COSMOS|CODEX|Melodyne|External Audio Effect|Looper|CLA MixDown|M360|MV360|LFE360|AudioTrack)/],
  ['instrument', /^(Analog|Collision|Drift|Drum Sampler|Drum Synth|Electric$|Impulse|Meld|Operator|Sampler|Simpler|Tension|Wavetable|Serum 2$|Serum$|Vital|Kontakt|Massive|SINE|LABS|Ample|ESW|Grand Piano|Bass Fingers|Bass Slapper|Clavinet|Electric(88|200| Grand)|Grand Rhapsody|CR8|Element|Flow Motion)/],
  ['trigger', /^(Trigger|InTrigger|Retrig|SK10|Flash)/],
  ['transient', /^(TransX|Smack Attack|Drum Buss)/],
  ['faders', /^(CLA (Drums|Guitars|Bass|Vocals|Unplugged|Effects|Epic)|JJP-|GW |OneKnob|Butch Vig|BBL|Center$|Fresh Air|Aphex|EKramer|Maserati|Kaleidoscopes)/],
  ['strip', /^(SSL ?(Channel|GChannel|EV2)|SSL EV2 Channel|RChannel|RVox|Scheps Omni|Magma Channel|NLS|Free Strip|Abbey Road EMI TG12345|EMO-F2|bx_boom|Torque)/],
  ['eq', /^(EQ Eight|Channel EQ|EQ Three|Pro-Q|Free EQ|Q\d+$|H-EQ|REQ|LinEQ|Ozone 11 (Equalizer|Match EQ|Vintage EQ|Clarity|Low End Focus)|MannyM EQ|SSLEQ|EMO-Q4|F6$|Curves AQ|TRACT|Sie-Q|Rare|PuigTec|UADx Pultec|Scheps 73|API-5[56]0|VEQ|Abbey Road RS56|GEQ)/],
  ['spectral', /^(soothe|ANINA|Curves (Equator|Resolve)|Ozone 11 (Dynamic EQ|Stabilizer|Spectral Shaper)|Trackspacer|Sibilance)/],
  ['deess', /^(DPR-402|EMO-D5|Pro-DS|DeEsser|RDeEsser|C1 comp-sc)/],
  ['gate', /^(PSE|Gate$|Silencer|DrGate|Free Gate|C1 gate|DeBreath|NS1)/],
  ['multiband', /^(Multiband Dynamics|Pro-MB|C4|C6|LinMB|Ozone 11 Dynamics|L3|Saturn|Spherix Compressor)/],
  ['limiter', /^(Limiter|Pro-L|L1|L2|L316|L360|L4|Ozone 11 (Maximizer|Vintage Limiter)|Spherix Limiter)/],
  ['clipper', /^(Free Clip|Crispy Clip|FreeClip)/],
  ['fixed', /^(UADx 1176|CLA-76|CLA-2A|CLA-3A|UADx LA-2A|FETish|LALA|PuigChild|TRAX|Grater|dbx-160|Abbey Road (RS124|REDD)|Ozone 11 Vintage Compressor|Devil-Loc|Kramer PIE)/],
  ['comp', /^(Compressor|Glue Compressor|Pro-C|API-2500|SSLComp|C1 comp|H-Comp|RCompressor|Free Comp|VComp|Renaissance Axx|Ozone 11 Impact|IMPusher|Free Gain)/],
  ['saturation', /^(Saturator|Roar|Dynamic Tube|Overdrive|Erosion|Redux|Vinyl Distortion|Decapitator|Radiator|Little Radiator|MIYA|NANI|Berzerk|Abbey Road (Saturator|J37|Vinyl|The King)|Kramer (Tape|HLS)|Ozone 11 (Exciter|Vintage Tape)|MDMX|MannyM Distortion|Lofi Space|Pedal)/],
  ['amp', /^(Amp$|Cabinet|GTR|PRS|Voltage Amps|UADx Showtime)/],
  ['reverb', /^(Reverb|Hybrid Reverb|H-Reverb|RVerb|TrueVerb|Atlas|Free Reverb|Little Plate|SuperPlate|Abbey Road (Plates|Chambers|Studio 3)|Exoverb|IR1|IR-L|IRLive|IR360|Free Convolve|R360|MannyM Reverb|Magma Springs)/],
  ['delay', /^(Delay$|Echo$|Filter Delay|Grain Delay|EchoBoy|Little PrimalTap|PrimalTap|H-Delay|SuperTap|MannyM Delay|Free Delay|CLA EchoSphere|Align Delay|Abbey Road Reel ADT)/],
  ['combo', /^(Space Rider|MannyM TripleD)/],
  ['mod', /^(Chorus-Ensemble|Phaser-Flanger|Auto Pan|Auto Filter|Shaper|LFO|Envelope Follower|MetaFlanger|MetaFilter|MondoMod|Tremolator|PhaseMistress|PanMan|Brauer|Doppler|Enigma|FilterFreak|Free Pan)/],
  ['pitch', /^(Waves Harmony|Little AlterBoy|Shifter|Auto Shift|MicroShift|Little MicroShift|Doubler|UltraPitch|SoundShifter|Waves Tune|Auto-Tune|Harmony Engine|OVox|AVOX|Vocal Bender|Mic Mod)/],
  ['stereo', /^(Utility|S1 |S360|PS22|Ozone 11 Imager|InPhase|dearVR|B360|C360|IDR360|Sub Align|W43)/],
  ['lowend', /^(MaxxBass|RBass|Submarine|LoAir)/],
  ['restore', /^(RX 11|RX\b|Clarity Vx|WNS|X-(Noise|Click|Crackle|Hum|FDBK)|Z-Noise|Feedback Hunter|Ozone 11 Master Rebalance)/],
  ['instrument', /^(Free Tone|Free Generator|EMO-Generator)/],
];

/** "FabFilter Pro-C 2 (Mono)", "SSLChannel Stereo", "Atlas Reverb Mono/Stereo" → the product's name. */
export function foldName(name: string): string {
  let s = name.trim().replace(/^(FabFilter|iZotope|Soundtoys|Waves)\s+/i, '');
  for (let i = 0; i < 3; i++) s = s.replace(/\s*(\((mono|stereo|m|s)\)|mono\/stereo|mono|stereo|m\/s|5\.[01](\.\d)?|7\.[01](\.\d)?)$/i, '').trim();
  return s;
}

export function familyByName(type: string): Family | null {
  const n = foldName(type);
  for (const [id, re] of BY_NAME) if (re.test(n)) return FAMILIES[id];
  return null;
}

/** For a plugin no name table knows: what its controls say it is. */
export function familyByRoles(r: RoleMap, bands: number, names: string[]): Family {
  const has = (...x: Role[]) => x.every(k => r[k]);
  if (names.some(n => /color$/i.test(n)) && names.filter(n => /color$/i.test(n)).length >= 3) return FAMILIES.faders;
  if (bands >= 2 && has('threshold')) return FAMILIES.strip;
  if (bands >= 2) return FAMILIES.eq;
  if (has('threshold', 'ratio')) return FAMILIES.comp;
  if (has('ceiling')) return FAMILIES.limiter;
  if (has('threshold') && (r.range || r.hold)) return FAMILIES.gate;
  if (has('input', 'output', 'ratio')) return FAMILIES.fixed;
  if (has('decay') && (r.predelay || r.size || r.damping)) return FAMILIES.reverb;
  if (has('time', 'feedback')) return FAMILIES.delay;
  if (has('rate') && r.depth) return FAMILIES.mod;
  if (has('drive')) return FAMILIES.saturation;
  if (has('width')) return FAMILIES.stereo;
  if (r.pitch || r.formant) return FAMILIES.pitch;
  return FAMILIES.generic;
}
