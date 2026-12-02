# APK (minimal WebView wrapper)

The same web app, opened from `http://localhost:8810` in a fullscreen WebView: landscape, screen stays on,
system bars hidden, Back ignored, retries until the bridge answers. No libraries; expected size about 1 MB.

Build (needs JDK 17 and the Android SDK, for example through Android Studio):

1. Open the `android/` folder in Android Studio and let it create the Gradle wrapper, or run `gradle wrapper`.
2. `./gradlew assembleRelease` (signed with the debug key for personal use).
3. Install: `adb install -r app/build/outputs/apk/release/app-release.apk`.

The tablet still needs `adb reverse tcp:8810 tcp:8810`, which `scripts/start.sh` keeps in place.
