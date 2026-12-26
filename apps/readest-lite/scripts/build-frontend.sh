#!/bin/sh
# Builds dist/ (src-tauri's frontendDist): readest-app's Tauri export without source maps, plus
# QuickJS bytecode next to every script (`<file>.js.qjsc`), which tauri-runtime-blitz loads instead
# of compiling the source (QuickJS bytecode depends on the QuickJS version, not the CPU). Its stacks
# read `/_next/static/chunks/<file>.js:line:col`; the source maps that resolve them go to dist-maps/.
# dist/keyboard/ gets the word lists of the on-screen Chinese and Japanese keyboards.
# SKIP_APP_BUILD=1 reuses an existing apps/readest-app/out. It fails on a Tauri command the bundle
# calls that Lite lacks and parity/commands-missing.json does not list.
set -e
cd "$(dirname "$0")/.."
[ -n "$SKIP_APP_BUILD" ] || pnpm --filter @readest/readest-app build
rm -rf dist dist-maps
mkdir dist
rsync -a --exclude '*.map' ../readest-app/out/ dist/
rsync -a --include '*/' --include '*.map' --exclude '*' --prune-empty-dirs ../readest-app/out/ dist-maps/
cargo run --release -p blitz-qjs-script --bin qjs-precompile -- dist
python3 scripts/keyboard-words.py dist/keyboard
# Each Tauri command this bundle calls that Readest answers on Linux and Lite doesn't must be in
# parity/commands-missing.json, with why (parity/commands.py). It reads what a build of each app
# leaves in gen/, which a clean machine doesn't have yet.
if [ -f src-tauri/gen/schemas/acl-manifests.json ] && [ -f ../readest-app/src-tauri/gen/schemas/acl-manifests.json ]; then
  python3 parity/commands.py
else
  echo 'parity/commands.py not run: Readest and Lite have not both been built here'
fi
