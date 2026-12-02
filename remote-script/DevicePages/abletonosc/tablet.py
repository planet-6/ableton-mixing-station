"""
Device Pages extensions on top of AbletonOSC.

Addressing used by every /tm/* message:
  track ref:  "t<i>" = song.tracks[i], "r<i>" = song.return_tracks[i], "m" = master track
  param ref:  "vol", "pan", "s<i>" (send i), "d<j>.p<k>" (top-level device j, parameter k)
"""
from typing import Tuple, Any, Optional
import time
import traceback

import Live

import importlib

from .handler import AbletonOSCHandler
from . import tablet_state

# /live/api/reload runs the reload list of the Manager that Live loaded at startup; reloading the state
# module here keeps it current even when that list predates it.
importlib.reload(tablet_state)
TabletState = tablet_state.TabletState

FAST_INTERVAL_MS = 5


class TabletHandler(AbletonOSCHandler):
    def __init__(self, manager):
        # init_api() runs inside super().__init__, so state it needs must exist first
        self._param_listeners = {}
        self._view_listeners = []
        self._fast_timer = None
        self._fast_interval = 0
        self._state = None
        super().__init__(manager)
        self.class_identifier = "tm"
        self._state = TabletState(self.song, self.osc_server.send, self.logger)
        # Process OSC every few ms instead of only on Live's ~100 ms control surface tick
        self._set_fast_processing(FAST_INTERVAL_MS)

    def _set_fast_processing(self, interval_ms: int):
        if self._fast_timer is not None:
            self._fast_timer.stop()
            self._fast_timer = None
        self._fast_interval = 0
        if interval_ms > 0:
            self._fast_timer = Live.Base.Timer(callback=self._tick, interval=int(interval_ms),
                                               repeat=True, start=True)
            self._fast_interval = int(interval_ms)

    def _tick(self):
        # An exception would stop Live's timer for good, so nothing may escape
        try:
            self.osc_server.process()
            if self._state is not None:
                self._state.housekeeping()
        except Exception:
            self.logger.warning("tick failed: %s" % traceback.format_exc())

    # ------------------------------------------------------------------
    # Resolution helpers
    # ------------------------------------------------------------------
    def _track(self, ref: str):
        if ref == "m":
            return self.song.master_track
        if ref.startswith("t"):
            return self.song.tracks[int(ref[1:])]
        if ref.startswith("r"):
            return self.song.return_tracks[int(ref[1:])]
        raise ValueError("Unknown track ref: %s" % ref)

    def _param(self, tref: str, pref: str):
        track = self._track(tref)
        mixer = track.mixer_device
        if pref == "vol":
            return mixer.volume
        if pref == "pan":
            return mixer.panning
        if pref.startswith("s"):
            return mixer.sends[int(pref[1:])]
        if pref.startswith("d"):
            device_index, param_index = pref[1:].split(".p")
            return track.devices[int(device_index)].parameters[int(param_index)]
        raise ValueError("Unknown param ref: %s" % pref)

    def _all_tracks(self):
        for i, track in enumerate(self.song.tracks):
            yield "t%d" % i, track
        for i, track in enumerate(self.song.return_tracks):
            yield "r%d" % i, track
        yield "m", self.song.master_track

    def _find_param(self, param) -> Optional[Tuple[str, str]]:
        """Reverse lookup of a DeviceParameter to (track ref, param ref)."""
        if param is None:
            return None
        for tref, track in self._all_tracks():
            mixer = track.mixer_device
            if param == mixer.volume:
                return tref, "vol"
            if param == mixer.panning:
                return tref, "pan"
            for s, send in enumerate(mixer.sends):
                if param == send:
                    return tref, "s%d" % s
            for d, device in enumerate(track.devices):
                for p, device_param in enumerate(device.parameters):
                    if param == device_param:
                        return tref, "d%d.p%d" % (d, p)
        return None

    def _param_state(self, tref, pref, param) -> Tuple:
        return (tref, pref, float(param.value), float(param.min), float(param.max),
                str(param), int(param.automation_state), str(param.name))

    def _resolve_path(self, path: str):
        """Objects reachable for introspection. No eval: fixed roots only."""
        app = Live.Application.get_application()
        roots = {
            "song": lambda: self.song,
            "song.view": lambda: self.song.view,
            "app": lambda: app,
            "app.view": lambda: app.view,
            "Live": lambda: Live,
            "Live.Base": lambda: Live.Base,
            "Live.Base.Timer": lambda: Live.Base.Timer,
            "Live.Song": lambda: Live.Song,
            "Live.Device": lambda: Live.Device,
            "Live.PluginDevice": lambda: Live.PluginDevice,
            "Live.DeviceParameter": lambda: Live.DeviceParameter,
            "manager": lambda: self.manager,
        }
        if path in roots:
            return roots[path]()
        kind, _, rest = path.partition(":")
        if kind == "track":
            return self._track(rest)
        if kind == "device":
            tref, d = rest.split(":")
            return self._track(tref).devices[int(d)]
        if kind == "param":
            tref, pref = rest.split(":")
            return self._param(tref, pref)
        raise ValueError("Unknown path: %s" % path)

    # ------------------------------------------------------------------
    # API
    # ------------------------------------------------------------------
    def init_api(self):
        server = self.osc_server

        def ping(params):
            # Echo the client's token immediately; also the bridge heartbeat
            if self._state is not None:
                self._state.heard_from_bridge()
            return (params[0] if params else "", time.time())

        st = lambda: self._state

        def sync(params):
            st().sync()

        def p_set(params):
            st().set_value(str(params[0]), float(params[1]))

        def p_touch(params):
            st().touch(str(params[0]))

        def p_release(params):
            st().release(str(params[0]))

        def p_default(params):
            st().set_default(str(params[0]))

        def p_re_enable(params):
            st().re_enable(str(params[0]))

        def t_set(params):
            st().set_track(str(params[0]), str(params[1]), bool(params[2]))

        def d_on(params):
            st().device_on(str(params[0]), bool(params[1]))

        def d_open(params):
            return (str(params[0]), st().open_device(str(params[0])))

        def d_params(params):
            st().device_params(str(params[0]))

        def d_watch(params):
            st().set_pages([str(p) for p in params])

        def pin(params):
            st().pin(str(params[0]), bool(params[1]))

        def layers(params):
            st().set_layers(str(params[0]))

        def sets(params):
            st().set_sets(str(params[0]))

        def song_state(params):
            s = self.song
            return (
                "is_playing", int(s.is_playing),
                "record_mode", int(s.record_mode),
                "session_automation_record", int(s.session_automation_record),
                "re_enable_automation_enabled", int(s.re_enable_automation_enabled),
                "arrangement_overdub", int(s.arrangement_overdub),
                "loop", int(s.loop),
                "metronome", int(s.metronome),
                "tempo", float(s.tempo),
                "can_undo", int(s.can_undo),
                "can_redo", int(s.can_redo),
                "current_song_time", float(s.current_song_time),
            )

        def song_call(params):
            method = str(params[0])
            allowed = ("undo", "redo", "re_enable_automation", "start_playing",
                       "stop_playing", "continue_playing", "begin_undo_step", "end_undo_step")
            if method not in allowed:
                raise ValueError("Method not allowed: %s" % method)
            st().flush_undo()
            getattr(self.song, method)()
            return (method, "ok")

        def song_set(params):
            prop, value = str(params[0]), params[1]
            allowed = {"record_mode": bool, "session_automation_record": bool,
                       "arrangement_overdub": bool, "loop": bool, "metronome": bool,
                       "tempo": float, "current_song_time": float}
            if prop not in allowed:
                raise ValueError("Property not allowed: %s" % prop)
            st().flush_undo()
            setattr(self.song, prop, allowed[prop](value))
            return (prop, getattr(self.song, prop))

        def set_summary(params):
            rows = []
            for tref, track in self._all_tracks():
                kind = "master" if tref == "m" else "return" if tref.startswith("r") else (
                    "group" if track.is_foldable else "midi" if track.has_midi_input else "audio")
                parent = ""
                if tref.startswith("t") and track.is_grouped:
                    parent = "t%d" % list(self.song.tracks).index(track.group_track)
                arm = int(track.arm) if tref.startswith("t") and track.can_be_armed else -1
                rows.extend([tref, kind, str(track.name), int(track.color), parent,
                             len(track.devices), arm])
            return tuple(rows)

        def devices(params):
            tref = str(params[0])
            rows = [tref]
            for device in self._track(tref).devices:
                rows.extend([str(device.name), str(device.class_name), int(device.type),
                             int(device.is_active), len(device.parameters),
                             str(device.parameters[0].name) if len(device.parameters) else ""])
            return tuple(rows)

        def device_params(params):
            tref, d = str(params[0]), int(params[1])
            rows = [tref, d]
            for p in self._track(tref).devices[d].parameters:
                rows.extend([str(p.name), float(p.value), int(p.automation_state)])
            return tuple(rows)

        def param_get(params):
            tref, pref = str(params[0]), str(params[1])
            return self._param_state(tref, pref, self._param(tref, pref))

        def param_set(params):
            tref, pref, value = str(params[0]), str(params[1]), float(params[2])
            param = self._param(tref, pref)
            param.value = max(param.min, min(param.max, value))

        def param_begin(params):
            self._param(str(params[0]), str(params[1])).begin_gesture()

        def param_end(params):
            self._param(str(params[0]), str(params[1])).end_gesture()

        def param_re_enable(params):
            self._param(str(params[0]), str(params[1])).re_enable_automation()

        def param_listen(params):
            tref, pref = str(params[0]), str(params[1])
            key = (tref, pref)
            if key in self._param_listeners:
                return param_get(params)
            param = self._param(tref, pref)

            def on_value():
                server.send("/tm/param/value", (tref, pref, float(param.value), str(param), time.time()))

            def on_automation():
                server.send("/tm/param/automation_state", (tref, pref, int(param.automation_state)))

            param.add_value_listener(on_value)
            param.add_automation_state_listener(on_automation)
            self._param_listeners[key] = (param, on_value, on_automation)
            return param_get(params)

        def param_unlisten(params):
            key = (str(params[0]), str(params[1]))
            entry = self._param_listeners.pop(key, None)
            if entry:
                param, on_value, on_automation = entry
                param.remove_value_listener(on_value)
                param.remove_automation_state_listener(on_automation)

        def selected_parameter(params):
            param = self.song.view.selected_parameter
            found = self._find_param(param)
            if found is None:
                return ("", "", str(param.name) if param is not None else "")
            return (found[0], found[1], str(param.name))

        def listen_selected_parameter(params):
            if self._view_listeners:
                return selected_parameter(params)

            def on_selected():
                server.send("/tm/view/selected_parameter", selected_parameter(()))

            self.song.view.add_selected_parameter_listener(on_selected)
            self._view_listeners.append(("selected_parameter", on_selected))
            return selected_parameter(params)

        def select_device(params):
            tref, d = str(params[0]), int(params[1])
            track = self._track(tref)
            device = track.devices[d]
            self.song.view.selected_track = track
            self.song.view.select_device(device)
            app_view = Live.Application.get_application().view
            app_view.show_view("Detail")
            app_view.show_view("Detail/DeviceChain")
            return (tref, d, str(device.name))

        def plugin_editor(params):
            # PluginDevice.is_editor_open (Live 12.4): get, or set when a third arg is given
            tref, d = str(params[0]), int(params[1])
            device = self._track(tref).devices[d]
            if len(params) > 2:
                device.is_editor_open = bool(params[2])
            return (tref, d, int(device.is_editor_open))

        def debug_dir(params):
            obj = self._resolve_path(str(params[0]))
            return tuple(name for name in dir(obj) if not name.startswith("__"))

        def debug_doc(params):
            obj = self._resolve_path(str(params[0]))
            attr = getattr(obj, str(params[1]))
            doc = getattr(attr, "__doc__", "") or ""
            return (str(params[1]), doc[:4000])

        def debug_get(params):
            obj = self._resolve_path(str(params[0]))
            return (str(params[1]), repr(getattr(obj, str(params[1]))))

        def fast_processing(params):
            if params:
                self._set_fast_processing(int(params[0]))
            return (self._fast_interval,)

        handlers = {
            "/tm/ping": ping,
            "/tm/sync": sync,
            "/tm/p/set": p_set,
            "/tm/p/touch": p_touch,
            "/tm/p/release": p_release,
            "/tm/p/default": p_default,
            "/tm/p/re_enable": p_re_enable,
            "/tm/t/set": t_set,
            "/tm/d/on": d_on,
            "/tm/d/open": d_open,
            "/tm/d/params": d_params,
            "/tm/d/watch": d_watch,
            "/tm/pin": pin,
            "/tm/data/layers": layers,
            "/tm/data/sets": sets,
            "/tm/debug/fast": fast_processing,
            "/tm/song/state": song_state,
            "/tm/song/call": song_call,
            "/tm/song/set": song_set,
            "/tm/set/summary": set_summary,
            "/tm/track/devices": devices,
            "/tm/device/params": device_params,
            "/tm/param/get": param_get,
            "/tm/param/set": param_set,
            "/tm/param/begin_gesture": param_begin,
            "/tm/param/end_gesture": param_end,
            "/tm/param/re_enable": param_re_enable,
            "/tm/param/listen": param_listen,
            "/tm/param/unlisten": param_unlisten,
            "/tm/view/get/selected_parameter": selected_parameter,
            "/tm/view/listen/selected_parameter": listen_selected_parameter,
            "/tm/view/select_device": select_device,
            "/tm/device/editor": plugin_editor,
            "/tm/debug/dir": debug_dir,
            "/tm/debug/doc": debug_doc,
            "/tm/debug/get": debug_get,
        }
        for address, fn in handlers.items():
            server.add_handler(address, self._guarded(address, fn))

    def _guarded(self, address, fn):
        """Report failures to the client instead of only to the log."""
        def wrapper(params):
            try:
                return fn(params)
            except Exception as e:
                self.logger.warning("%s failed: %s" % (address, traceback.format_exc()))
                self.osc_server.send("/tm/error", (address, "%s: %s" % (type(e).__name__, e)))
                return None
        return wrapper

    def clear_api(self):
        super().clear_api()
        self._set_fast_processing(0)
        if self._state is not None:
            self._state.shutdown()
            self._state = None
        for param, on_value, on_automation in self._param_listeners.values():
            try:
                param.remove_value_listener(on_value)
                param.remove_automation_state_listener(on_automation)
            except Exception:
                pass
        self._param_listeners = {}
        for prop, fn in self._view_listeners:
            try:
                getattr(self.song.view, "remove_%s_listener" % prop)(fn)
            except Exception:
                pass
        self._view_listeners = []
