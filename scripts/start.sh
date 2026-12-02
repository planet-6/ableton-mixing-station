#!/bin/sh
# Starts the bridge and keeps `adb reverse` in place so the tablet reaches it at http://localhost:8810
# (USB cable or Android Wireless debugging). Stop with Ctrl+C.
cd "$(dirname "$0")/.." || exit 1
PORT=8810

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is missing. Install it with: brew install node" >&2
  exit 1
fi

if command -v adb >/dev/null 2>&1; then
  (
    while true; do
      for serial in $(adb devices | awk 'NR>1 && $2=="device" {print $1}'); do
        adb -s "$serial" reverse tcp:$PORT tcp:$PORT >/dev/null 2>&1
      done
      sleep 3
    done
  ) &
  ADB_LOOP=$!
  trap 'kill $ADB_LOOP 2>/dev/null' EXIT INT TERM
  echo "adb: forwarding tablet localhost:$PORT to this computer (re-checked every 3 s)"
else
  echo "adb not found: USB/Wireless debugging is unavailable. Install with: brew install android-platform-tools"
fi

# not exec: the shell has to stay so its trap stops the adb loop when the bridge exits
node --no-warnings bridge/src/server.ts
