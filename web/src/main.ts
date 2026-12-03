// Mixing Station entry: connect, react to set changes, draw values every frame.
import { connect, onLost, send, startHeartbeat } from './net.ts';
import { cancelAll } from './drag.ts';
import { store, subscribe } from './store.ts';
import { ui } from './ui/state.ts';
import { buildTop, drawTop } from './ui/topbar.ts';
import { buildBank, drawMixer, requestRebuild, resendPage, revealTrack } from './ui/mixer.ts';
import { drawBubbles, renderDrawer, renderOffline, toast } from './ui/panels.ts';

/** "Sends on faders" follows its return, not its letter: after returns are added or deleted, ui.send is that
 *  return's new place, and when the return is gone the faders go back to volume. */
function followSend(): void {
  const i = store.layout.returns.indexOf(ui.sendRet);
  if (i >= 0) { ui.send = i; return; }
  ui.send = 0;
  ui.sendRet = '';
  if (ui.view === 'sends') ui.view = 'mixer';
  if (ui.prevView === 'sends') ui.prevView = 'mixer';
}

subscribe((change, detail) => {
  switch (change) {
    case 'all':
      followSend();
      if (ui.sel && !store.tracks[ui.sel]) { ui.view = ui.prevView; ui.sel = null; ui.dev = null; }
      resendPage();
      buildBank(true); requestRebuild(true); renderDrawer(); renderOffline();
      break;
    case 'structure': followSend(); buildBank(); requestRebuild(); break;
    case 'layers': buildBank(); requestRebuild(); break;
    case 'track': case 'auto': buildBank(); requestRebuild(); break; // the layer bar counts automated parameters
    case 'dparams': case 'sel': case 'dev': case 'recent': requestRebuild(); break;
    case 'sets': requestRebuild(); break;
    case 'seltrack': if (detail) revealTrack(detail); break;
    case 'history': renderDrawer(); break;
    case 'conn': renderOffline(); break;
    case 'toast': if (detail) toast(detail); break;
    default: break;
  }
});

onLost(cancelAll);
buildTop();
renderOffline();
connect();
startHeartbeat();

function frame(): void {
  drawTop();
  if (store.ready) {
    drawMixer();
    const s = store.song;
    drawBubbles(Boolean(s.is_playing && s.record_mode && s.session_automation_record));
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Tablet niceties: fullscreen and landscape on the first touch, keep the screen awake.
let wake: WakeLockSentinel | null = null;
async function keepAwake(): Promise<void> {
  try { if (!wake && 'wakeLock' in navigator) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } }
  catch { /* not allowed until the page is visible and active */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void keepAwake(); });
document.addEventListener('pointerdown', () => {
  void keepAwake();
  if (matchMedia('(pointer: coarse)').matches && !document.fullscreenElement && document.documentElement.requestFullscreen) {
    document.documentElement.requestFullscreen({ navigationUI: 'hide' })
      .then(() => (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }).lock?.('landscape'))
      .catch(() => { /* the browser may refuse; the app still works in a tab */ });
  }
}, { capture: true });
document.addEventListener('contextmenu', e => e.preventDefault());
// Cmd+Z undoes in Live, Shift+Cmd+Z (or Cmd+Y) redoes, from the Mac window or a tablet keyboard; a name field keeps its own
document.addEventListener('keydown', e => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k !== 'z' && k !== 'y') return;
  const t = e.target as HTMLElement | null;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
  e.preventDefault();
  if (store.net !== 'online' || !store.live || e.repeat) return;
  send({ t: 'transport', action: k === 'y' || e.shiftKey ? 'redo' : 'undo' });
});
document.addEventListener('gesturestart', e => e.preventDefault());
