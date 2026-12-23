#!/usr/bin/env bash
#
# setup-sdk.sh - install the Android SDK packages this project builds with.
#
# What it does (safe to run again at any time; finished steps are skipped):
#   1. downloads Google's official Android command-line tools (sdkmanager)
#   2. accepts the Android SDK licences on your behalf
#   3. installs platform-tools, the compile platform and the build-tools
#      that gradle/libs.versions.toml asks for
#   4. writes local.properties (sdk.dir=...) next to this script
#   5. prints what to do next
#
# NOTE: running this script accepts the Android SDK licence agreements
# (https://developer.android.com/studio/terms). Read them first if you have not.
#
# Command-line tools 24.0 deprecate "sdkmanager": it now forwards to Google's
# "android" CLI, which downloads itself from dl.google.com on first use, lists
# packages as "platforms/android-37.2" (older releases: "platforms;android-37.2")
# and no longer needs --licenses. This script works with both behaviours.
#
# Needs: a JDK 17 or newer, curl (or wget), unzip, and network access to
# dl.google.com. Linux and macOS only; on Windows use Android Studio's SDK Manager.
#
# Environment:
#   SKY_ANDROID_SDK              where to install the SDK (default: $HOME/android-sdk)
#   HTTPS_PROXY                  http proxy to use, e.g. http://127.0.0.1:3128 (optional)
#   SKY_ANDROID_REPOSITORY_URL   where to fetch the command-line tools archive from
#                                (default: https://dl.google.com/android/repository)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CATALOG="$SCRIPT_DIR/gradle/libs.versions.toml"
LOCAL_PROPERTIES="$SCRIPT_DIR/local.properties"
SDK_ROOT="${SKY_ANDROID_SDK:-$HOME/android-sdk}"

REPOSITORY_URL="${SKY_ANDROID_REPOSITORY_URL:-https://dl.google.com/android/repository}"
# Bootstrap package: command-line tools 24.0 (build 17093898), the newest stable
# release in Google's SDK repository index on 22 December 2026. The unversioned
# "latest" name is what https://developer.android.com/studio links to and is the
# fallback. Once installed, sdkmanager can update itself.
CMDLINE_TOOLS_BUILD="17093898"
CMDLINE_TOOLS_SHA1_LINUX="004febf4fc1c08a429c3a8bb9811ce5b48c69652"

log() { printf '\n==> %s\n' "$*"; }
info() { printf '    %s\n' "$*"; }
die() {
    printf '\nERROR: %s\n' "$1" >&2
    shift || true
    for line in "$@"; do printf '       %s\n' "$line" >&2; done
    exit 1
}

need() {
    command -v "$1" >/dev/null 2>&1 || die "\"$1\" is required but was not found on PATH." "$2"
}

# Reads   name = "value"   from the version catalog.
catalog_version() {
    local value
    value="$(sed -n -E "s/^[[:space:]]*$1[[:space:]]*=[[:space:]]*\"([^\"]+)\".*$/\1/p" "$CATALOG" | head -n 1)"
    [ -n "$value" ] || die "Cannot read \"$1\" from $CATALOG." "Expected a line of the form: $1 = \"...\""
    printf '%s' "$value"
}

download() {
    # download <url> <destination>
    if command -v curl >/dev/null 2>&1; then
        curl --fail --location --silent --show-error --retry 2 --output "$2" "$1"
    else
        wget --quiet --tries=3 --output-document="$2" "$1"
    fi
}

# ---- what to install ---------------------------------------------------------

[ -f "$CATALOG" ] || die "Version catalog not found: $CATALOG"

COMPILE_SDK="$(catalog_version compileSdk)"
COMPILE_SDK_MINOR="$(catalog_version compileSdkMinor)"
BUILD_TOOLS="$(catalog_version buildTools)"

case "$COMPILE_SDK$COMPILE_SDK_MINOR" in
    *[!0-9]*) die "compileSdk and compileSdkMinor in $CATALOG must be whole numbers." ;;
