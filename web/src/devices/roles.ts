// The role dictionary: one meaning, many parameter names. Every plugin calls its threshold something else
// (Threshold, Thresh, CompThresh …); a role finds it, so a device page can be laid out by what the controls do.
// Synonyms come from the parameter names Live reports for the devices in Gregor's sets.
import type { DeviceParam } from '../protocol.ts';

export type Role =
  | 'input' | 'output' | 'mix'
  | 'threshold' | 'ratio' | 'knee' | 'attack' | 'release' | 'range' | 'hold' | 'ceiling' | 'lookahead'
  | 'predelay' | 'decay' | 'size' | 'damping' | 'time' | 'feedback'
  | 'drive' | 'tone' | 'width' | 'balance' | 'rate' | 'depth' | 'amount' | 'pitch' | 'formant' | 'key'
  | 'sensitivity' | 'lowcut' | 'highcut' | 'freq' | 'delta' | 'freeze' | 'mode';

/** Continuous roles take only continuous parameters; switch and choice roles take quantized ones too. */
const DICT: [Role, RegExp, 'cont' | 'any'][] = [
  ['input', /^(input( gain| level| trim)?|in( gain| level)?|gain in|inputlevel|input l|trim|pre gain)$/, 'cont'],
  ['output', /^(output( gain| level| trim)?|out( gain| level)?|gain out|outputgain|master( gain| level)?|volume|make ?up( gain)?|wet gain|output l|post gain)$/, 'cont'],
  ['mix', /^(dry\/?wet|mix|wet|blend|wet\/dry|reverb mix|parallel( mix)?)$/, 'cont'],
  ['threshold', /^(comp(ressor)? ?thresh(old)?|thresh(old)?|thr)$/, 'cont'],
  ['ratio', /^(comp(ressor)? ?ratio|ratio)$/, 'any'],
  ['knee', /^(comp ?)?knee$/, 'any'],
  ['attack', /^(comp(ressor)? ?attack|attack( time)?|compfast)$/, 'any'],
  ['release', /^(comp(ressor)? ?release|release( time)?)$/, 'any'],
  ['range', /^(range|reduction|floor|exprange|max reduction)$/, 'cont'],
  ['hold', /^(hold|length|hold time)$/, 'cont'],
  ['ceiling', /^(ceiling|out ceiling|output ceiling|true peak ceiling)$/, 'cont'],
  ['lookahead', /^look ?ahead$/, 'any'],
  ['predelay', /^(reverb )?pre ?delay$/, 'cont'],
  ['decay', /^(decay( time)?|reverb (decay )?time( x)?|rt60|reverb decay time|reverb time|length)$/, 'cont'],
  ['size', /^(room )?size$/, 'cont'],
  ['damping', /^(damping|damp|hi damp|damping high freq|reverb damping|diff\. hi freq)$/, 'cont'],
  ['time', /^((delay|echo) )?time( ms| sync)?$|^(delay|echo) (division|time ms)$/, 'any'],
  ['feedback', /^((delay|echo) )?(feedback|fdbk|regen(eration)?)$/, 'cont'],
  ['drive', /^(drive|distortion|saturation|heat|crunch|input drive)$/, 'cont'],
  ['tone', /^(tone|colou?r|tilt( amount)?)$/, 'cont'],
  ['width', /^((stereo )?width( percent)?|stereo image|spread|image width)$/, 'cont'],
  ['balance', /^(balance|pan(orama)?)$/, 'cont'],
  ['rate', /^((lfo )?(rate|freq|frequency|speed)|lfo hz)$/, 'any'],
  ['depth', /^((lfo )?(depth|intensity)|lfo amount|mod depth)$/, 'cont'],
  ['amount', /^(amount|global amount|strength|sharpness)$/, 'cont'],
  ['pitch', /^(pitch|semitones?|transpose|shift|coarse)$/, 'any'],
  ['formant', /^formant( shift)?$/, 'cont'],
  ['key', /^(key|scale|root)$/, 'any'],
  ['sensitivity', /^(sensitivity|detail|detection)$/, 'cont'],
  ['lowcut', /^(low ?cut|lo ?cut|hp ?(frq|freq|frequency)|high-?pass( frequency)?|hpf)$/, 'cont'],
  ['highcut', /^(high ?cut|hi ?cut|lp ?(frq|freq|frequency)|low-?pass( frequency)?|lpf)$/, 'cont'],
  ['freq', /^(frequency|freq|frq|bass freq)$/, 'cont'],
  ['delta', /^delta$/, 'any'],
  ['freeze', /^freeze( on)?$/, 'any'],
  ['mode', /^(style|mode|model|type|character|algorithm|drum mode|guitar mode|reverb type|wave type)$/, 'any'],
];

/** Ozone and friends prefix every name with their module ("IMG: Stereo/Main Band 1 Width Percent"). */
export function plainName(name: string): string {
  return name.replace(/^[A-Z][A-Za-z0-9 ]{0,12}:\s*/, '').replace(/^Stereo\/Main\s+/, '');
}
// Ozone's "(Unlocked)" twins and a trailing " L" of linked stereo pairs say nothing about the role
const key = (name: string) => plainName(name).toLowerCase().replace(/\s*\((un)?locked\)$/, '').replace(/\s+/g, ' ').trim();
/** Sidechain filter and level controls never stand for the device's own threshold, gain or frequency. */
export const isSidechain = (name: string) => /^(s\/?c\b|side ?chain|sidechain|ducker)/i.test(plainName(name));

export type RoleMap = Partial<Record<Role, DeviceParam>>;

/** The first parameter that plays each role; one parameter plays at most one role. */
export function findRoles(params: DeviceParam[]): RoleMap {
  const out: RoleMap = {};
  const used = new Set<string>();
  for (const [role, re, kind] of DICT) {
    const p = params.find(x => !used.has(x.id) && !isSidechain(x.name) && (kind === 'any' || !x.q) && re.test(key(x.name)));
    if (p) { out[role] = p; used.add(p.id); }
  }
  return out;
}

export function nameKey(name: string): string { return key(name); }
