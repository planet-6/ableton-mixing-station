// How a device page is laid out. Every device gets the same frame: a graph chosen by its family, its main controls,
// the In · Out · Mix column and the rest in sections. The family comes from the device's real name or, for plugins
// nobody listed, from the roles its parameters play (roles.ts). Only EQ Eight and racks have rules of their own.
import type { DeviceParam, DevicePage } from '../protocol.ts';
import { FAMILIES, familyByName, familyByRoles } from './families.ts';
import type { Family, Viz } from './families.ts';
import { findRoles, isSidechain, plainName } from './roles.ts';
import type { RoleMap } from './roles.ts';
import { namedBands } from './curves.ts';

export interface Section { key: string; label: string; params: DeviceParam[] }

export interface PageModel {
  type: string;            // "EQ Eight", "Pro-C 2", …
  family: Family;
  viz: Viz | 'eq8';
  roles: RoleMap;
  io: { in?: DeviceParam; out?: DeviceParam; mix?: DeviceParam };
  sections: Section[];
  first: string;           // section shown when the page opens
  label: (p: DeviceParam) => string;
}

/** Live's class names for its own devices; anything missing falls back to the class display name. */
const LIVE_NAMES: Record<string, string> = {
  Eq8: 'EQ Eight', ChannelEq: 'Channel EQ', FilterEQ3: 'EQ Three', Compressor2: 'Compressor', GlueCompressor: 'Glue Compressor',
  Limiter: 'Limiter', Reverb: 'Reverb', StereoGain: 'Utility', Saturator: 'Saturator', Gate: 'Gate',
  MultibandDynamics: 'Multiband Dynamics', AutoFilter: 'Auto Filter', AutoFilter2: 'Auto Filter', Delay: 'Delay',
  Echo: 'Echo', DrumBuss: 'Drum Buss', Pedal: 'Pedal', Roar: 'Roar', Tuner: 'Tuner', Spectrum: 'Spectrum',
  AudioEffectGroupDevice: 'Audio Effect Rack', InstrumentGroupDevice: 'Instrument Rack',
  MidiEffectGroupDevice: 'MIDI Effect Rack', DrumGroupDevice: 'Drum Rack',
};
const isPlugin = (d: DevicePage) => d.cls === 'PluginDevice' || d.cls === 'AuPluginDevice';

export function deviceType(d: DevicePage): string {
  if (isPlugin(d)) return d.cdn || d.name;
  return LIVE_NAMES[d.cls] ?? d.cdn ?? d.cls;
}

/** The family of a device, before or after its parameters arrive. */
export function familyOf(d: DevicePage): Family {
  if (d.cls === 'Eq8') return FAMILIES.eq;
  if (/GroupDevice$/.test(d.cls)) return FAMILIES.rack;
  const byName = familyByName(deviceType(d));
  if (byName) return byName;
  const bands = namedBands(d.params, isSidechain).length;
  return familyByRoles(findRoles(d.params), bands, d.params.map(p => p.name));
}

const SECTION_SIZE = { graph: 10, plain: 15 }; // cells per section: two rows of five under a graph, three without
const MAX_MAIN = 10;

