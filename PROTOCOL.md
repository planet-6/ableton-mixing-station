# Protocol

Three parts, two links:

```
Ableton Live ── Mixing Station Remote Script ──OSC/UDP 11030↔11031── bridge (Node) ──WebSocket /ws on :8810── tablet
```

The bridge ↔ tablet message types live in `web/src/protocol.ts`, shared by both sides.

## Principles

- **Live is the source of truth.** The tablet shows only values Live reported. The one exception is a parameter
  under a finger: the tablet shows its local value until 250 ms after release, so the fader never jumps back on a
  late echo.
- **Full snapshot on (re)connect, then deltas.** On every Live connection the bridge requests `/tm/sync` and sends
  tablets a `hello`.
- **Stable ids** come from Live's objects (`T…` track, `D…` device, `P…` parameter). They survive reordering and
  grouping, not a Live restart, so pinned parameters and custom layers are stored by name inside the set.
- **A gesture is touch, move…, release.** The tablet sends `touch` only on the first movement (a tap never creates
  an empty undo step) and throttles moves to 120 messages per second per parameter. Moves follow Chrome's `pointerrawupdate` (every
  touch report, not once per frame) where the page is a secure context, as `http://localhost` is.
- **A gesture always ends.** Lift, `pointercancel`, lost capture, a dropped tablet link (the bridge releases that
  client's touches) and a dropped bridge (the Remote Script releases everything after 2.5 s without a heartbeat and
  closes the undo step).
- **One undo step per gesture.** The Remote Script opens `song.begin_undo_step()` on the first touch and closes it
  150 ms after the last finger lifts, or at once when another change arrives from the tablet (button, transport,
  next gesture). Closed in the same tick as its changes, Live folds a quick gesture into the next undo step. Each parameter also gets `begin_gesture` / `end_gesture` (touch behavior when recording).
- **Device pages** follow only the devices open on a tablet: the Remote Script adds value listeners for their
  parameters when a page opens and removes them when it closes, so a large set costs nothing extra. Quantized
  parameters are rounded to a step in Live.