esac

# Platform packages are named android-<major>.<minor> from API 37 on (37.0, 37.1,
# 37.2). Up to API 36 the first release has no minor part (android-36, android-36.1).
if [ "$COMPILE_SDK" -ge 37 ] || [ "$COMPILE_SDK_MINOR" -gt 0 ]; then
    PLATFORM_DIR="android-$COMPILE_SDK.$COMPILE_SDK_MINOR"
else
    PLATFORM_DIR="android-$COMPILE_SDK"
fi
PLATFORM_PACKAGE="platforms;$PLATFORM_DIR"
BUILD_TOOLS_PACKAGE="build-tools;$BUILD_TOOLS"

case "$(uname -s)" in
    Linux) HOST_OS="linux" ;;
    Darwin) HOST_OS="mac" ;;
    *) die "Unsupported system: $(uname -s)." "Install the packages with Android Studio's SDK Manager instead:" \
        "platform-tools, $PLATFORM_PACKAGE, $BUILD_TOOLS_PACKAGE" ;;
esac

log "Sky Cordon Android SDK setup"
info "SDK directory : $SDK_ROOT"
info "Packages      : platform-tools, $PLATFORM_PACKAGE, $BUILD_TOOLS_PACKAGE"

# ---- prerequisites -----------------------------------------------------------

need java "Install a JDK 17 or newer (the Android Gradle plugin needs it as well)."
need unzip "Install unzip (for example: apt-get install unzip)."
if ! command -v curl >/dev/null 2>&1 && ! command -v wget >/dev/null 2>&1; then
    die "Neither curl nor wget was found on PATH." "Install one of them."
fi

JAVA_VERSION="$(java -version 2>&1 | awk -F'"' '/ version "/ { print $2; exit }')"
JAVA_MAJOR="${JAVA_VERSION%%.*}"
if [ "$JAVA_MAJOR" = "1" ]; then
    JAVA_MAJOR="$(printf '%s' "$JAVA_VERSION" | cut -d. -f2)"
fi
case "$JAVA_MAJOR" in
    '' | *[!0-9]*) info "Could not determine the Java version (\"$JAVA_VERSION\"); continuing." ;;
    *) [ "$JAVA_MAJOR" -ge 17 ] || die "Java $JAVA_VERSION found, but JDK 17 or newer is required." ;;
esac

# ---- step 1: command-line tools ------------------------------------------------

SDKMANAGER="$SDK_ROOT/cmdline-tools/latest/bin/sdkmanager"
WORK_DIR=""
cleanup() { if [ -n "$WORK_DIR" ] && [ -d "$WORK_DIR" ]; then rm -rf "$WORK_DIR"; fi; }
trap cleanup EXIT

if [ -x "$SDKMANAGER" ]; then
    log "Command-line tools already installed"
