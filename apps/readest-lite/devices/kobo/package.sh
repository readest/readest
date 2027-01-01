#!/bin/sh
# Packs Readest Lite for a Kobo with NickelMenu: the binary from scripts/build-static.sh armv7 with the
# tools beside it, the scripts in this folder, and the fonts in KOBO_FONTS with their license. Writes
# OUT, which is unpacked onto the Kobo's USB drive (it has only hidden folders).
#
#   KOBO_FONTS=DIR devices/kobo/package.sh BINARY OUT.zip
set -e
bin=${1:?usage: KOBO_FONTS=DIR devices/kobo/package.sh BINARY OUT.zip}
out=${2:?usage: KOBO_FONTS=DIR devices/kobo/package.sh BINARY OUT.zip}
fonts=${KOBO_FONTS:?KOBO_FONTS: a folder of .ttf/.otf/.ttc fonts to ship}
here=$(cd "$(dirname "$0")" && pwd)

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
app=$stage/.adds/readest
mkdir -p "$app/fonts" "$stage/.adds/nm"
cp "$here/run.sh" "$here/power.sh" "$app/"
cp "$here/nickelmenu.conf" "$stage/.adds/nm/readest"
llvm-strip -o "$app/readest" "$bin"
for tool in fbdepth ntx_io clara-cover; do
	llvm-strip -o "$app/$tool" "$(dirname "$bin")/$tool"
done
cp "$fonts"/* "$app/fonts/"
(cd "$stage" && zip -qr lite.zip .adds)
mv "$stage/lite.zip" "$out"
