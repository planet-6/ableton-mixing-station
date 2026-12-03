"""
Publishes the Live set to the bridge as JSON events on /tm/ev and executes bridge commands.

Every Live object gets a stable id from its _live_ptr ("T…" track, "D…" device, "P…" parameter),
so ids survive track reordering. Events (one JSON object per OSC message):

  song      transport and undo state (partial updates after the first one)
  layout    order of track, return and master ids
  track     full description of one track (mixer params, devices, shown device params)
  v         value change of a watched parameter     {"id", "v", "s"}
  a         automation state change                 {"id", "a"}
  m         meters                                  {"v": {trackId: [l, r]}}
  pos       song position in beats                  {"b"}
  sel       last touched parameter on the computer
  dparams   parameter list of one device (for the parameter browser)
  dev       every parameter of a device open on a tablet device page (resent after each sync)
  devGone   a device open on a tablet page was deleted
  sync_end  end of a full sync
"""
import json
import time

import Live

KIND_LIVE, KIND_PLUGIN, KIND_RACK = "live", "plugin", "rack"
SONG_PROPS = ("is_playing", "record_mode", "session_automation_record", "re_enable_automation_enabled",
              "arrangement_overdub", "loop", "metronome", "tempo", "signature_numerator",
              "signature_denominator")
# Stored inside the user's Live sets: the names stay as they were before the rename, or sets lose their pins and layers
PIN_KEY = "device_pages_pins"
LAYERS_KEY = "device_pages_layers"
SETS_KEY = "device_pages_sets"
SCAN_SLICE = 400          # device parameters checked per housekeeping pass
METERS_S = 0.02           # meters and song position, 50 per second
HOUSEKEEPING_S = 0.04     # undo state, automation scan
TOUCH_TIMEOUT_S = 2.5     # release touches when the bridge goes silent
DEVICE_PAGES_MAX = 4      # devices watched at once (one per open tablet page)
ITEMS_MAX = 64            # value names sent for quantized parameters with at most this many steps
UNDO_CLOSE_S = 0.15       # a gesture's undo step closes a few ticks after release; closed in the same tick as
                          # its changes, Live folds them into the next undo step (measured: 3/3 merged at once, 0/6 at 150 ms)


def hex_color(value):
    return "#%06x" % (int(value) & 0xFFFFFF)


def default_value(param):
    """Live raises RuntimeError (not AttributeError) for parameter types without a default value."""
    try:
        return float(param.default_value)
    except Exception:
        return float(param.min)


