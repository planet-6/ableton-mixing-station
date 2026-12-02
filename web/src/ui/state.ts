// What the tablet is showing; never sent to Live (custom layers are, through the bridge).
export type View = 'mixer' | 'sends' | 'track';

/** Custom layers are keyed by name with this prefix, so a layer called "Tracks" never collides with a built-in one. */
export const CUSTOM_LAYER = 'L:';
/** The Write set layer: pinned parameters from every track. */
export const WRITE_LAYER = 'write';

export const ui = {
  layer: 'tracks' as string,   // 'tracks' | 'groups' | 'returns' | WRITE_LAYER | CUSTOM_LAYER + custom layer name
  view: 'mixer' as View,
  prevView: 'mixer' as Exclude<View, 'track'>,
  send: 0,
  sel: null as string | null,  // track shown in the track workspace
  scroll: 0,
  picker: false,
  pickerDev: null as string | null,
  drawer: false,
  dev: null as string | null,  // device in the workspace's right panel; null shows Automation
  section: '',                 // device panel section; '' picks the page's default
  panels: {} as Record<string, string | null>,  // last right panel per track, so a track opens where it was left
  writeSet: '',                // named write set shown in the Write set layer; '' shows every pinned parameter
};