export function pageModel(d: DevicePage): PageModel {
  const params = d.params;
  const type = deviceType(d);
  const family = familyOf(d);
  const roles = findRoles(params);
  const sections: Section[] = [];
  const taken = new Set<string>();
  const take = (p?: DeviceParam) => { if (p && !taken.has(p.id)) { taken.add(p.id); return p; } return undefined; };
  let viz: PageModel['viz'] = family.viz;
  let first = '';

  // In · Out · Mix: a limiter whose only output control is its ceiling (Pro-L 2's Output Level) keeps it on the graph
  if (family.id === 'limiter' && !roles.ceiling && roles.output) { roles.ceiling = roles.output; delete roles.output; }
  // a bare "Gain" pushes a limiter or clipper into its ceiling and is the output of anything else
  const gain = params.find(p => /^gain$/i.test(p.name) && !p.q);
  if (gain && !Object.values(roles).includes(gain)) {
    if (family.id === 'limiter' || family.id === 'clipper') roles.input ??= gain;
    else roles.output ??= gain;
  }
  const io = { in: take(roles.input), out: take(roles.output), mix: take(roles.mix) };

  if (d.cls === 'Eq8') {
    viz = 'eq8';
    // "3 Frequency A": band 3 of channel A; channel B only matters in L/R and M/S modes
    for (let b = 1; b <= 8; b++) {
      const band = params.filter(p => !taken.has(p.id) && new RegExp(`^${b} .+ A$`).test(p.name));
      band.forEach(p => taken.add(p.id));
      if (band.length) sections.push({ key: `b${b}`, label: `Band ${b}`, params: band });
    }
    const chB = params.filter(p => !taken.has(p.id) && /^\d .+ B$/.test(p.name));
    chB.forEach(p => taken.add(p.id));
    const rest = params.filter(p => !taken.has(p.id));
    rest.forEach(p => taken.add(p.id));
    if (rest.length) sections.push({ key: 'global', label: 'Global', params: rest });
    if (chB.length) sections.push({ key: 'chb', label: 'Channel B', params: chB });
    const on = sections.find(s => s.params.some(p => / Filter On A$/.test(p.name) && p.v > 0.5));
    first = on?.key ?? sections[0]?.key ?? '';
    return { type, family, viz, roles, io, sections, first, label: p => p.name.replace(/^\d (.+) A$/, '$1') };
  }

  // main controls: the family's roles in its order, then for a fader console every continuous control it has
  const main: DeviceParam[] = [];
  for (const r of family.main) { const p = take(roles[r]); if (p) main.push(p); }
  if (family.extra) for (const p of params) if (!taken.has(p.id) && family.extra.test(plainName(p.name))) main.push(take(p) as DeviceParam);
  if (family.id === 'faders') {
    for (const p of params) if (!p.q && !taken.has(p.id)) main.push(take(p) as DeviceParam);
    for (const p of params) if (p.q && !taken.has(p.id) && /colou?r$|mode$/i.test(p.name)) main.push(take(p) as DeviceParam);
  }
  if (family.id === 'rack') {
    // named macros first; the ones still called "Macro 9" are usually unused
    for (const p of params) if (/^macro \d+$/i.test(p.name) === false && /^chain selector$/i.test(p.name) === false) main.push(take(p) as DeviceParam);
  }
  if (main.length >= 2 || family.id === 'faders') sections.push({ key: 'main', label: 'Main', params: main.slice(0, family.id === 'faders' ? 24 : MAX_MAIN) });
  else main.forEach(p => taken.delete(p.id));
  main.slice(family.id === 'faders' ? 24 : MAX_MAIN).forEach(p => taken.delete(p.id));

  const withGraph = viz !== 'none';
  const size = withGraph ? SECTION_SIZE.graph : SECTION_SIZE.plain;
  const push = (key: string, label: string, list: DeviceParam[]) => {
    for (let i = 0; i < list.length; i += size) {
      const n = Math.floor(i / size) + 1, many = list.length > size;
      sections.push({ key: `${key}${n}`, label: many ? `${label} ${n}` : label, params: list.slice(i, i + size) });
    }
  };

  // sidechain, then groups that share a first word ("Delay Fdbk", "Delay Time", "Delay High Pass") or a module prefix
  const sc = params.filter(p => !taken.has(p.id) && isSidechain(p.name));
  if (sc.length >= 2) { sc.forEach(p => taken.add(p.id)); push('sc', sc.every(p => /^ducker/i.test(p.name)) ? 'Ducker' : 'Sidechain', sc); }
  // bands of a multiband device: "Above Threshold (Low)", "Band 2 Gain"
  const bandOf = (p: DeviceParam) => /\((low|low-mid|mid|high-mid|high|band \d+)\)$/i.exec(p.name)?.[1] ?? /^(band \d+)\b/i.exec(p.name)?.[1] ?? '';
  const byBand = new Map<string, DeviceParam[]>();
  for (const p of params) if (!taken.has(p.id) && bandOf(p)) byBand.set(bandOf(p).toLowerCase(), [...(byBand.get(bandOf(p).toLowerCase()) ?? []), p]);
  const bandLabels = new Map<string, string>();
  if (byBand.size >= 2) for (const [b, list] of byBand) {
    const name = b.replace(/\b\w/g, c => c.toUpperCase());
    list.forEach(p => { taken.add(p.id); bandLabels.set(p.id, name); });
    push(`band${b.replace(/\W/g, '')}`, name, list);
  }
  const words = new Map<string, DeviceParam[]>();
  const wordOf = (p: DeviceParam) => {
    const mod = /^([A-Z][A-Za-z0-9 ]{0,12}):/.exec(p.name);
    if (mod) return mod[1];
    const w = /^([A-Za-z][A-Za-z.]+)\s+\S/.exec(plainName(p.name));
    return w && !/^(input|output|in|out|low|high|mid|left|right|auto|stereo)$/i.test(w[1]) ? w[1] : '';
  };
  for (const p of params) {
    if (taken.has(p.id)) continue;
    const w = wordOf(p);
    if (!w) continue;
    words.set(w, [...(words.get(w) ?? []), p]);
  }
  const groups = [...words].filter(([, list]) => list.length >= 3);
  if (groups.length >= 2 || (groups.length === 1 && groups[0][1].length < params.length - taken.size)) {
    for (const [w, list] of groups) {
      list.forEach(p => taken.add(p.id));
      // a rack's macros still called "Macro 9" have no name yet: keep their names whole
      if (family.id === 'rack' && /^macro$/i.test(w)) push('unnamed', 'Unnamed macros', list);
      else push(`g${w.toLowerCase()}`, w.replace(/\.$/, ''), list);
    }
  }
  const rest = params.filter(p => !taken.has(p.id));
  rest.forEach(p => taken.add(p.id));
  // a small device fits on one page: the main controls first, the rest after them, no second tab
  const mainSec = sections.length === 1 ? sections.find(s => s.key === 'main') : undefined;
  if (mainSec && family.id !== 'faders' && mainSec.params.length + rest.length <= size) mainSec.params.push(...rest);
  else push('more', sections.length ? 'More' : 'Parameters', rest);

  const grouped = new Map<string, string>();
  for (const s of sections) if (s.key.startsWith('g')) for (const p of s.params) grouped.set(p.id, s.label);
  const label = (p: DeviceParam) => {
    const name = plainName(p.name).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\s+percent$/i, ''); // "CompThresh" → "Comp Thresh"
    const band = bandLabels.get(p.id);
    if (band) return name.replace(/\s*\([^)]*\)$/, '').replace(new RegExp(`^${band}\\s+`, 'i'), '') || name;
    const g = grouped.get(p.id);
    const short = g ? name.replace(new RegExp(`^${g.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.?\\s+`, 'i'), '') : name;
    return short || name;
  };
  return { type, family, viz, roles, io, sections, first: first || sections[0]?.key || '', label };
}
