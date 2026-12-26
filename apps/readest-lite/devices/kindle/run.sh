#!/bin/sh
# Readest Lite on a Kindle (from KUAL, or over SSH): a full-screen window on the Kindle's own X
# server, whose UI keeps running underneath. Close it with Readest's close button.
# The library, settings and temporary files stay in /mnt/us/readest (/tmp is in /var, a
# 64 MB RAM disk); Import starts in /mnt/us/documents.
EXT=$(cd "$(dirname "$0")" && pwd)
DATA=/mnt/us/readest
# The first builds were called Readest Lite, and so was this folder.
OLD=/mnt/us/readest-lite
if [ -d "$OLD" ] && [ ! -e "$DATA" ]; then
	for d in .config .local/share .cache; do
		mv "$OLD/$d/com.bilingify.readest-lite" "$OLD/$d/com.bilingify.readest"
	done
	mv "$OLD" "$DATA"
fi
mkdir -p "$DATA/tmp"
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
SIZE=$(sed -n '1s/^U:\([0-9]*x[0-9]*\).*/\1/p' /sys/class/graphics/fb0/modes)

# Chinese, Japanese and Korean text is drawn in the Kindle's own fonts.
FONTS=$EXT/fonts
for f in /usr/java/lib/fonts/STHeiti* /usr/java/lib/fonts/STSong* /usr/java/lib/fonts/TBGothic* \
	/usr/java/lib/fonts/TBMincho* /usr/java/lib/fonts/NotoSansKR* /usr/java/lib/fonts/NotoSerifKR*; do
	[ -f "$f" ] && FONTS=$FONTS:$f
done

# No screensaver while Lite is open; on exit, put back what the reader had (the ~ds command, say).
SAVER=$(lipc-get-prop com.lab126.powerd preventScreenSaver 2>/dev/null)
lipc-set-prop com.lab126.powerd preventScreenSaver 1 2>/dev/null
# WT:true in the window's title: the page buttons are Lite's (a Voyage's sensors are off without it).
HOME="$DATA" TMPDIR="$DATA/tmp" DISPLAY=:0 \
	BLITZ_TAURI_WINDOW=1 BLITZ_TAURI_SIZE="${SIZE:-1072x1448}" BLITZ_TAURI_SCALE="${READEST_LITE_SCALE:-2}" \
	BLITZ_TAURI_WM_NAME='L:A_N:application_ID:com.bilingify.readest_PC:N_O:U_WT:true' \
	BLITZ_FONTS="$FONTS" READEST_LITE_DOCUMENTS=/mnt/us/documents READEST_LITE_EINK=1 READEST_LITE_DEVICE=Kindle \
	READEST_LITE_PACKAGE=kindle \
	"$EXT/bin/readest" "$@" > "$DATA/readest.log" 2>&1
STATUS=$?
lipc-set-prop com.lab126.powerd preventScreenSaver "${SAVER:-0}" 2>/dev/null
# the app closed to start again, after an update
[ $STATUS = 75 ] && exec "$EXT/run.sh"
# the window under Lite (KUAL's, say) does not repaint by itself: show Home
lipc-set-prop com.lab126.appmgrd start app://com.lab126.booklet.home 2>/dev/null
