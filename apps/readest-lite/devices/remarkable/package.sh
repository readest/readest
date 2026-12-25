#!/bin/sh
# Packs Readest Lite as an app of AppLoad on a reMarkable Paper Pro or Paper Pro Move: the binary from
# scripts/build-static.sh arm64, the files in this folder, Readest's icon, and the fonts in
# REMARKABLE_FONTS with their license. Writes OUT, which goes on the tablet over USB; then tap Reload in
# AppLoad.
#
#   REMARKABLE_FONTS=DIR devices/remarkable/package.sh BINARY OUT.tar.gz
#   ssh root@10.11.99.1 'tar -xzf - -C /home/root/xovi/exthome/appload' < OUT.tar.gz
set -e
bin=${1:?usage: REMARKABLE_FONTS=DIR devices/remarkable/package.sh BINARY OUT.tar.gz}
out=${2:?usage: REMARKABLE_FONTS=DIR devices/remarkable/package.sh BINARY OUT.tar.gz}
fonts=${REMARKABLE_FONTS:?REMARKABLE_FONTS: a folder of .ttf/.otf/.ttc fonts to ship}
here=$(cd "$(dirname "$0")" && pwd)

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
app=$stage/readest-lite
mkdir -p "$app/fonts"
cp "$here/run.sh" "$here/external.manifest.json" "$app/"
cp "$here/../../../readest-app/src-tauri/icons/128x128@2x.png" "$app/icon.png"
llvm-strip -o "$app/readest-lite" "$bin"
cp "$fonts"/* "$app/fonts/"
tar -C "$stage" --owner=0 --group=0 -czf "$out" readest-lite
