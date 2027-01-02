#!/bin/sh
# Readest Lite on a Kobo, started by NickelMenu (nickelmenu.conf). Kobo's own software, Nickel, draws the
# screen and reads the touch panel itself: it is stopped while Lite runs, and started again when Lite is
# closed or fails. The library, settings, log and temporary files stay in data/, so an update of this
# folder keeps them; Import starts at the USB drive's root.
#
# How Nickel is stopped and started is KOReader's knowledge (platform/kobo/koreader.sh and nickel.sh,
# AGPL-3.0). Its environment, which NickelMenu passes on, names the model's Wi-Fi module and platform.
EXT=$(cd "$(dirname "$0")" && pwd)
DATA=$EXT/data
CONFIG=$DATA/.config/com.bilingify.readest
mkdir -p "$DATA/tmp" "$CONFIG"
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

# The firmware and the model. People share this log, and the serial number comes before them.
VERSION=$(cat /mnt/onboard/.kobo/version)
VERSION=${VERSION#*,}
echo "Kobo $VERSION, $PRODUCT, $PLATFORM, Linux $(uname -r)"
case $(uname -r) in
2.*) echo "Readest needs a newer Kobo: this kernel is too old"; exit 1 ;;
esac

# The page is drawn in gray, but on a color screen; the last three digits are the model.
DEPTH=8
case $VERSION in
*390 | *393 | *690 | *693) # Libra Colour, Clara Colour, and Tolino's
	DEPTH=32
	# First start: color highlights. Readest takes a settings file that is already there for an
	# earlier reader's, and would turn usage statistics on without asking.
	[ -e "$CONFIG/settings.json" ] ||
		echo '{"globalViewSettings": {"isColorEink": true}, "telemetryEnabled": false}' > "$CONFIG/settings.json"
	;;
esac

stop_nickel() {
	# Bluetooth would keep the device from sleeping
	if [ "$(cat /sys/devices/platform/bt/rfkill/rfkill0/state 2>/dev/null)" = 1 ]; then
		echo 0 > /sys/devices/platform/bt/rfkill/rfkill0/state
		"$EXT/ntx_io" 126 0
	fi
	grep -q "^sdio_bt_pwr " /proc/modules && rmmod sdio_bt_pwr
	sync
	# sickel is the watchdog, which would restart the device without Nickel
	killall -q -TERM nickel hindenburg sickel fickel strickel fontickel adobehost foxitpdf iink \
		dhcpcd-dbus bluealsa bluetoothd fmon nanoclock.lua memorylogger QtWebEngineProcess
	i=0
	while pkill -0 nickel && [ $i -lt 15 ]; do
		usleep 250000
		i=$((i + 1))
	done
	# two would draw on one screen
	killall -q -KILL nickel
	# udev would wait for Nickel to read it
	rm -f /tmp/nickel-hardware-status /run/kobo/udev/fifo
}

wait_for_exit() {
	i=0
	while pkill -0 "$1" && [ $i -lt 20 ]; do
		usleep 100000
		i=$((i + 1))
	done
}

start_nickel() {
	# nothing of ours may stay open on the USB drive: a computer couldn't mount it
	cd /
	export PATH=/sbin:/bin:/usr/sbin:/usr/bin:/usr/lib: LD_LIBRARY_PATH=/usr/local/Kobo
	# The boot picture of firmware 5 and later, first of all: Nickel takes seconds to come back. It has to be
	# there, too: rc.local ends at the first command that fails, and stops it before it starts Nickel.
	if [ -e /etc/init.d/display-init.sh ]; then
		animator.sh /etc/images/"$PRODUCT"-on-*.raw.gz < /dev/null > /dev/null 2>&1 &
	fi
	# Nickel turns Wi-Fi on itself, and expects to find it off
	"$EXT/power.sh" wifi
	exec < /dev/null > /dev/null 2>&1
	[ -e /dev/mmcblk1p1 ] && umount /mnt/sd
	if [ -e /etc/init.d/z-nickel-hardware-status ] || [ -e /etc/init.d/display-init.sh ]; then
		# firmware 5 and later: as at boot, without what still runs from then
		unset LD_LIBRARY_PATH
		# firmware 6 starts bluetoothd outside rc.local, and with Bluetooth on Nickel crashes without it
		[ -x /etc/init.d/bluetooth ] && /etc/init.d/bluetooth start
		for p in pulseaudio speech-dispatcher multilog; do
			grep -q $p /etc/rc.local && killall -q $p && wait_for_exit "$(echo $p | cut -c1-15)"
		done
		[ -e /etc/init.d/z-nickel-hardware-status ] && /etc/init.d/z-nickel-hardware-status
		sync
		/etc/rc.local
	else
		# the picture shown while the device starts
		[ -e /etc/init.d/on-animator.sh ] && /etc/init.d/on-animator.sh &
		mkfifo /tmp/nickel-hardware-status
		sync
		/usr/local/Kobo/hindenburg &
		LIBC_FATAL_STDERR_=1 /usr/local/Kobo/nickel -platform kobo -skipFontLoad &
		[ "$PLATFORM" != freescale ] && udevadm trigger &
	fi
}

stop_nickel
WAS_ROTA=$(cat /sys/class/graphics/fb0/rotate)
WAS_DEPTH=$(cat /sys/class/graphics/fb0/bits_per_pixel)
if [ "$PLATFORM" = b300-ntx ]; then
	# Elipsa and Sage: each app has pixels of its own, in gray
	export FBINK_FORCE_ROTA=0
	"$EXT/fbdepth" -R UR
else
	"$EXT/fbdepth" -d $DEPTH -R UR
fi

# Books in other scripts: fonts put in the drive's fonts folder, as for Nickel.
FONTS=$EXT/fonts
[ -d /mnt/onboard/fonts ] && FONTS=$FONTS:/mnt/onboard/fonts
HOME="$DATA" TMPDIR="$DATA/tmp" \
	BLITZ_TAURI_WINDOW=fbink BLITZ_TAURI_SLEEP="$EXT/power.sh" BLITZ_FONTS="$FONTS" \
	READEST_LITE_DOCUMENTS=/mnt/onboard READEST_LITE_EINK=1 READEST_LITE_DEVICE=Kobo \
	READEST_LITE_PACKAGE=kobo \
	"$EXT/readest" "$@"
STATUS=$?
echo "Readest exited with $STATUS"

if [ "$PLATFORM" = b300-ntx ]; then
	"$EXT/fbdepth" -r "$WAS_ROTA"
	unset FBINK_FORCE_ROTA
else
	"$EXT/fbdepth" -d "$WAS_DEPTH" -r "$WAS_ROTA"
fi
# the app closed to start again, after an update
[ $STATUS = 75 ] && exec "$EXT/run.sh"
start_nickel
