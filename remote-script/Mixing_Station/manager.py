from ableton.v2.control_surface import ControlSurface

from . import abletonosc

import traceback
import logging
import os

logger = logging.getLogger("mixingstation")


class Manager(ControlSurface):
    """Control surface that Live loads: one OSC socket and the TabletHandler, which serves the bridge (/tm/*)."""

    def __init__(self, c_instance):
        ControlSurface.__init__(self, c_instance)
        self.handlers = []
        try:
            self.osc_server = abletonosc.OSCServer()
            self.schedule_message(0, self.tick)
            self.start_logging()
            with self.component_guard():
                self.handlers = [abletonosc.TabletHandler(self)]
            self.show_message("Mixing Station: Listening for OSC on port %d" % abletonosc.OSC_LISTEN_PORT)
            logger.info("Started on address %s" % str(self.osc_server._local_addr))
        except OSError as msg:
            self.show_message("Mixing Station: Couldn't bind to port %d (%s)" % (abletonosc.OSC_LISTEN_PORT, msg))
            logger.info("Couldn't bind to port %d (%s)" % (abletonosc.OSC_LISTEN_PORT, msg))

    def start_logging(self):
        """Logs to logs/abletonosc.log next to the script and relays errors to the bridge as /live/error."""
        log_dir = os.path.join(os.path.dirname(os.path.realpath(__file__)), "logs")
        if not os.path.exists(log_dir):
            os.mkdir(log_dir, 0o755)
        self.log_file_handler = logging.FileHandler(os.path.join(log_dir, "abletonosc.log"))
        self.log_file_handler.setLevel(logging.INFO)
        self.log_file_handler.setFormatter(logging.Formatter('(%(asctime)s) [%(levelname)s] %(message)s'))
        logger.addHandler(self.log_file_handler)

        class LiveOSCErrorLogHandler(logging.StreamHandler):
            def emit(handler, record):
                message = record.getMessage()
                message = message[message.index(":") + 2:] if ": " in message else message
                try:
                    self.osc_server.send("/live/error", (message,))
                except OSError:
                    pass  # the bridge is gone; nothing more to do
        self.live_osc_error_handler = LiveOSCErrorLogHandler()
        self.live_osc_error_handler.setLevel(logging.ERROR)
        logger.addHandler(self.live_osc_error_handler)

    def stop_logging(self):
        logger.removeHandler(self.log_file_handler)
        logger.removeHandler(self.live_osc_error_handler)

    def tick(self):
        """Live's ~100 ms control surface tick; TabletHandler's own 2 ms timer does the real work."""
        self.osc_server.process()
        self.schedule_message(1, self.tick)

    def disconnect(self):
        logger.info("Disconnecting...")
        self.stop_logging()
        # TabletHandler owns a Live timer and listeners; stop them before the socket closes, or they keep ticking
        # against a closed socket and the old song after a new set is loaded
        for handler in self.handlers:
            try:
                handler.clear_api()
            except Exception:
                logger.warning("clear_api failed on disconnect: %s" % traceback.format_exc())
        self.osc_server.clear_handlers()
        self.osc_server.shutdown()
        super().disconnect()
