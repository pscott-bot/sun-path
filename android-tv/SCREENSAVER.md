# Sun Path as the Google TV screensaver

The app includes a screensaver (`SunPathDream`), which shows the page in `?screensaver` mode: no controls, the globe slowly zooms in to your place and back out, and the scene drifts so nothing burns in. Any button on the remote wakes the TV.

The screensaver shows the place you last chose in the Sun Path app on the TV, since both use the same storage.

## 1. Build and install

```bash
cd android-tv
./gradlew assembleDebug
adb connect <tv-ip-address>:5555
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

If `./gradlew` says it can't find Java, use Android Studio's JDK:

```bash
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
```

(Developer options and USB/network debugging must be on: Settings > System > About > tap "Android TV OS build" 7 times, then Settings > System > Developer options.)

## 2. Choose it as the screensaver

**In Settings (if your TV shows it):** Settings > System > Ambient mode (or Energy > Screensaver) > Screensaver > Sun Path.

**With adb (Google TV usually hides third-party screensavers):**

```bash
adb shell settings put secure screensaver_components com.sunpath.tv/.SunPathDream
adb shell settings put secure screensaver_enabled 1
```

Check it took:

```bash
adb shell settings get secure screensaver_components
```

To see it, leave the TV idle. On the Google TV Streamer the screensaver starts after the idle timeout (10 minutes by default: Settings > System > Energy). There's no way to start it straight away over adb: `Somnambulator` doesn't exist on Google TV, and `cmd dreams start-dreaming` needs root.

## Going back to Google's screensaver

```bash
adb shell settings put secure screensaver_components com.google.android.apps.tv.dreamx/.service.Backdrop
```

Or pick Ambient mode again in Settings. A system update can also reset this, in which case run the `screensaver_components` command again.
