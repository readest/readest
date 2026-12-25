#!/bin/sh
# Packs Readest Lite as a KUAL extension for a jailbroken Kindle: the binary from
# scripts/build-static.sh armv7, the launcher in this folder, and the fonts in KINDLE_FONTS with their
# license. Writes OUT, which is unpacked onto the Kindle's USB drive.
#
#   KINDLE_FONTS=DIR devices/kindle/package.sh BINARY OUT.zip
set -e
bin=${1:?usage: KINDLE_FONTS=DIR devices/kindle/package.sh BINARY OUT.zip}
out=${2:?usage: KINDLE_FONTS=DIR devices/kindle/package.sh BINARY OUT.zip}
fonts=${KINDLE_FONTS:?KINDLE_FONTS: a folder of .ttf/.otf/.ttc fonts to ship}
here=$(cd "$(dirname "$0")" && pwd)

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
ext=$stage/extensions/readest-lite
mkdir -p "$ext/bin" "$ext/fonts"
cp "$here/config.xml" "$here/menu.json" "$here/run.sh" "$ext/"
llvm-strip -o "$ext/bin/readest-lite" "$bin"
cp "$fonts"/* "$ext/fonts/"
(cd "$stage" && zip -qr lite.zip extensions)
mv "$stage/lite.zip" "$out"
