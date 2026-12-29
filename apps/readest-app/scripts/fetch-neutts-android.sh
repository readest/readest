#!/usr/bin/env bash
# Puts the engine of the on-device NeuTTS voices into the next Android build
# (src-tauri/src/neutts.rs). Run it after `pnpm tauri android init`, which starts
# from an empty folder. Without it the app is complete, but offers no such voices:
# their license isn't an open source one, so a build for F-Droid must not run it.
#
#   scripts/fetch-neutts-android.sh [<android.zip built by build-neutts-packages.sh>]
set -euo pipefail

URL=https://cdn.readest.com/neutts/2.0.1/android.zip
SHA256=36a7691a2490f03cd83d175b366b048801c8262bdc8310219bd2049898eee180
MAIN="$(dirname "$0")/../src-tauri/gen/android/app/src/main"

zip="${1:-}"
if [[ -z "$zip" ]]; then
  dir="$(mktemp -d)"
  trap 'rm -rf "$dir"' EXIT
  zip="$dir/android.zip"
  curl -fsSL --retry 3 -o "$zip" "$URL"
fi
shasum -a 256 -c - >/dev/null <<<"$SHA256  $zip"
unzip -qo "$zip" -d "$MAIN"
