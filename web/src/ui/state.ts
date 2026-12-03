// What the tablet is showing; never sent to Live (custom layers are, through the bridge).
export type View = 'mixer' | 'sends' | 'track';

/** Custom layers are keyed by name with this prefix, so a layer called "Tracks" never collides with a built-in one. */
export const CUSTOM_LAYER = 'L:';
/** The Automation layer: automated and pinned parameters from every track (id kept from its Write set days). */
export const WRITE_LAYER = 'write';

export const ui = {
  layer: 'tracks' as string,   // 'tracks' | 'groups' | 'returns' | WRITE_LAYER | CUSTOM_LAYER + custom layer name
  view: 'mixer' as View,
  prevView: 'mixer' as Exclude<View, 'track'>,
  send: 0,                     // index of the send on faders; follows sendRet when returns are added or deleted
  sendRet: '',                 // the return (track id) whose send is on faders
  sel: null as string | null,  // track shown in the track workspace
  scroll: 0,
  picker: false,
  pickerDev: null as string | null,
  drawer: false,
  dev: null as string | null,  // device in the workspace's right panel; null shows Automation
  section: '',                 // device panel section; '' picks the page's default
  panels: {} as Record<string, string | null>,  // last right panel per track, so a track opens where it was left
  writeSet: '',                // Automation layer tab: '' every automated or pinned parameter, PINNED, or a named set
};
