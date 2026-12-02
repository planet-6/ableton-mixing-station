#!/bin/sh
# Builds "Ableton Mixing Station.app" in the project folder: a Dock app that runs the bridge while it is open
# (scripts/app/main.applescript). Run it again after moving the project folder or changing the app script.
set -e
cd "$(dirname "$0")/.."
ROOT=$(pwd)
APP="$ROOT/Ableton Mixing Station.app"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

sed "s|__ROOT__|$ROOT|" scripts/app/main.applescript > "$TMP/main.applescript"
rm -rf "$APP"
osacompile -s -o "$APP" "$TMP/main.applescript"   # -s: stay open, so the Dock shows it running

# icon: scripts/app/icon.icns, made from icon.svg; it is rebuilt when rsvg-convert (brew install librsvg) is there
if command -v rsvg-convert >/dev/null 2>&1; then
  mkdir "$TMP/icon.iconset"
  for s in 16 32 128 256 512; do
    rsvg-convert -w $s -h $s scripts/app/icon.svg -o "$TMP/icon.iconset/icon_${s}x${s}.png"
    rsvg-convert -w $((s * 2)) -h $((s * 2)) scripts/app/icon.svg -o "$TMP/icon.iconset/icon_${s}x${s}@2x.png"
  done
  iconutil -c icns "$TMP/icon.iconset" -o scripts/app/icon.icns
fi
cp scripts/app/icon.icns "$APP/Contents/Resources/applet.icns"
rm -f "$APP/Contents/Resources/Assets.car"

PL="$APP/Contents/Info.plist"
plutil -replace CFBundleName -string "Ableton Mixing Station" "$PL"
plutil -replace CFBundleIdentifier -string "com.gregorkunc.abletonmixingstation" "$PL"
plutil -remove CFBundleIconName "$PL" 2>/dev/null || true

codesign --force --deep -s - "$APP"
touch "$APP"
echo "Built $APP"
