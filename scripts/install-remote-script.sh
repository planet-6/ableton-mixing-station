#!/bin/sh
# Copies the Mixing Station Remote Script into Live's User Library (Live does not reliably load
# symlinked Remote Scripts). Run again after changing the script, then reselect it in Live.
# The folder is Mixing_Station: Live lists Control Surfaces with underscores shown as spaces.
set -e
NAME=Mixing_Station
SRC="$(cd "$(dirname "$0")/.." && pwd)/remote-script/$NAME"
DEST_DIR="$HOME/Music/Ableton/User Library/Remote Scripts"
mkdir -p "$DEST_DIR"
[ -L "$DEST_DIR/$NAME" ] && rm "$DEST_DIR/$NAME"
# the same script was installed as DevicePages before the rename; both would want port 11030
if [ -e "$DEST_DIR/DevicePages/abletonosc/tablet.py" ] || [ -L "$DEST_DIR/DevicePages" ]; then
  rm -rf "$DEST_DIR/DevicePages"
  echo "Removed the old $DEST_DIR/DevicePages (now $NAME)"
fi
rsync -a --delete --exclude logs --exclude __pycache__ "$SRC/" "$DEST_DIR/$NAME/"
echo "Installed $DEST_DIR/$NAME"
