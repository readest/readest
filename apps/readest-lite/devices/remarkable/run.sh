#!/bin/sh
# Readest Lite on a reMarkable, in a window of AppLoad, which starts this with the window's number in
# QTFB_KEY. The library, settings, log and temporary files stay in /home/root/readest, so an update
# of this folder keeps them; Import starts in Import there.
EXT=$(cd "$(dirname "$0")" && pwd)
DATA=/home/root/readest
CONFIG=$DATA/.config/com.bilingify.readest
mkdir -p "$DATA/tmp" "$DATA/Import" "$CONFIG"
exec > "$DATA/readest.log" 2>&1
# An update the app has downloaded and unpacked: move it in, this script last, and start over. What is
# left of one that was cut off goes in at the next start.
NEW=$DATA/update
if [ -f "$NEW/run.sh" ] && FILES=$(cd "$NEW" && find . -type f ! -path ./run.sh) &&
	echo "$FILES" | while read -r f && [ -n "$f" ]; do
		mkdir -p "$EXT/${f%/*}" && mv -f "$NEW/$f" "$EXT/$f" || exit 1
	done && mv -f "$NEW/run.sh" "$EXT/run.sh"; then
	rm -rf "$NEW"
	sync
	exec "$EXT/run.sh" "$@"
fi

# SCALE is device pixels per page pixel: text comes out the same size on both.
MODEL=$(tr a-z A-Z < /sys/devices/soc0/machine)
case $MODEL in
*FERRARI*) SIZE=1620x2160 SCALE=2 ;;   # Paper Pro, 229 pixels per inch
*CHIAPPA*) SIZE=954x1696 SCALE=2.25 ;; # Paper Pro Move, 264
*) echo "Readest doesn't know this tablet: $MODEL"; exit 1 ;;
esac

# First start: color highlights. Readest takes a settings file that is already there for an earlier
# reader's, and would turn usage statistics on without asking.
[ -e "$CONFIG/settings.json" ] ||
	echo '{"globalViewSettings": {"isColorEink": true}, "telemetryEnabled": false}' > "$CONFIG/settings.json"

unset XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME   # they would win over HOME
export HOME="$DATA" TMPDIR="$DATA/tmp"
export BLITZ_TAURI_WINDOW=qtfb BLITZ_TAURI_SIZE="$SIZE" BLITZ_TAURI_SCALE="$SCALE" BLITZ_FONTS="$EXT/fonts"
export READEST_LITE_DOCUMENTS="$DATA/Import" READEST_LITE_EINK=1 READEST_LITE_DEVICE=reMarkable
# exec: AppLoad's close button ends the process it started, and its window closes with that process, so
# after an update the app becomes this script again
export READEST_LITE_PACKAGE=remarkable-paper-pro READEST_LITE_LAUNCHER="$EXT/run.sh"
exec "$EXT/readest" "$@"
