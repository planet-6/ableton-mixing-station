// Own drawings in one stroke weight; not Live's icons.
const sv = (p: string) => `<svg viewBox="0 0 24 24" aria-hidden="true">${p}</svg>`;
const st = 'stroke="currentColor" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"';

export const IC = {
  play: sv('<path d="M7 4.5v15l12-7.5z" fill="currentColor"/>'),
  stop: sv('<rect x="6" y="6" width="12" height="12" fill="currentColor"/>'),
  rec: sv('<circle cx="12" cy="12" r="6.5" fill="currentColor"/>'),
  plus: sv(`<path d="M12 5v14M5 12h14" ${st}/>`),
  autoarm: sv(`<path d="M2.5 17h4.5l3.5-9 3.5 9h7.5" ${st}/><circle cx="10.5" cy="7" r="2.6" fill="currentColor"/>`),
  reenable: sv(`<path d="M18.5 8.5A7 7 0 1 0 19 14" ${st}/><path d="M19.5 3.5v5.5H14" ${st}/>`),
  loop: sv(`<path d="M4 12V9.5A3.5 3.5 0 0 1 7.5 6H18M20 12v2.5a3.5 3.5 0 0 1-3.5 3.5H6" ${st}/><path d="M15 3l3 3-3 3M9 21l-3-3 3-3" ${st}/>`),
  metro: sv(`<path d="M9 3h6l4 18H5z" ${st}/><path d="M12 16l5-9" ${st}/>`),
  undo: sv(`<path d="M9 5L4 10l5 5" ${st}/><path d="M4 10h10a5 5 0 0 1 0 10h-3" ${st}/>`),
  redo: sv(`<path d="M15 5l5 5-5 5" ${st}/><path d="M20 10H10a5 5 0 0 0 0 10h3" ${st}/>`),
  hist: sv(`<path d="M9 6h11M9 12h11M9 18h11" ${st}/><circle cx="4.5" cy="6" r="1.4" fill="currentColor"/><circle cx="4.5" cy="12" r="1.4" fill="currentColor"/><circle cx="4.5" cy="18" r="1.4" fill="currentColor"/>`),
  power: sv(`<path d="M12 3.5v7" ${st}/><path d="M7.2 6.8a7 7 0 1 0 9.6 0" ${st}/>`),
  armc: sv('<circle cx="12" cy="12" r="7" fill="currentColor"/>'),
  back: sv(`<path d="M15 5l-7 7 7 7" ${st}/>`),
  fwd: sv(`<path d="M9 5l7 7-7 7" ${st}/>`),
  close: sv(`<path d="M6 6l12 12M18 6L6 18" ${st}/>`),
  edit: sv(`<path d="M4.5 19.5l1-4.5L15.5 5l3.5 3.5-10 10z" ${st}/>`),
  pin: sv(`<path d="M9 3.5h6M10 3.5v6l-3 4h10l-3-4v-6M12 13.5v7" ${st}/>`),
  faders: sv(`<path d="M6 4v16M12 4v16M18 4v16" ${st} opacity=".45"/><rect x="3.5" y="12" width="5" height="3.5" fill="currentColor"/><rect x="9.5" y="7" width="5" height="3.5" fill="currentColor"/><rect x="15.5" y="14" width="5" height="3.5" fill="currentColor"/>`),
  simplify: sv(`<path d="M3 17l3-6 2.5 3 2.5-8 2.5 9 2.5-4 2 3 2-2" ${st} stroke-width="1.6"/><path d="M3 20.5h18" ${st} stroke-width="1.4" opacity=".5"/>`),
  window: sv(`<rect x="3.5" y="5" width="17" height="14" rx="1" ${st}/><path d="M3.5 9h17" ${st}/>`),
  settings: sv(`<path d="M4 7h8.5M17.5 7H20M4 17h2.5M11.5 17H20" ${st}/><circle cx="15" cy="7" r="2.5" ${st}/><circle cx="9" cy="17" r="2.5" ${st}/>`),
};

/** 270° knob arc (−135° … +135°) in a 36 × 36 box. */
export const ARC = 'M8.1 27.9 A14 14 0 1 1 27.9 27.9';
