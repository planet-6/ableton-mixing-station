// Device Pages entry: connect, react to set changes, draw values every frame.
import { connect, onLost, startHeartbeat } from './net.ts';
import { cancelAll } from './drag.ts';
import { store, subscribe } from './store.ts';
import { ui } from './ui/state.ts';
import { buildTop, drawTop } from './ui/topbar.ts';
import { buildBank, drawMixer, requestRebuild, resendPage } from './ui/mixer.ts';
import { drawBubbles, renderDrawer, renderOffline, toast } from './ui/panels.ts';

subscribe((change, detail) => {
  switch (change) {
    case 'all':
      if (ui.sel && !store.tracks[ui.sel]) { ui.view = ui.prevView; ui.sel = null; ui.dev = null; }
      resendPage();
      buildBank(); requestRebuild(true); renderDrawer(); renderOffline();
      break;
    case 'structure': case 'layers': buildBank(); requestRebuild(); break;
    case 'track': buildBank(); requestRebuild(); break; // the layer bar counts pinned parameters
    case 'dparams': case 'sel': case 'dev': case 'recent': requestRebuild(); break;
    case 'sets': requestRebuild(); break;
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
document.addEventListener('gesturestart', e => e.preventDefault());
