# Sky Cordon for Android

A small Android app: one full-screen, landscape WebView that shows the web build
(`../dist`) packed inside the APK. The only permission is INTERNET.

## Build

You need a JDK 17 or newer (built with 21), `curl` or `wget`, `unzip`, and, for
the web build, Node 22.12 or newer. Linux or macOS (only Linux was tried). The
SDK and Gradle files take about 1.5 GB of disk.

All commands run in `android/`.

1. Install the Android SDK, once. This accepts Google's SDK licences for you
   (https://developer.android.com/studio/terms).

       ./setup-sdk.sh

   It installs into `$HOME/android-sdk` and writes `local.properties`. For
   another place: `SKY_ANDROID_SDK=/opt/android-sdk ./setup-sdk.sh`.

2. Build the web app and the debug APK.

       ./build-apk.sh              # runs npm ci, npm run build, then Gradle
       ./build-apk.sh --skip-web   # packs the existing ../dist as it is

The APK is `app/build/outputs/apk/debug/app-debug.apk` (about 70 MB).

To pack a web build from another directory:

    ./gradlew :app:assembleDebug -PskyCordon.webDist=/path/to/dist

To run Android lint:

    ./gradlew :app:lintDebug

## Install on a phone

The phone needs Android 8.0 or newer.

**With a cable.** Turn on Developer options and USB debugging on the phone,
connect it, accept the question on the phone, then:

    $HOME/android-sdk/platform-tools/adb install -r app/build/outputs/apk/debug/app-debug.apk

**Without a computer tool.** Copy `app-debug.apk` to the phone (cable, cloud
drive, e-mail to yourself), open it in the file manager, and allow that app to
install unknown apps when Android asks.

Debug builds are signed with `keys/debug.keystore`, on every computer alike, so
a new APK installs over the last one and keeps the saved games. It is a
throwaway debug key with a public password (`android`): it must never sign a
store release. Anyone can sign with it, so a phone cannot tell your test build
from somebody else's: install only APKs you built yourself or whose source you
trust, and give other people a build signed with a private key of your own (see
"Sign a release"). Android refuses to update an app signed with a different key;
such an app has to be uninstalled first, which deletes its saved games.

If the game stutters on a slow phone, choose *Low* under Menu, *Settings*,
*Graphics quality*. The sharp map streams pictures and uses mobile data; it can
be switched off there too.

Page errors from a debug build appear in Logcat:

    $HOME/android-sdk/platform-tools/adb logcat -s SkyCordon SkyCordonJS

A debug build can also be inspected from `chrome://inspect` in desktop Chrome.

## Sign a release

A release build comes out unsigned and cannot be installed until you sign it.
Make a key once. Keep the file and its password safe: without them you cannot
publish an update. Do not commit it.

    keytool -genkeypair -v -keystore skycordon-release.jks -alias skycordon -keyalg RSA -keysize 4096 -validity 10000

Then build, sign and check:

    ./gradlew :app:assembleRelease
    $HOME/android-sdk/build-tools/36.0.0/apksigner sign --ks skycordon-release.jks --ks-key-alias skycordon --v4-signing-enabled false --out sky-cordon.apk app/build/outputs/apk/release/app-release-unsigned.apk
    $HOME/android-sdk/build-tools/36.0.0/apksigner verify --verbose --print-certs sky-cordon.apk

Raise `versionCode` in `app/build.gradle.kts` for every APK you hand out, debug
builds too.
Publishing on Google Play (app bundle, store checks) has not been tried.

## Versions

They are the newest stable releases that existed in December 2026 and built
together. Android versions are in `gradle/libs.versions.toml`.

| What | Version | Why |
| --- | --- | --- |
| Gradle | 9.9.4 | Current Gradle release; wrapper and download checksums verified |
| Android Gradle plugin | 9.5.3 | Newest stable; 9.6.0 was a release candidate |
| Kotlin | 2.5.0 | Newest stable; replaces the plugin's default 2.2.10 |
| compileSdk / targetSdk | 37.2 / 37 | Newest stable platform |
| minSdk | 26 (Android 8.0) | Project decision |
| Build-tools | 36.0.0 | The plugin's default (37.0.0 exists) |
| androidx.activity | 1.13.1 | Newest stable |
| androidx.core | 1.20.0 | Newest stable |
| androidx.webkit | 1.18.0 | Newest stable |
| SDK command-line tools | 24.0 | Newest; downloads Google's `android` CLI on first use |

Lint reports 0 errors and 3 warnings, all left on purpose:

- Fixed orientation is ignored on large screens from Android 16. Games are
  exempt, and the manifest declares a game.
- No `fullBackupContent`: backup is already off on Android 11 and older.
- `mipmap-anydpi-v26` could be named `mipmap-anydpi`. Cosmetic.

## Not tested

The builds 0.1.0 to 0.3.0 were played on one phone, without measurements; it got hot.
This one (0.5.0) has not been on a phone or an emulator: the build, the APK's contents
and signature, and the web files (in desktop Chromium) were checked. None of the
following was checked for it:

- Installing and starting the APK.
- The game inside Android WebView: speed, memory use, heat, WebGL on a real GPU.
  Since 0.2.0 the map is drawn sharper and needs more of all of them; since 0.4.0 it is
  drawn far less often, which should keep the phone cooler.
- Which WebView version is needed. The web build targets ES2022, so a phone
  whose WebView was never updated may show only a black screen.
- Whether a 90 or 120 Hz screen goes down to 60 Hz for the game, as the app asks.
- Touch controls, the back button and back gesture, pause and resume.
- Full screen, camera cutouts (whether the page gets the safe-area insets), the
  on-screen keyboard, copy and paste.
- Sound.
- Online terrain over a mobile network, and behaviour with no network.
- Saved games surviving an app update or a restart.
- Recovery when Android kills the WebView process.
- Tablets, foldables, split screen.
- A signed release build on a device.