else
    log "Downloading the Android command-line tools"
    WORK_DIR="$(mktemp -d)"
    ARCHIVE="$WORK_DIR/commandlinetools.zip"
    PINNED_URL="$REPOSITORY_URL/commandlinetools-$HOST_OS-${CMDLINE_TOOLS_BUILD}_latest.zip"
    LATEST_URL="$REPOSITORY_URL/commandlinetools-${HOST_OS}_latest.zip"

    DOWNLOADED_FROM=""
    for url in "$PINNED_URL" "$LATEST_URL"; do
        info "$url"
        if download "$url" "$ARCHIVE"; then
            DOWNLOADED_FROM="$url"
            break
        fi
        info "(download failed, trying the next location)"
    done
    [ -n "$DOWNLOADED_FROM" ] || die "Could not download the command-line tools." \
        "Check that this machine can reach https://dl.google.com (directly or through HTTPS_PROXY)." \
        "Tried: $PINNED_URL" \
        "       $LATEST_URL"

    if [ "$DOWNLOADED_FROM" = "$PINNED_URL" ] && [ "$HOST_OS" = "linux" ] && command -v sha1sum >/dev/null 2>&1; then
        ACTUAL_SHA1="$(sha1sum "$ARCHIVE" | cut -d' ' -f1)"
        [ "$ACTUAL_SHA1" = "$CMDLINE_TOOLS_SHA1_LINUX" ] || die "Checksum mismatch for $PINNED_URL" \
            "expected SHA-1 $CMDLINE_TOOLS_SHA1_LINUX" \
            "actual   SHA-1 $ACTUAL_SHA1" \
            "The download is corrupt or is not the expected file; nothing was installed."
        info "checksum OK"
    fi

    unzip -q "$ARCHIVE" -d "$WORK_DIR/unpacked"
    [ -f "$WORK_DIR/unpacked/cmdline-tools/bin/sdkmanager" ] || die "Unexpected archive layout: cmdline-tools/bin/sdkmanager is missing in $DOWNLOADED_FROM"

    mkdir -p "$SDK_ROOT/cmdline-tools"
    if [ -e "$SDK_ROOT/cmdline-tools/latest" ]; then
        # Left over from an interrupted run; keep it out of the way rather than delete it.
        mv "$SDK_ROOT/cmdline-tools/latest" "$SDK_ROOT/cmdline-tools/latest.incomplete.$(date +%Y%m%d%H%M%S)"
    fi
    # sdkmanager only works from <sdk>/cmdline-tools/<version>/bin.
    mv "$WORK_DIR/unpacked/cmdline-tools" "$SDK_ROOT/cmdline-tools/latest"
    chmod +x "$SDK_ROOT/cmdline-tools/latest/bin/"*
    info "installed to $SDK_ROOT/cmdline-tools/latest"
fi

# Old sdkmanager releases do not read HTTPS_PROXY; translate it into their own
# options. (The "android" CLI behind 24.0 ignores these and reads HTTPS_PROXY.)
PROXY_ARGS=()
PROXY_URL="${HTTPS_PROXY:-${https_proxy:-}}"
if [ -n "$PROXY_URL" ]; then
    PROXY_HOSTPORT="${PROXY_URL#*://}"
    PROXY_HOSTPORT="${PROXY_HOSTPORT##*@}"
    PROXY_HOSTPORT="${PROXY_HOSTPORT%%/*}"
    PROXY_HOST="${PROXY_HOSTPORT%:*}"
    PROXY_PORT="${PROXY_HOSTPORT##*:}"
    case "$PROXY_PORT" in
        '' | *[!0-9]*) info "Ignoring HTTPS_PROXY (no numeric port in \"$PROXY_HOSTPORT\")." ;;
        *)
            if [ -n "$PROXY_HOST" ] && [ "$PROXY_HOST" != "$PROXY_HOSTPORT" ]; then
                PROXY_ARGS=(--proxy=http "--proxy_host=$PROXY_HOST" "--proxy_port=$PROXY_PORT")
                info "using proxy $PROXY_HOST:$PROXY_PORT"
            fi
            ;;
    esac
fi

run_sdkmanager() {
    "$SDKMANAGER" "--sdk_root=$SDK_ROOT" ${PROXY_ARGS[@]+"${PROXY_ARGS[@]}"} "$@"
}

# ---- steps 2 and 3: licences and packages --------------------------------------

PLATFORM_JAR="$SDK_ROOT/platforms/$PLATFORM_DIR/android.jar"
BUILD_TOOLS_AAPT2="$SDK_ROOT/build-tools/$BUILD_TOOLS/aapt2"
ADB="$SDK_ROOT/platform-tools/adb"

if [ -f "$PLATFORM_JAR" ] && [ -f "$BUILD_TOOLS_AAPT2" ] && [ -f "$ADB" ]; then
    log "SDK packages already installed"
