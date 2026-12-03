# Changes to port between the apps

Mixing Station (first called Device Pages) started as a full copy of the tablet mixer on 2026-12-01 (mixer commit "Tablet mixer for Ableton Live").
The two share no code. When a shared part changes in one app (faders, gestures, undo, groups, sends, layers,
transport, history, Remote Script housekeeping), note it here and carry it over by hand.

| Date | Changed in | What | Ported |
|---|---|---|---|
| 2026-12-01 | Mixing Station | Sideways swipe on the device slots scrolls the lane (`attachLaneSwipe` in mixer.ts, `.slots button` touch-action) | no |
| 2026-12-01 | Mixing Station | Send knobs in rows of two, count in Settings (`prefs.sendKnobs`, `--send-rows`) | no |
| 2026-12-01 | Mixing Station | Gray meters on tracks muted by solo (`soloedOut` in strip.ts, `.mtr.out`) | no |
| 2026-12-01 | Mixing Station | Dim on the Main strip (`toggleDim` in server.ts, `dim` message, `.act.dim`) | no |
| 2026-12-01 | Mixing Station | Type scale one step smaller; slot names 10 px, 9 px in narrow (styles.css, DESIGN.md typography) | no |
| 2026-12-02 | Mixing Station | `start.sh` no longer `exec`s node, so the adb loop stops with the bridge; Dock app instead of the .command (`scripts/app/`, `make-app.sh`, `/status` in server.ts) | no |
| 2026-12-03 | Mixing Station | Lower latency: moves on `pointerrawupdate` and every 8 ms (`MOVE_EVENT`, `SEND_MS` in drag.ts); mute, solo, arm, Dim and transport act on press with the pressed state shown until Live answers (`press.ts`, `expectFlag` in store.ts); OSC timer 2 ms (`FAST_INTERVAL_MS`); meters and position at 50 per second (`METERS_S`); layer bar rebuilt only when it changed | no |
| 2026-12-03 | Mixing Station | Fine moves when a fader is grabbed beside its cap (`capEl`, `OFF_CAP` in drag.ts, `prefs.fineOffCap`); Write set layer became Automation with every automated parameter incl. volume, pan, sends (writelayer.ts); return tracks added, renamed and deleted from the tablet (`/tm/r/*`, `openReturnSheet`) | no |
| 2026-12-03 | Mixing Station | Native Mac app (Swift + WKWebView, `scripts/app/MixingStation.swift`) instead of the AppleScript applet: runs the bridge, mixer window for a second screen, status in the app and Dock menus; `/status` counts Mac windows apart (`mac`) | no |
| 2026-12-03 | Mixing Station | Long texts over UDP in parts (`/tm/evp` from Live, `/tm/part` to Live; `EV_PART_CHARS`, `joinPart`, `sendJson`); a too-long datagram is logged, never crashes the bridge; OSC and HTTP listen on loopback only | no |
| 2026-12-03 | Mixing Station | Track selection follows Live both ways: name tap selects (`selectTrack`, `/tm/t/select`, `seltrack` event), selected strip lighter (`.strip.cur`, `--strip-sel`), a second tap opens the track, selection from Live scrolls into view (`revealTrack`) | no |
| 2026-12-03 | Mixing Station | Double tap on a track name opens the track view, double tap in it closes (`nameDoubleTap` in press.ts); Cmd+Z / Shift+Cmd+Z undo and redo in Live (keydown in main.ts) | no |
| 2026-12-03 | Mixing Station | Cleanup: long texts split and joined in the OSC transport on both sides (`encodeDatagrams`/`PartJoiner` in osc.ts, `osc_server.py`); upstream AbletonOSC `/live/*` handlers and unused python-osc removed; send on faders follows its return (`ui.sendRet`); shared `MAX_RETURNS`, `sendLetter`; device index in store | no |
| 2026-12-03 | Mixing Station | Settings > Latency: screen ↔ bridge, bridge ↔ Live and fader echo (`latency.ts`, `pong` carries the bridge's stats, `setPingFast`) | no |

Device page code (`web/src/devices`, `web/src/ui/devicepage.ts`, `page`/`dev` messages, `/tm/d/watch`) exists only here.