- **Meters** are a separate stream (`m`, about 50 per second, changed values only), sent with the song position.
- **Buttons act on press.** Mute, solo, arm, Dim and the transport keys send on `pointerdown`; mute, solo, arm and
  Device On show the pressed state until Live reports it (at most 400 ms, then Live's state shows again).

## Bridge → tablet (`ToTablet`)

| `t` | Payload | When |
|---|---|---|
| `hello` | `live`, `song`, `layout`, `tracks`, `pos`, `sel`, `history`, `taper`, `layers`, `devs`, `recent`, `sets`, `latched` | on connect and after every sync with Live |
| `live` | `connected` | Live lost or found |
| `song` | partial `Song` | transport or undo state changed |
| `track` | whole `Track` | name, color, devices, mute/solo/arm or shown parameters changed |
| `layout` | track, return and main order | a track was added, deleted or moved |
| `v` | `id`, `v`, `s` (Live's value text) | watched parameter changed |
| `a` | `id`, `a` (0 none, 1 automated, 2 overridden) | automation state changed |
| `m` | `{ trackId: [l, r] }` | meters |
| `pos` | `b` (beats) | song position changed |
| `sel` | last touched parameter on the computer | a parameter was touched in Live or a plugin window |
| `selTrack` | `id` of the track selected in Live (or `null`) | the selection changed in Live or from a tablet |
| `dparams` | parameter list of a device | answer to `dparams` |
| `dev` | `DevicePage`: every parameter of a device (except Device On) with `items` (value names) for quantized ones, `cls`, `cdn` (the plugin's real name) | a tablet opened its page, after every sync, after Configure in Live |
| `devGone` | `id` | a device open on a page was deleted |
| `recent` | last 8 device parameters touched on a tablet or with the mouse in Live | a device parameter was touched |
| `sets` | named write sets (`[track, device, parameter]` names) | a set was saved |
| `latched` | parameter ids still writing after release | Latch started or a pass ended |
| `history` | whole history (up to 200 entries); `kind: 'undo'` entries note an Undo/Redo and what it changed | new entry |
| `layers` | custom layers | a layer was saved |
| `toast` | short text | plugin window opened, Device View shown, Undo/Redo with what changed |
| `pong` | `ts`, `live`, `echo` | answer to `ping`; `live` and `echo` are the bridge's latency (`{med, p95, n}` in ms): its heartbeat to the Remote Script and back, and a move until Live reports the value |

`taper` holds Live's value texts for volume and send at 101 evenly spaced points; the tablet places dB marks exactly
where Live has them.

## Tablet → bridge (`ToBridge`)

| `t` | Fields | Effect |
|---|---|---|
| `touch` / `move` / `release` | `id`, (`v`), (`latch`) | gesture on a parameter; `release` with `latch` while recording keeps the gesture open until Stop, Record or Automation Arm off, or the loop wrapping |
| `default` | `id` | double tap: Live's default value (one gesture, one history entry) |
| `track` | `id`, `prop` (`mute`, `solo`, `arm`, `fold`), `v` | strip buttons; the activator is inverted `mute`; `fold` sets a group's `fold_state` in Live (no history entry) |
| `devOn` | `id`, `on` | the device's "Device On" parameter |
| `selectTrack` | `id` | selects the track in Live (a tap on its name) |
| `returnAdd` | `name` | adds a return track at the end (empty name: Live's); the bridge refuses a 13th |
| `returnName` | `id`, `name` | renames a return track |
| `returnDel` | `id` | deletes a return track and every send to it |
| `reenable` | `id` | re-enables one parameter's overridden automation |
| `sets` | `sets` | stores named write sets in the set |
| `dim` | | toggles Dim (main volume −20 dB); the bridge answers every tablet with `dim {on, db}`, and `hello` carries `dim` |
| `simplify` | | the bridge runs Live's Simplify Envelope on the selection under the mouse (macOS UI scripting, needs Accessibility permission) |
| `page` | `id` or `null` | the device this tablet shows on its device page; Live listens to the union of all tablets' pages |
| `devOpen` | `id` | selects the device, shows Device View; for plugins toggles `is_editor_open` (a second tap closes the window) |
| `dparams` | `id` | requests a device's parameter list |
| `pin` | `id`, `on` | pins or unpins a parameter (stored on the track in the set) |
| `transport` | `action` | play, stop (second press: back to start), rec, overdub, autoArm, reenable, loop, metro, undo, redo |
| `revert` | `n` | restores a history entry (not recorded automation) |
| `layers` | `layers` | stores custom layers in the set |
| `ping` | `ts` | heartbeat every second (four times a second while Settings shows the latency); no `pong` for 2.5 s means the link is lost |

## Bridge ↔ Remote Script (OSC)

The bridge sends to `127.0.0.1:11030`; the Remote Script answers on `11031`. Both listen on `127.0.0.1` only, and the
bridge's HTTP and WebSocket port 8810 only on the loopback addresses: tablets arrive through `adb reverse`, so nothing
on the network can reach Live. macOS refuses UDP datagrams over 9216 bytes, so a message whose one text argument is
longer than 8000 bytes travels as `/tm/part` messages (address, id, part, parts, text), in either direction: the
sender's transport splits it (never inside a character) and the receiver's joins it and handles it as one message to
that address (`osc.ts` in the bridge, `osc_server.py` in the Remote Script).
Events from Live arrive as `/tm/ev`
with one JSON string (`e`: `song`, `track`, `layout`, `v`, `a`, `m`, `pos`, `sel`, `dparams`, `dev`, `devGone`, `taper`, `data`,
`sync_end`).

| Address | Arguments |
|---|---|
| `/tm/ping` | token; answered on `/tm/ping`. Heartbeat every 500 ms |
| `/tm/sync` | resend the whole set |
| `/tm/p/set`, `/tm/p/touch`, `/tm/p/release`, `/tm/p/default`, `/tm/p/re_enable` | parameter id (+ value) |
| `/tm/t/set` | track id, property, 0/1 |
| `/tm/t/select` | track id; Live's `selected_track` listener answers with a `seltrack` event |
| `/tm/r/add`, `/tm/r/name`, `/tm/r/del` | (name) / return id, name / return id; Live's `return_tracks` listener then resyncs the set |
| `/tm/d/on`, `/tm/d/open`, `/tm/d/params` | device id (+ 0/1) |
| `/tm/d/watch` | device ids open on device pages (at most 4); replaces the previous list, answered with `dev` / `devGone` events |
| `/tm/pin` | parameter id, 0/1 |
| `/tm/data/layers`, `/tm/data/sets` | layers or write sets JSON |
| `/tm/song/call` | method (`start_playing`, `undo`, `re_enable_automation`, …) |
| `/tm/song/set` | property, value |
| `/tm/debug/*`, `/tm/param/*`, `/tm/set/summary`, `/tm/song/state`, `/tm/track/devices`, `/tm/view/*` | probes for `tools/phase0`; `/tm/debug/fast <ms>` sets the OSC timer |

The Remote Script processes OSC from a `Live.Base.Timer` every 2 ms (at 5 ms it measured 4–5 ms median latency, 11 ms max, against about 100 ms on Live's own control surface tick). `/tm/debug/fast <ms>` changes the interval while Live runs; `npm run phase0 ping` measures it with the bridge stopped.