else
    log "Accepting the Android SDK licences"
    set +o pipefail
    if ! yes | run_sdkmanager --licenses >/dev/null; then
        set -o pipefail
        die "sdkmanager --licenses failed." \
            "Check that this machine can reach https://dl.google.com (directly or through HTTPS_PROXY)."
    fi
    set -o pipefail

    log "Checking that the packages exist in the SDK repository"
    # First column of every line, up to a "|" if there is one, with ";" written as
    # "/": the same names whether the list comes from the old or the new tool.
    AVAILABLE="$(run_sdkmanager --list 2>/dev/null |
        awk '{ name = $1; sub(/[|].*/, "", name); gsub(/;/, "/", name); if (name != "") print name }' || true)"
    [ -n "$AVAILABLE" ] || die "sdkmanager returned an empty package list." \
        "Check that this machine can reach https://dl.google.com (directly or through HTTPS_PROXY)."
    for package in "$PLATFORM_PACKAGE" "$BUILD_TOOLS_PACKAGE" "platform-tools"; do
        if ! grep -q -x -F "${package//;//}" <<<"$AVAILABLE"; then
            printf '\nPackages of that kind in the repository:\n' >&2
            grep -F "${package%%;*}" <<<"$AVAILABLE" | sort -u | sed 's/^/    /' >&2 || true
            die "The SDK repository has no package named \"$package\"." \
                "Pick one of the names listed above and adjust compileSdk / compileSdkMinor / buildTools" \
                "in $CATALOG, then run this script again."
        fi
    done

    log "Installing platform-tools, $PLATFORM_PACKAGE and $BUILD_TOOLS_PACKAGE"
    # "yes" answers a licence question, should the tool still ask one here.
    run_sdkmanager --install "platform-tools" "$PLATFORM_PACKAGE" "$BUILD_TOOLS_PACKAGE" < <(yes 2>/dev/null)

    [ -f "$PLATFORM_JAR" ] || die "Installation finished but $PLATFORM_JAR is missing."
    [ -f "$BUILD_TOOLS_AAPT2" ] || die "Installation finished but $BUILD_TOOLS_AAPT2 is missing."
    [ -f "$ADB" ] || die "Installation finished but $ADB is missing."
fi

# ---- step 4: local.properties ---------------------------------------------------

SDK_DIR_VALUE="$(printf '%s' "$SDK_ROOT" | sed 's/\\/\\\\/g')"
SDK_DIR_LINE="sdk.dir=$SDK_DIR_VALUE"
if [ -f "$LOCAL_PROPERTIES" ] && grep -q -x -F "$SDK_DIR_LINE" "$LOCAL_PROPERTIES"; then
    log "local.properties already points at the SDK"
else
    log "Writing $LOCAL_PROPERTIES"
    NEW_PROPERTIES="$(mktemp)"
    if [ -f "$LOCAL_PROPERTIES" ]; then
        # Keep every other setting, replace only sdk.dir.
        grep -v -E '^[[:space:]]*sdk\.dir[[:space:]]*[=:]' "$LOCAL_PROPERTIES" >"$NEW_PROPERTIES" || true
    else
        {
            printf '# Location of the Android SDK on this machine. Written by setup-sdk.sh.\n'
            printf '# Machine-specific: do not commit this file.\n'
        } >"$NEW_PROPERTIES"
    fi
    printf '%s\n' "$SDK_DIR_LINE" >>"$NEW_PROPERTIES"
    mv "$NEW_PROPERTIES" "$LOCAL_PROPERTIES"
fi

# ---- step 5: next steps ---------------------------------------------------------

log "Done"
cat <<EOF
    Android SDK : $SDK_ROOT
    Platform    : $PLATFORM_JAR
    Build-tools : $SDK_ROOT/build-tools/$BUILD_TOOLS
    adb         : $ADB

    Next steps:
      1. Build the web app and the debug APK:
             $SCRIPT_DIR/build-apk.sh
      2. Install it on a phone with USB debugging enabled:
             $ADB install -r $SCRIPT_DIR/app/build/outputs/apk/debug/app-debug.apk
      3. Optional, for your shell profile:
             export ANDROID_HOME="$SDK_ROOT"
             export PATH="\$PATH:\$ANDROID_HOME/platform-tools"
EOF
