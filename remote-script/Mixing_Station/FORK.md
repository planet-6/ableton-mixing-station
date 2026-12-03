# Mixing Station Remote Script

Fork of [AbletonOSC](https://github.com/ideoforms/AbletonOSC) (MIT, see LICENSE.md),
upstream commit `0ca68214bd62c9b5cb641ca34006cfd70ba94430` (2025-11-19).

Kept from upstream: the OSC socket (`abletonosc/osc_server.py`), the handler base class (`abletonosc/handler.py`)
and the parts of python-osc it needs (`pythonosc/`: messages, bundles, the message builder, type parsing).

Changes from upstream:
- Upstream's `/live/*` API (song, track, clip, clip slot, device, scene, view, MIDI map, application handlers,
  introspection) and the unused parts of python-osc are removed: the app speaks only `/tm/*`.
- `abletonosc/tablet.py` and `tablet_state.py`: the `/tm/*` API of the Mixing Station app (see PROTOCOL.md), plus the
  probes `tools/phase0` uses for measurements.
- `manager.py`: loads only `TabletHandler`; errors still reach the bridge as `/live/error`.
- Listens on 127.0.0.1:11030 and replies to 11031 (upstream: 0.0.0.0:11000 / 11001).

Install with `scripts/install-remote-script.sh`, then pick **Mixing Station** as a Control Surface
in Live: Settings > Link, Tempo & MIDI.
