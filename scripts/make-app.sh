#!/bin/sh
# Builds "Ableton Mixing Station.app" and installs it in /Applications: a small native app
# (scripts/app/MixingStation.swift) that runs the bridge while it is open and shows the mixer in a window for a second
# screen. Needs Xcode or the Command Line Tools (swiftc). Run it again after moving the project folder or changing the
# app's code. A running copy is quit (its bridge stops) and opened again once the new one is in place.
set -e
cd "$(dirname "$0")/.."
ROOT=$(pwd)
NAME="Ableton Mixing Station.app"
DEST="/Applications/$NAME"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
APP="$TMP/$NAME"   # built here, moved to /Applications at the end

xcrun swiftc -O -o "$TMP/MixingStation" scripts/app/MixingStation.swift

# icon: scripts/app/icon.icns, made from icon.svg; it is rebuilt when rsvg-convert (brew install librsvg) is there
if command -v rsvg-convert >/dev/null 2>&1; then
  mkdir "$TMP/icon.iconset"
  for s in 16 32 128 256 512; do
    rsvg-convert -w $s -h $s scripts/app/icon.svg -o "$TMP/icon.iconset/icon_${s}x${s}.png"
    rsvg-convert -w $((s * 2)) -h $((s * 2)) scripts/app/icon.svg -o "$TMP/icon.iconset/icon_${s}x${s}@2x.png"
  done
  iconutil -c icns "$TMP/icon.iconset" -o scripts/app/icon.icns
fi

mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$TMP/MixingStation" "$APP/Contents/MacOS/MixingStation"
cp scripts/app/icon.icns "$APP/Contents/Resources/AppIcon.icns"

PL="$APP/Contents/Info.plist"
cat > "$PL" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Ableton Mixing Station</string>
  <key>CFBundleDisplayName</key><string>Ableton Mixing Station</string>
  <key>CFBundleIdentifier</key><string>com.gregorkunc.abletonmixingstation</string>
  <key>CFBundleExecutable</key><string>MixingStation</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.1</string>
  <key>CFBundleVersion</key><string>2</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>MSProjectRoot</key><string></string>
</dict>
</plist>
PLIST
plutil -replace MSProjectRoot -string "$ROOT" "$PL"   # plutil escapes the path

codesign --force -s - "$APP"

running=
if pgrep -xq MixingStation; then
  running=1
  osascript -e 'quit app "Ableton Mixing Station"'
  i=0
  while pgrep -xq MixingStation; do
    i=$((i + 1))
    if [ $i -gt 50 ]; then echo "The running app did not quit; the new one was not installed." >&2; exit 1; fi
    sleep 0.1
  done
fi
rm -rf "$DEST"
mv "$APP" "$DEST"
touch "$DEST"
echo "Installed $DEST"
if [ -n "$running" ]; then open "$DEST"; fi
