#!/usr/bin/env bash
# Puts the engine of the on-device NeuTTS voices into the next iPhone and iPad
# build (src-tauri/src/neutts.rs). Without it the app is complete, but offers no
# such voices.
#
#   scripts/fetch-neutts-ios.sh [<ios.zip built by build-neutts-packages.sh>]
set -euo pipefail

URL=https://cdn.readest.com/neutts/2.0.1/ios.zip
SHA256=cedbc9928643e6b3c2a6b5bc76ac7d31073791697ca93f863ff64c40864fcace
DIR="$(dirname "$0")/../src-tauri/gen/apple/NeuTTS"

zip="${1:-}"
if [[ -z "$zip" ]]; then
  dir="$(mktemp -d)"
  trap 'rm -rf "$dir"' EXIT
  zip="$dir/ios.zip"
  curl -fsSL --retry 3 -o "$zip" "$URL"
fi
shasum -a 256 -c - >/dev/null <<<"$SHA256  $zip"
rm -rf "$DIR"
unzip -q "$zip" -d "$DIR"
