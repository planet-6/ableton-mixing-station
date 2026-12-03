<img src="scripts/app/icon.svg" width="88" alt="">

# Ableton Mixing Station

A touch mixing station for Ableton Live on an Android tablet, next to the mouse and keyboard. The tablet follows the
open set by itself (tracks, groups, returns, names, colors and devices appear without any mapping) and gives you
faders under your fingers, a page for every plugin and a fast way to write automation.

![The mixer: every track of the set with its devices, sends, pan, fader, meter, solo and arm](media/mixer.png)

## What it does

**A mixer you can touch.** Multitouch faders with meters, pan, sends (or sends on the faders), track on, solo and arm,
in Live's order with group strips. Layers show Tracks, Groups, Returns or your own selection of tracks; the Main strip
stays on the right, with a **Dim** button for quiet listening. The transport bar is Live's control bar: tempo,
position, play, stop, record, automation arm, loop, metronome, undo, redo and a history of every change, each of which
can be reverted.

**A page for every device.** Tap a device and the tablet shows its controls. Every page has the same frame, like a
console's channel screen: a graph for that kind of device, its main controls under it, the rest in sections and,
always in the same place on the right, the **In · Out · Mix** faders. About 30 kinds of device are recognized by the
plugin's name, or for an unknown plugin by what its controls do: a role dictionary knows that Threshold, Thresh and
CompThresh are the same control.

<table>
<tr>
<td width="50%"><img src="media/eq.png" alt="SSL channel strip: EQ curve with draggable bands and the compressor curve side by side"><br><sub><b>Channel strip</b>: EQ curve with draggable bands next to the dynamics</sub></td>
<td width="50%"><img src="media/comp.png" alt="Pro-C 2: transfer curve with the threshold point"><br><sub><b>Compressor</b>: transfer curve, drag the point for threshold</sub></td>
</tr>
<tr>
<td><img src="media/console.png" alt="CLA Drums: a row of faders with a choice under each"><br><sub><b>Fader console</b> (CLA, JJP, GW, OneKnob): one fader per control</sub></td>
<td><img src="media/stereo.png" alt="Ozone Imager: a width fan for each of four bands"><br><sub><b>Stereo</b>: width fan per band</sub></td>
</tr>
<tr>
<td><img src="media/multifx.png" alt="Space Rider: chorus, delay and reverb levels as bars"><br><sub><b>Multi-effect</b>: the level of each effect, sections per effect</sub></td>
<td><img src="media/limiter.png" alt="Pro-L 2: gain pushes the curve into the ceiling"><br><sub><b>Limiter</b>: drag gain into the ceiling</sub></td>
</tr>
</table>

