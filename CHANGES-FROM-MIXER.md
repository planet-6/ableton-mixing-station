# Changes to port between the apps

Device Pages started as a full copy of the tablet mixer on 2026-12-01 (mixer commit "Tablet mixer for Ableton Live").
The two share no code. When a shared part changes in one app (faders, gestures, undo, groups, sends, layers,
transport, history, Remote Script housekeeping), note it here and carry it over by hand.

| Date | Changed in | What | Ported |
|---|---|---|---|
| 2026-12-01 | Device Pages | Sideways swipe on the device slots scrolls the lane (`attachLaneSwipe` in mixer.ts, `.slots button` touch-action) | no |
| 2026-12-01 | Device Pages | Send knobs in rows of two, count in Settings (`prefs.sendKnobs`, `--send-rows`) | no |
| 2026-12-01 | Device Pages | Gray meters on tracks muted by solo (`soloedOut` in strip.ts, `.mtr.out`) | no |
| 2026-12-01 | Device Pages | Dim on the Main strip (`toggleDim` in server.ts, `dim` message, `.act.dim`) | no |
| 2026-12-01 | Device Pages | Type scale one step smaller; slot names 10 px, 9 px in narrow (styles.css, DESIGN.md typography) | no |
| 2026-12-02 | Device Pages | `start.sh` no longer `exec`s node, so the adb loop stops with the bridge; Dock app instead of the .command (`scripts/app/`, `make-app.sh`, `/status` in server.ts) | no |

Device page code (`web/src/devices`, `web/src/ui/devicepage.ts`, `page`/`dev` messages, `/tm/d/watch`) exists only here.