class TabletState:
    def __init__(self, song, send, logger):
        self.song = song
        self._send_raw = send
        self.logger = logger
        self._objs = {}            # id -> Live object
        self._listeners = []       # (subject, prop, fn) for removal
        self._track_ids = []
        self._dirty = set()
        self._shown = {}           # track id -> {param id: (device, param)}
        self._scan = []
        self._scan_pos = 0
        self._touches = set()
        self._undo_open = False
        self._undo_close_at = None
        self._last_rx = time.monotonic()
        self._last_housekeeping = 0.0
        self._last_meters = 0.0
        self._meters = {}
        self._song_cache = {}
        self._last_pos = None
        self._watched = set()
        self._needs_rebuild = False
        self._pages = []           # device ids open on tablet device pages
        self._page_listeners = []
        self._build()

    # ------------------------------------------------------------------ ids
    def oid(self, prefix, obj):
        key = "%s%x" % (prefix, obj._live_ptr)
        self._objs[key] = obj
        return key

    def obj(self, key):
        return self._objs.get(key)

    def emit(self, event, **fields):
        fields["e"] = event
        # a long event (a track with many automated parameters, a device page) goes out in parts: see osc_server.py
        self._send_raw("/tm/ev", (json.dumps(fields, separators=(",", ":")),))

    # ------------------------------------------------------------ listeners
    def _listen(self, subject, prop, fn):
        try:
            getattr(subject, "add_%s_listener" % prop)(fn)
        except (AttributeError, RuntimeError) as e:
            self.logger.info("No %s listener on %s: %s" % (prop, subject, e))
            return
        self._listeners.append((subject, prop, fn))

    def _clear_listeners(self):
        for subject, prop, fn in self._listeners:
            try:
                getattr(subject, "remove_%s_listener" % prop)(fn)
            except Exception:
                pass
        self._listeners = []
        self._watched = set()

    def shutdown(self):
        self._release_all()
        self._clear_page_listeners()
        self._clear_listeners()

    # ------------------------------------------------------------- structure
    def _all_tracks(self):
        song = self.song
        return list(song.tracks) + list(song.return_tracks) + [song.master_track]

    def _build(self):
        """(Re)register every listener. Called on start and whenever tracks are added or removed."""
        self._clear_listeners()
        self._objs = {}
        self._shown = {}
        song = self.song
        for prop in SONG_PROPS:
            self._listen(song, prop, lambda p=prop: self._song_changed(p))
        self._listen(song, "tracks", self._structure_changed)
        self._listen(song, "return_tracks", self._structure_changed)
        self._listen(song, "visible_tracks", self._structure_changed)
        self._listen(song.view, "selected_parameter", self._selected_changed)
        self._listen(song.view, "selected_track", self._selected_track_changed)
        self._track_ids = []
        for track in self._all_tracks():
            tid = self.oid("T", track)
            self._track_ids.append(tid)
            self._watch_track(tid, track)
        self._rebuild_scan()

    def _structure_changed(self):
        # Listeners must not be added or removed inside a Live notification; rebuild on the next tick
        self._needs_rebuild = True

    def _watch_track(self, tid, track):
        mark = lambda: self._dirty.add(tid)
        for prop in ("name", "color"):
            self._listen(track, prop, mark)
        self._listen(track, "devices", self._structure_changed)
        if track != self.song.master_track:
            for prop in ("mute", "solo", "muted_via_solo"):
                self._listen(track, prop, mark)
        if track.can_be_armed:
            self._listen(track, "arm", mark)
        if track.is_foldable:
            self._listen(track, "fold_state", mark)
        mixer = track.mixer_device
        self._listen(mixer, "sends", lambda: self._structure_changed())
        for param in [mixer.volume, mixer.panning] + list(mixer.sends):
            self._watch_param(param)
        for device in track.devices:
            self._listen(device, "name", mark)
            self._listen(device, "parameters", self._structure_changed)
            if len(device.parameters):
                on_param = device.parameters[0]
                self._listen(on_param, "value", mark)
        self._shown[tid] = self._collect_shown(tid, track)
        for pid, (device, param) in self._shown[tid].items():
            self._watch_param(param)

    def _watch_param(self, param):
        pid = self.oid("P", param)
        if pid in self._watched:
            return pid
        self._watched.add(pid)
        self._listen(param, "value",
                     lambda p=param, i=pid: self.emit("v", id=i, v=p.value, s=str(p)))
        self._listen(param, "automation_state",
                     lambda p=param, i=pid: self._automation_changed(i, p))
        return pid

    def _automation_changed(self, pid, param):
        self.emit("a", id=pid, a=int(param.automation_state))

    # ------------------------------------------------ shown device parameters
    def _pins(self, track):
        try:
            return json.loads(track.get_data(PIN_KEY, "[]") or "[]")
        except Exception:
            return []

    def _resolve_pin(self, track, pin):
        """A pin is [device index, param index, device name, param name]; names win if indices moved."""
        d_index, p_index, d_name, p_name = pin
        devices = list(track.devices)
        candidates = []
        if 0 <= d_index < len(devices) and devices[d_index].name == d_name:
            candidates.append(devices[d_index])
        candidates += [d for d in devices if d.name == d_name and d not in candidates]
        for device in candidates:
            params = list(device.parameters)
            if 0 <= p_index < len(params) and params[p_index].name == p_name:
                return device, params[p_index]
            for param in params:
                if param.name == p_name:
                    return device, param
        return None

    def _collect_shown(self, tid, track):
        """Device parameters shown in the track view: automated ones plus pinned ones."""
        shown = {}
        for device in track.devices:
            for param in list(device.parameters)[1:]:
                if param.automation_state != 0:
                    shown[self.oid("P", param)] = (device, param)
        for pin in self._pins(track):
            found = self._resolve_pin(track, pin)
            if found:
                shown[self.oid("P", found[1])] = found
        return shown

    def _rebuild_scan(self):
        self._scan = []
        for track in self._all_tracks():
            tid = self.oid("T", track)
            for device in track.devices:
                for param in list(device.parameters)[1:]:
                    self._scan.append((tid, param))
        self._scan_pos = 0

    def _scan_slice(self):
        if not self._scan:
            return
        end = min(len(self._scan), self._scan_pos + SCAN_SLICE)
        for tid, param in self._scan[self._scan_pos:end]:
            try:
                automated = param.automation_state != 0
            except Exception:
                continue
            pid = "P%x" % param._live_ptr
            if automated != (pid in self._shown.get(tid, {})) and not self._is_pinned(tid, pid):
                self._dirty.add(tid)
        self._scan_pos = 0 if end >= len(self._scan) else end

    def _is_pinned(self, tid, pid):
        track = self.obj(tid)
        if track is None:
            return False
        for pin in self._pins(track):
            found = self._resolve_pin(track, pin)
            if found and "P%x" % found[1]._live_ptr == pid:
                return True
        return False

    # ----------------------------------------------------------- serializing
    def param_json(self, param):
        pid = self.oid("P", param)
        return {"id": pid, "name": str(param.name), "v": param.value, "s": str(param),
                "min": param.min, "max": param.max, "d": default_value(param),
                "a": int(param.automation_state), "q": bool(param.is_quantized)}

    def track_json(self, tid, track):
        song = self.song
        is_master = track == song.master_track
        is_return = track in list(song.return_tracks)
        if is_master:
            kind = "master"
        elif is_return:
            kind = "return"
        elif track.is_foldable:
            kind = "group"
        elif track.has_midi_input:
            kind = "midi"
        else:
            kind = "audio"
        mixer = track.mixer_device
        devices = []
        for device in track.devices:
            cls = str(device.class_name)
            dkind = KIND_PLUGIN if cls in ("PluginDevice", "AuPluginDevice") or hasattr(device, "is_editor_open") \
                else KIND_RACK if device.can_have_chains else KIND_LIVE
            on = bool(device.parameters[0].value) if len(device.parameters) else True
            devices.append({"id": self.oid("D", device), "name": str(device.name), "cls": cls,
                            "k": dkind, "on": on,
                            "onP": self.oid("P", device.parameters[0]) if len(device.parameters) else None})
        pins = set()
        for pin in self._pins(track):
            found = self._resolve_pin(track, pin)
            if found:
                pins.add(self.oid("P", found[1]))
        params = []
        self._shown[tid] = self._collect_shown(tid, track)
        for pid, (device, param) in self._shown[tid].items():
            try:
                item = self.param_json(param)
            except Exception as e:
                self.logger.warning("parameter %s skipped: %s" % (pid, e))
                continue
            item["dev"] = self.oid("D", device)
            item["devName"] = str(device.name)
            item["pin"] = pid in pins
            params.append(item)
        data = {
            "id": tid, "kind": kind, "name": str(track.name), "color": hex_color(track.color),
            "parent": self.oid("T", track.group_track) if (not is_master and not is_return and track.is_grouped) else None,
            "vol": self.param_json(mixer.volume), "pan": self.param_json(mixer.panning),
            "sends": [self.param_json(s) for s in mixer.sends],
            "devices": devices, "params": params,
        }
        if not is_master:
            data["mute"] = bool(track.mute)
            data["solo"] = bool(track.solo)
            data["mutedViaSolo"] = bool(track.muted_via_solo)
        data["arm"] = bool(track.arm) if track.can_be_armed else None
        if track.is_foldable:
            data["folded"] = bool(track.fold_state)
        return data

    def song_json(self):
        song = self.song
        out = {p: getattr(song, p) for p in SONG_PROPS}
        out["can_undo"] = bool(song.can_undo)
        out["can_redo"] = bool(song.can_redo)
        return out

    # ---------------------------------------------------------------- events
    def sync(self):
        song = self.song
        self._song_cache = self.song_json()
        self.emit("song", full=True, **self._song_cache)
        for track in self._all_tracks():
            tid = self.oid("T", track)
            try:
                self.emit("track", **self.track_json(tid, track))
            except Exception as e:
                # one odd track must not stop the sync; the tablet simply leaves it out
                self.logger.warning("track %s skipped in sync: %s" % (tid, e))
        self.emit("layout",
                  tracks=[self.oid("T", t) for t in song.tracks],
                  returns=[self.oid("T", t) for t in song.return_tracks],
                  master=self.oid("T", song.master_track),
                  returnNames=[str(t.name) for t in song.return_tracks])
        self._selected_changed()
        self.emit_taper()
        self.emit("data", layers=self.song.get_data(LAYERS_KEY, "[]") or "[]",
                  sets=self.song.get_data(SETS_KEY, "[]") or "[]")
        self._watch_pages()
        self._selected_track_changed()
        self.emit("sync_end")

    def emit_taper(self):
        """Live's own value texts at 101 points, so the tablet can label dB scales exactly."""
        steps = [i / 100.0 for i in range(101)]
        vol = self.song.master_track.mixer_device.volume
        out = {"vol": [vol.str_for_value(v) for v in steps]}
        for track in self.song.tracks:
            if len(track.mixer_device.sends):
                send = track.mixer_device.sends[0]
                out["send"] = [send.str_for_value(v) for v in steps]
                break
        self.emit("taper", **out)

    def set_layers(self, text):
        self.song.set_data(LAYERS_KEY, text)
        self.emit("data", layers=text)

    def set_sets(self, text):
        self.song.set_data(SETS_KEY, text)
        self.emit("data", sets=text)

    def _song_changed(self, prop):
        value = getattr(self.song, prop)
        self._song_cache[prop] = value
        self.emit("song", **{prop: value})

    def _selected_track_changed(self):
        track = self.song.view.selected_track
        self.emit("seltrack", id=self.oid("T", track) if track is not None else None)

    def select_track(self, tid):
        """Selects the track in Live, as a click on its title would; Live then shows its devices."""
        track = self.obj(tid)
        if track is not None and track != self.song.view.selected_track:
            self.song.view.selected_track = track

    def _selected_changed(self):
        param = self.song.view.selected_parameter
        if param is None:
            return  # clicking elsewhere clears it in Live; the bridge keeps the last real one
        payload = self.param_json(param)
        parent = param.canonical_parent
        track = getattr(parent, "canonical_parent", None)
        if track is not None and track in self._all_tracks():
            payload["track"] = self.oid("T", track)
            payload["trackName"] = str(track.name)
            if isinstance(parent, Live.Device.Device):
                payload["dev"] = self.oid("D", parent)
                payload["devName"] = str(parent.name)
        self.emit("sel", **payload)

    def housekeeping(self):
        """Called from the fast timer; does the periodic work at its own pace."""
        if self._needs_rebuild:
            self._needs_rebuild = False
            self._dirty = set()
            self._build()
            self.sync()
        if self._dirty:
            dirty, self._dirty = self._dirty, set()
            for tid in dirty:
                track = self.obj(tid)
                if track is None:
                    continue
                try:
                    self.emit("track", **self.track_json(tid, track))
                    for pid, (device, param) in self._shown[tid].items():
                        self._watch_param(param)
                except Exception as e:
                    self.logger.warning("track refresh failed: %s" % e)

        now = time.monotonic()
        if self._undo_close_at is not None and now >= self._undo_close_at:
            self.flush_undo()
        if self._touches and now - self._last_rx > TOUCH_TIMEOUT_S:
            self.logger.warning("Bridge silent with open touches; releasing them")
            self._release_all()
        song = self.song
        if now - self._last_meters >= METERS_S:
            self._last_meters = now
            self._emit_meters(song)
        if now - self._last_housekeeping < HOUSEKEEPING_S:
            return
        self._last_housekeeping = now
        for prop in ("can_undo", "can_redo"):
            value = bool(getattr(song, prop))
            if self._song_cache.get(prop) != value:
                self._song_cache[prop] = value
                self.emit("song", **{prop: value})
        self._scan_slice()

    def _emit_meters(self, song):
        pos = round(song.current_song_time, 3)
        if pos != self._last_pos:
            self._last_pos = pos
            self.emit("pos", b=pos)
        meters = {}
        for track in self._all_tracks():
            try:
                level = (round(track.output_meter_left, 3), round(track.output_meter_right, 3))
            except Exception:
                continue
            key = "T%x" % track._live_ptr
            if self._meters.get(key) != level:
                meters[key] = level
                self._meters[key] = level
        if meters:
            self.emit("m", v=meters)

    # --------------------------------------------------------------- commands
    def touch(self, pid):
        self._last_rx = time.monotonic()
        param = self.obj(pid)
        if param is None or pid in self._touches:
            return
        if not self._touches:
            self.flush_undo()
            self.song.begin_undo_step()
            self._undo_open = True
        self._touches.add(pid)
        param.begin_gesture()

    def release(self, pid):
        self._last_rx = time.monotonic()
        param = self.obj(pid)
        if pid not in self._touches:
            return
        self._touches.discard(pid)
        if param is not None:
            param.end_gesture()
        if not self._touches and self._undo_open:
            self._undo_close_at = time.monotonic() + UNDO_CLOSE_S

    def flush_undo(self):
        """Closes a released gesture's undo step now, before any other change from the tablet."""
        self._undo_close_at = None
        if self._undo_open and not self._touches:
            self._undo_open = False
            self.song.end_undo_step()

    def _release_all(self):
        for pid in list(self._touches):
            try:
                self.release(pid)
            except Exception:
                pass
        self._touches = set()
        try:
            self.flush_undo()
        except Exception:
            self._undo_open = False

    def heard_from_bridge(self):
        self._last_rx = time.monotonic()

    def set_value(self, pid, value):
        self._last_rx = time.monotonic()
        param = self.obj(pid)
        if param is None:
            return
        value = max(param.min, min(param.max, float(value)))
        param.value = float(round(value)) if param.is_quantized else value

    def set_default(self, pid):
        param = self.obj(pid)
        if param is not None and not param.is_quantized:
            param.value = default_value(param)

    def re_enable(self, pid):
        param = self.obj(pid)
        if param is not None:
            param.re_enable_automation()

    def set_track(self, tid, prop, value):
        track = self.obj(tid)
        if track is None or prop not in ("mute", "solo", "arm", "fold_state"):
            return
        self.flush_undo()
        setattr(track, prop, bool(value))

    # ------------------------------------------------------------ return tracks
    # Adding or deleting a return changes every track's sends; the return_tracks listener rebuilds and resyncs.
    def add_return(self, name):
        self.flush_undo()
        self.song.create_return_track()
        name = name.strip()
        if name:
            self.song.return_tracks[-1].name = name

    def _return(self, tid):
        track = self.obj(tid)
        return track if track is not None and track in list(self.song.return_tracks) else None

    def rename_return(self, tid, name):
        track = self._return(tid)
        name = name.strip()
        if track is not None and name:
            self.flush_undo()
            track.name = name

    def delete_return(self, tid):
        track = self._return(tid)
        if track is not None:
            self.flush_undo()
            self.song.delete_return_track(list(self.song.return_tracks).index(track))

    def device_on(self, did, on):
        device = self.obj(did)
        if device is not None and len(device.parameters):
            self.flush_undo()
            device.parameters[0].value = 1.0 if on else 0.0

    def open_device(self, did):
        """Plugins: toggles the plugin window. Live devices: selects the device and shows Device View."""
        device = self.obj(did)
        if device is None:
            return "missing"
        if hasattr(device, "is_editor_open") and device.is_editor_open:
            device.is_editor_open = False
            return "closed"
        track = device.canonical_parent
        try:
            self.song.view.selected_track = track
        except Exception:
            pass
        self.song.view.select_device(device)
        app_view = Live.Application.get_application().view
        app_view.show_view("Detail")
        app_view.show_view("Detail/DeviceChain")
        if hasattr(device, "is_editor_open"):
            device.is_editor_open = True
            return "window"
        return "device_view"

    def device_params(self, did):
        device = self.obj(did)
        if device is None:
            return
        self.emit("dparams", dev=did, list=[{"id": self.oid("P", p), "name": str(p.name)}
                                           for p in list(device.parameters)[1:]])

    def pin(self, pid, on):
        param = self.obj(pid)
        if param is None:
            return
        device = param.canonical_parent
        track = device.canonical_parent
        devices = list(track.devices)
        if device not in devices:
            return  # parameters inside racks are not pinnable yet
        pins = [p for p in self._pins(track) if self._resolve_pin(track, p) is None
                or self._resolve_pin(track, p)[1] != param]
        if on:
            pins.append([devices.index(device), list(device.parameters).index(param),
                         str(device.name), str(param.name)])
        track.set_data(PIN_KEY, json.dumps(pins))
        self._dirty.add(self.oid("T", track))

    # ---------------------------------------------------------- device pages
    def device_json(self, did, device):
        """Every parameter of a device (except Device On, which the page shows as its power button)."""
        params = []
        for param in list(device.parameters)[1:]:
            try:
                item = self.param_json(param)
            except Exception as e:
                self.logger.warning("page parameter skipped: %s" % e)
                continue
            if param.is_quantized:
                try:
                    items = [str(x) for x in param.value_items]
                    if 0 < len(items) <= ITEMS_MAX:
                        item["items"] = items
                except Exception:
                    pass
            params.append(item)
        track = device.canonical_parent
        return {"id": did, "track": self.oid("T", track) if track in self._all_tracks() else None,
                "name": str(device.name), "cls": str(device.class_name),
                "cdn": str(getattr(device, "class_display_name", "") or ""), "params": params}

    def set_pages(self, ids):
        self._pages = [str(i) for i in ids if i][:DEVICE_PAGES_MAX]
        self._watch_pages()

    def _clear_page_listeners(self):
        for subject, prop, fn in self._page_listeners:
            try:
                getattr(subject, "remove_%s_listener" % prop)(fn)
            except Exception:
                pass
        self._page_listeners = []

    def _watch_pages(self):
        """Sends each open page's parameters and listens to their values; the mixer's own listeners stay as they are."""
        self._clear_page_listeners()
        for did in self._pages:
            device = self.obj(did)
            if device is None:
                self.emit("devGone", id=did)
                continue
            try:
                page = self.device_json(did, device)
            except Exception as e:
                self.logger.warning("device page %s failed: %s" % (did, e))
                self.emit("devGone", id=did)
                continue
            self.emit("dev", **page)
            for param in list(device.parameters)[1:]:
                pid = "P%x" % param._live_ptr
                if pid in self._watched:
                    continue
                for prop, fn in (("value", lambda p=param, i=pid: self.emit("v", id=i, v=p.value, s=str(p))),
                                 ("automation_state", lambda p=param, i=pid: self._automation_changed(i, p))):
                    try:
                        getattr(param, "add_%s_listener" % prop)(fn)
                        self._page_listeners.append((param, prop, fn))
                    except Exception:
                        pass