Also covered: gates and expanders, clippers, 1176 and LA-2A kinds (big input and output with ratio buttons), spectral
EQs, de-essers and low-end plugins (shaded ranges), multiband dynamics (crossovers with each band's values), reverbs
(the tail), delays (the echo pattern), saturation (drive curve with harmonics), modulation (the LFO shape), pitch,
racks (named macros first) and instruments.

**Automation in one pass.** Pin any control and it gets a fader in the track's Automation panel; parameters that
already have automation are there by themselves, and **Recently touched** picks up what you just moved on the tablet
or in Live. The **Automation** layer shows every automated parameter of the whole set (devices, volume, pan and
sends) and every pinned one, colored by track, so many automations on many tracks can be ridden in one pass. Touch or Latch writing, Re-enable per parameter, and **Simplify** runs Live's Simplify
Envelope on the lane under the mouse.

![Automation on a track: faders for pinned and automated parameters, one with Re-enable](media/automation.png)

**A Mac app, no setup.** Ableton Mixing Station.app is a small native app (about 1 MB). It starts the bridge without
a Terminal window, keeps the tablet connected over USB or Wi-Fi debugging and stops everything when you quit it. Its
Dock icon opens the same mixer in a window of its own, for a second screen next to Live; the tablet keeps working
as before, and both can show different tracks or device pages at once.

Built for a Galaxy Tab S7 FE in landscape; any Android tablet with Chrome works. Live sends no plugin graphics, meters
or analyzers, so the graphs are drawn from the parameter values.

## How it fits together

```
remote-script/Mixing_Station   Remote Script inside Live (fork of AbletonOSC, Python)
bridge/src                  Node.js bridge: OSC to Live, WebSocket to the tablet, serves the app (no dependencies)
web/                        Tablet app: TypeScript without a framework, served with types stripped (no build step)
web/src/devices             Screen families, role dictionary, page layout and the curves drawn on the tablet
scripts/                    Install, start and the Mac app (scripts/app)
android/                    Optional APK: a minimal fullscreen WebView wrapper
media/                      Screenshots for this README
tools/mock-live.ts          A stand-in for Live with a small set, for UI work without Live (the screenshots use it)
tools/phase0                Measurement scripts for Live's undo and timing
```

Protocol between the parts: `PROTOCOL.md`. The app started as a copy of
[live-tablet-mixer](https://github.com/kuncgregor/live-tablet-mixer) and uses its own control surface and ports, so
both can run at the same time; `CHANGES-FROM-MIXER.md` lists what still has to be carried between them.

## Requirements

- macOS and Ableton Live 12 (12.4 or newer)
- Node.js 23.6 or newer: `brew install node`
- adb for the tablet: `brew install android-platform-tools`
- An Android tablet with Chrome
- Xcode or the Command Line Tools (`xcode-select --install`), to build the Mac app

Nothing else: the bridge has no npm dependencies and the web app has no build step.

## Install

1. Get the code:

   ```sh
   git clone https://github.com/planet-6/ableton-mixing-station.git
   cd ableton-mixing-station
   ```

2. Install the Remote Script into Live's User Library:

   ```sh
   scripts/install-remote-script.sh
   ```

3. Start (or restart) Live, then Settings > Link, Tempo & MIDI > Control Surface: pick **Mixing Station** in a free slot,
   with input and output set to None.

4. Build the Mac app:

   ```sh
   scripts/make-app.sh
   ```

   This compiles `scripts/app/MixingStation.swift` into **Ableton Mixing Station.app** in the project folder. Drag
   it to the Dock. The app remembers where the project is, so run the script again if you move the folder.
   Each build is a new ad-hoc signature, so macOS may ask again for Accessibility (needed by Simplify).

5. Prepare the tablet once: Settings > About tablet > Software information > tap **Build number** seven times, then
   Developer options > **USB debugging** on. Connect the cable and accept the prompt on the tablet.
   For Wi-Fi instead of the cable, turn on **Wireless debugging** and on the Mac run `adb pair <ip:port>` and
   `adb connect <ip:port>` with the values the tablet shows.

## Use

1. Open Live and your set.
2. Open **Ableton Mixing Station** from the Dock. The dot under its icon means the bridge is running. The bridge also
   keeps `adb reverse tcp:8810 tcp:8810` in place for every connected tablet.
3. On the tablet open **http://localhost:8810** in Chrome. Chrome's menu > **Add to Home screen** gives it an icon
   and a fullscreen window.
4. For the mixer on the Mac (a second screen next to Live), click the Dock icon or press Cmd+1: the app opens it in
   a window of its own, which can go full screen (Ctrl+Cmd+F). The mouse drags faders and knobs, the wheel scrolls
   the strips. Close the window and the bridge keeps running for the tablet; a window left open opens again at the
   next start. Any other browser or tablet still reaches the mixer at http://localhost:8810.
5. The app menu and the Dock menu show the status (Live connected, how many tablets). Quit the app (Cmd+Q, or Quit
   in its Dock menu) to stop everything.

The bridge writes to `~/Library/Logs/Ableton Mixing Station.log` (open it in Console.app). If something does not
connect, `scripts/start.sh` runs the same bridge in Terminal so you can watch it; quit the app first, as both use the
same ports.

| | |
|---|---|
| Live control surface | Mixing Station (folder `Mixing_Station`) |
| OSC (Live listens / bridge listens) | 11030 / 11031 |
| Bridge and tablet app | http://localhost:8810 (this Mac only; the tablet comes in through adb) |

## Using the tablet in detail

- Selection follows Live both ways: tap a track name and the track is selected in Live too (Live shows its devices),
  and its whole strip turns lighter, like Live's own mixer. Select a track in Live with the mouse and the tablet
  lights it as well, scrolling it into view when it is off screen.
- Double tap a track name, or tap a device slot, to open the track; double tap the name in the track view to close
  it again. Cmd+Z and Shift+Cmd+Z (or a tablet keyboard's Ctrl+Z) are Undo and Redo in Live. The workspace shows the track's strip, a list with **Automation** and the track's
  devices, and one panel on the right: the Automation faders or the page of the device tapped in the list.
  A device slot on a strip also opens the plugin window (or Live's Device View) on the computer, and a second tap
  closes the window; a device in the list opens only its page, and **Plugin window** (or **Show in Live**) does the
  same on demand.
- Knobs: drag up and down, slide sideways for fine steps, double tap for the default. Switches: tap. Choices: drag to
  step, tap for the list. Every change is one undo step and one history entry, as on the faders.
- Every page has the same frame: the family's graph, the main controls under it, the rest in sections, and the
  **In · Out · Mix** faders on the right in the same place for every plugin (a control the plugin lacks stays an
  empty slot). The family is found by the plugin's name (a table of common plugins in `families.ts`)
  or, for an unknown plugin, by its controls: a role dictionary knows that Threshold, Thresh and CompThresh are the
  same control (`web/src/devices/roles.ts`, `families.ts`).
- Graphs: EQ curves with draggable band points (EQ Eight, SSL and other EQs found by their Frq/Gain/Q names),
  transfer curves for compressors, gates, limiters and clippers (drag for threshold or gain into the ceiling), the
  input and ratio buttons of 1176 and LA-2A kinds, shaded ranges for spectral EQs, de-essers and low-end plugins,
  crossovers with each band's values for multiband dynamics, the reverb tail, the echo pattern and the levels of a
  multi-effect, a drive curve with its harmonics, the LFO shape, a stereo width fan, a fader console for CLA, JJP,
  GW and OneKnob plugins (each fader with its Color choice), and EQ plus dynamics side by side for channel strips.
  Families without a graph (pitch, triggers, restoration, racks, instruments) get the same frame with their main
  controls; racks list named macros first.
- EQ Eight: tap a band point to edit that band below the graph; drag a point sideways for frequency and up and down
  for gain.
- The pin on every cell adds the parameter to the track's Automation; **Recently touched** pins what you just moved
  on the tablet or in Live. The **Automation** layer holds, from all tracks, every parameter that has automation
  (device parameters, volume, pan, sends) and every pinned one, colored by track, so one pass can write parameters of
  several plugins and tracks. Tabs: All automation, Pinned, and named sets (stored in the set).
- Faders move only as far as the finger does. Grab the cap for full speed; grab the fader anywhere else (the track,
  the scale, beside the cap) for a quarter of the speed, for fine moves. Moving the finger sideways away from the
  fader slows it further. Settings > Fine moves beside the cap turns the quarter speed off.
- Return tracks: the Returns layer ends with **+ Return**, which adds one (with a send on every track; Live allows
  A to L). In a return's track view, **Rename or delete**; deleting asks once more and removes every send to it, and
  Undo in Live brings both back.
- Writing automation: controls get a red outline when Record and Automation Arm are on and fill red while they write;
  the status line names what is being written. Settings > Automation writing: **Touch** (writes while touched) or
  **Latch** (keeps writing after release until Stop or the loop wraps). Overridden automation has a **Re-enable**
  button per parameter.
- **Dim** on the Main strip turns the main volume down by 20 dB for listening and back up on the second tap (a fader
  move made while dimmed is kept). Live has no dim, so the bridge moves the main fader; it is locked while automation
  is recording, and a main fader that plays automation goes back to its envelope.
- Meters: while anything is soloed, only the tracks you hear (soloed tracks, their groups, tracks inside a soloed
  group, as Live reports them) keep colored meters; the rest turn gray.
- **Simplify** in the transport bar runs Live's Simplify Envelope: select part of an automation lane in Live with the
  mouse, leave the mouse over it, tap Simplify. The bridge brings Live to the front and picks the command from the
  context menu, so the Mac must allow Ableton Mixing Station (or Terminal, when the bridge runs there) under Privacy & Security >
  Accessibility.
- Plugins with many controls share no parameters until you click **Configure** on the device in Live and touch the
  controls you want (up to 128). The page says how and lists good picks for that kind of plugin (soothe3, InTrigger,
  Pro-MB, Ozone, Harmony Engine). Live sends no graphics, meters or analyzers; curves are drawn from the values, and
  a meter plugin's page points to its window.

## Develop

- Without Live: `node tools/mock-live.ts`, then `npm start` and open http://localhost:8810. Stop the mock before
  opening Live with Mixing Station selected (both use port 11030).
- Edit `web/` and reload the page; edit `bridge/src` and restart the bridge; edit `remote-script/Mixing_Station`, run
  `scripts/install-remote-script.sh`, then reselect Mixing Station in Live; edit `scripts/app`, run
  `scripts/make-app.sh`.
- Settings > Latency shows, while open, this screen's round trip to the bridge, the bridge's to Live, and a fader
  move until Live's value is back on this screen (median and slowest 5 %). Over Wi-Fi debugging the first one is
  higher and uneven; a busy Live raises the second. What you hear also waits for Live's audio buffer.
- Type check (dev only): `tsc -p tsconfig.json` with `typescript` and `@types/node` installed anywhere.

The Remote Script is a fork of [AbletonOSC](https://github.com/ideoforms/AbletonOSC) (MIT, see
`remote-script/Mixing_Station/LICENSE.md`). The typeface is Figtree (OFL, bundled in `web/assets/fonts`).
