#!/usr/bin/env bash
# Builds the WebViews that Readest downloads on Android devices whose own one is
# too old, and prints their `plugins.webview-upgrade.downloads` entries for
# src-tauri/tauri.conf.json.
#
#   scripts/build-webview-packages.sh <output-dir>
#
# To update: set the new commits at the end, run it, upload <output-dir>/webview
# to cdn.readest.com under /webview/ (a published package never changes; a new
# version gets a new folder), then replace the entries. Set Cache-Control to
# "public, max-age=31536000, immutable" for the packages, and to
# "public, max-age=3600, no-transform" for licenses.html, or Cloudflare rewrites
# the email addresses in its copyright notices.
#
# They are LineageOS's builds of the open-source Chromium WebView. A package
# holds base.apk without its native libraries, which would otherwise take up
# space twice, and the libraries next to it.
#
# LineageOS's patches include GPL-3.0 code, so the licenses and the way to the
# source are published next to the packages (NOTICE.txt, licenses.html and
# patches.tar.gz). Keep them there for as long as the packages are.
set -euo pipefail

OUT="${1:?usage: $0 <output-dir>}"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
BUILD_TOOLS="$(find "${ANDROID_HOME:?}/build-tools" -mindepth 1 -maxdepth 1 | sort -V | tail -1)"
# The file times and modes in the packages must not depend on this machine.
export TZ=UTC
umask 022

notices() { # <version> <patches commit> <base.apk>
  local version="$1" dir="$OUT/webview/$1" repo=LineageOS/android_external_chromium-webview_patches
  curl -fsSL -o "$dir/patches.tar.gz" "https://github.com/$repo/archive/$2.tar.gz"
  # Chromium keeps its credits page compressed inside resources.pak.
  unzip -p "$3" 'assets/resources.pak*' >"$3.pak"
  node -e '
    const [pak, out] = process.argv.slice(1);
    const { readFileSync, writeFileSync } = require("fs");
    const { brotliDecompressSync } = require("zlib");
    const data = readFileSync(pak);
    for (let i = 0; i < data.readUInt16LE(8); i++) {
      const at = 12 + i * 6;
      const entry = data.subarray(data.readUInt32LE(at + 2), data.readUInt32LE(at + 8));
      if (entry.length < 8 || entry.readUInt16BE(0) !== 0x1e9b) continue;
      const text = brotliDecompressSync(entry.subarray(8));
      if (!text.includes("Redistribution and use in source")) continue;
      writeFileSync(out, text);
      process.exit(0);
    }
    throw new Error("no credits page in " + pak);
  ' "$3.pak" "$dir/licenses.html"
  {
    cat <<EOF
Chromium WebView $version for Readest

Readest (https://github.com/readest/readest) can download these packages on
Android devices whose own WebView is too old to show the app.

LineageOS built this WebView from Chromium $version with its own patches.
Readest only repackaged it: one zip per processor type, the native libraries
moved out of the APK, and the APK signature removed. The code is unchanged.

LICENSES

Chromium is under a BSD-style license. It and the third-party software in it
are listed, with their licenses, in licenses.html next to this file.

Some of the patches come from Bromite and Cromite and are under the GNU General
Public License, version 3. These packages are distributed under that license,
which follows below.

SOURCE CODE

Chromium: https://chromium.googlesource.com/chromium/src/+/refs/tags/$version
Patches and build settings: patches.tar.gz next to this file, from
  https://github.com/$repo/tree/$2
Repackaging: apps/readest-app/scripts/build-webview-packages.sh in the Readest
  repository

EOF
    curl -fsSL https://raw.githubusercontent.com/spdx/license-list-data/v3.27.0/text/GPL-3.0-only.txt
  } >"$dir/NOTICE.txt"
}

build() { # <arch> <abi> <commit> <patches commit>
  local repo="android_external_chromium-webview_prebuilt_$1" abi="$2" commit="$3"
  local work pointer sha size url version min_sdk zip
  work="$(mktemp -d "$OUT/.build.XXXXXX")"

  pointer="$(curl -fsSL "https://raw.githubusercontent.com/LineageOS/$repo/$commit/webview.apk")"
  sha="$(sed -n 's/^oid sha256://p' <<<"$pointer")"
  size="$(sed -n 's/^size //p' <<<"$pointer")"
  url="$(curl -fsSL -H 'Accept: application/vnd.git-lfs+json' -H 'Content-Type: application/vnd.git-lfs+json' \
    -d "{\"operation\":\"download\",\"transfers\":[\"basic\"],\"objects\":[{\"oid\":\"$sha\",\"size\":$size}]}" \
    "https://review.lineageos.org/LineageOS/$repo.git/info/lfs/objects/batch" |
    jq -r '.objects[0].actions.download.href')"
  curl -fsSL -o "$work/webview.apk" "$url"
  shasum -a 256 -c - >/dev/null <<<"$sha  $work/webview.apk"

  version="$("$BUILD_TOOLS/aapt2" dump badging "$work/webview.apk" | sed -n "s/.*versionName='\([^']*\)'.*/\1/p" | head -1)"
  min_sdk="$("$BUILD_TOOLS/aapt2" dump badging "$work/webview.apk" | sed -n "s/^minSdkVersion:'\(.*\)'/\1/p")"

  mkdir "$work/package"
  unzip -q "$work/webview.apk" "lib/$abi/*" -d "$work/package"
  zip -q -d "$work/webview.apk" 'lib/*' 'META-INF/*'
  # Android rejects an APK whose resources.arsc is compressed or not aligned.
  "$BUILD_TOOLS/zipalign" -p 4 "$work/webview.apk" "$work/package/base.apk"

  zip="$OUT/webview/$version/$abi.zip"
  mkdir -p "$(dirname "$zip")"
  rm -f "$zip"
  find "$work/package" -exec touch -t 202001010000 {} +
  (cd "$work/package" && find base.apk lib -type f | sort | zip -q -9 -X -D "$zip" -@)

  jq -n --arg abi "$abi" --argjson minSdk "$min_sdk" --arg version "$version" \
    --arg url "https://cdn.readest.com/webview/$version/$abi.zip" \
    --argjson size "$(wc -c <"$zip")" \
    --argjson unpackedSize "$(find "$work/package" -type f -exec cat {} + | wc -c)" \
    --arg sha256 "$(shasum -a 256 "$zip" | cut -d' ' -f1)" '$ARGS.named' >"$OUT/$version-$abi.json"
  if [ "$1" = arm ]; then notices "$version" "$4" "$work/package/base.apk"; fi
  rm -rf "$work"
}

jobs=()
build arm armeabi-v7a 322d49c6d3 cdfc8e7298 & jobs+=($!)
build arm64 arm64-v8a 64d4503059 cdfc8e7298 & jobs+=($!)
# 138 is the last Chromium for Android 8 and 9.
build arm armeabi-v7a b2639126d0 9cc3432cd8 & jobs+=($!)
build arm64 arm64-v8a f6f994f991 9cc3432cd8 & jobs+=($!)
for job in "${jobs[@]}"; do wait "$job"; done

jq -s 'sort_by(.abi, -.minSdk)' "$OUT"/*.json
