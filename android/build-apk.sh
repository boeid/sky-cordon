#!/usr/bin/env bash
#
# build-apk.sh - build the web app, then the debug APK that wraps it.
#
#   1. in the parent directory:  npm ci  &&  npm run build   (creates ../dist)
#   2. in this directory:        ./gradlew :app:assembleDebug
#   3. prints the path and size of the APK
#
# Usage:
#   ./build-apk.sh              full build
#   ./build-apk.sh --skip-web   reuse the existing ../dist (skips both npm steps)
#
# Run ./setup-sdk.sh once before the first build.

set -euo pipefail

ANDROID_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$ANDROID_DIR")"
DIST_DIR="$PROJECT_DIR/dist"
APK="$ANDROID_DIR/app/build/outputs/apk/debug/app-debug.apk"

log() { printf '\n==> %s\n' "$*"; }
die() {
    printf '\nERROR: %s\n' "$1" >&2
    shift || true
    for line in "$@"; do printf '       %s\n' "$line" >&2; done
    exit 1
}

SKIP_WEB=0
for argument in "$@"; do
    case "$argument" in
        --skip-web) SKIP_WEB=1 ;;
        -h | --help)
            sed -n '2,/^$/p' "${BASH_SOURCE[0]}" | sed -e 's/^# \{0,1\}//' -e 's/^#$//'
            exit 0
            ;;
        *) die "Unknown option: $argument" "Usage: ./build-apk.sh [--skip-web]" ;;
    esac
done

# ---- 1. web build ------------------------------------------------------------

if [ "$SKIP_WEB" -eq 0 ]; then
    command -v npm >/dev/null 2>&1 || die "npm was not found on PATH." "Install Node.js 22.12 or newer."
    [ -f "$PROJECT_DIR/package.json" ] || die "No package.json in $PROJECT_DIR." \
        "This script expects the web project in the parent directory of android/."

    log "Installing web dependencies (npm ci) in $PROJECT_DIR"
    (cd "$PROJECT_DIR" && npm ci)

    log "Building the web app (npm run build)"
    (cd "$PROJECT_DIR" && npm run build)
else
    log "Skipping the web build (--skip-web); using $DIST_DIR as it is"
fi

[ -f "$DIST_DIR/index.html" ] || die "$DIST_DIR/index.html does not exist." \
    "The web build did not produce it. Run \"npm run build\" in $PROJECT_DIR and check its output."

# ---- 2. Android build --------------------------------------------------------

SDK_CONFIGURED=0
if [ -f "$ANDROID_DIR/local.properties" ] && grep -q -E '^[[:space:]]*sdk\.dir[[:space:]]*[=:]' "$ANDROID_DIR/local.properties"; then
    SDK_CONFIGURED=1
elif [ -n "${ANDROID_HOME:-}" ] || [ -n "${ANDROID_SDK_ROOT:-}" ]; then
    SDK_CONFIGURED=1
fi
[ "$SDK_CONFIGURED" -eq 1 ] || die "No Android SDK is configured." \
    "Run $ANDROID_DIR/setup-sdk.sh first (it installs the SDK and writes local.properties)."

log "Building the debug APK (./gradlew :app:assembleDebug)"
(cd "$ANDROID_DIR" && ./gradlew :app:assembleDebug)

# ---- 3. result ---------------------------------------------------------------

[ -f "$APK" ] || die "Gradle finished but $APK does not exist." \
    "Look for the APK under $ANDROID_DIR/app/build/outputs/apk/."

APK_BYTES="$(wc -c <"$APK" | tr -d '[:space:]')"
APK_MEGABYTES="$(awk -v bytes="$APK_BYTES" 'BEGIN { printf "%.1f", bytes / 1048576 }')"

log "Done"
printf '    APK  : %s\n' "$APK"
printf '    Size : %s MB (%s bytes)\n' "$APK_MEGABYTES" "$APK_BYTES"
printf '\n    Install on a connected phone:  adb install -r "%s"\n' "$APK"
