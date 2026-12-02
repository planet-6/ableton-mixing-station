#!/bin/sh
# Copies the DevicePages Remote Script into Live's User Library (Live does not reliably load
# symlinked Remote Scripts). Run again after changing the script, then reselect it in Live.
set -e
SRC="$(cd "$(dirname "$0")/.." && pwd)/remote-script/DevicePages"
DEST_DIR="$HOME/Music/Ableton/User Library/Remote Scripts"
mkdir -p "$DEST_DIR"
[ -L "$DEST_DIR/DevicePages" ] && rm "$DEST_DIR/DevicePages"
rsync -a --delete --exclude logs --exclude __pycache__ "$SRC/" "$DEST_DIR/DevicePages/"
echo "Installed $DEST_DIR/DevicePages"
