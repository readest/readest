#!/bin/sh
# Puts a Kobo to sleep and wakes it (BLITZ_TAURI_SLEEP): `off` when it is to sleep, `sleep` (returns when
# the device is awake again, by itself or not), and `on` once somebody woke it. `wifi` turns Wi-Fi off,
# which `off` does too: the kernel crashes when it sleeps with a Wi-Fi module loaded. Wi-Fi stays off
# until Nickel turns it on.
#
# The steps and their order are KOReader's knowledge (frontend/device/kobo/device.lua and
# platform/kobo/disable-wifi.sh, AGPL-3.0). WIFI_MODULE, INTERFACE and PLATFORM are Nickel's.
EXT=$(cd "$(dirname "$0")" && pwd)

# Lite writes compact JSON and remembers the most recent reader even in the library.
# Accept only a book ID, never a path from settings. Missing art leaves Lite's moon in place.
show_cover() {
	settings=$HOME/.config/com.bilingify.readest/settings.json
	[ -x "$EXT/clara-cover" ] && [ -r "$settings" ] || return 0
	book=$(sed -n 's/.*"lastOpenBooks":[[]"\([[:alnum:]_]*\)".*/\1/p' "$settings")
	[ -n "$book" ] || return 0
	cover=$HOME/.local/share/com.bilingify.readest/Readest/Books/$book/cover.png
	[ -s "$cover" ] || return 0
	"$EXT/clara-cover" "$cover"
}

wifi_loaded() {
	grep -q "^$WIFI_MODULE " /proc/modules
}

wifi_off() {
	wifi_loaded || return
	[ -x /sbin/dhcpcd ] && dhcpcd -k "$INTERFACE"
	killall -q -TERM udhcpc default.script dhcpcd
	wpa_cli -i "$INTERFACE" terminate
	[ "$WIFI_MODULE" = dhd ] && wlarm_le -i "$INTERFACE" down
	ifconfig "$INTERFACE" down
	usleep 250000
	case $WIFI_MODULE in
	wlan_drv_gen4m) # stays loaded
		echo 0 > /dev/wmtWifi
		return
		;;
	esac
	rmmod "$WIFI_MODULE"
	usleep 250000
	if [ "$WIFI_MODULE" = moal ]; then
		rmmod mlan
	elif grep -q "^sdio_wifi_pwr " /proc/modules; then
		rmmod sdio_wifi_pwr
	fi
	# the chip's power, where no module switches it
	if [ "$WIFI_MODULE" = moal ] || [ ! -e "/drivers/$PLATFORM/wifi/sdio_wifi_pwr.ko" ]; then
		usleep 250000
		"$EXT/ntx_io" 208 0
	fi
}

case $1 in
wifi) wifi_off ;;
cover) show_cover ;;
off)
	case $(cat /mnt/onboard/.kobo/version) in
	*391) show_cover ;;
	esac
	for light in /sys/class/backlight/*; do
		[ -e "$light/brightness" ] || continue
		cat "$light/actual_brightness" > "/tmp/readest-${light##*/}"
		echo 0 > "$light/brightness"
	done
	wifi_off
	echo 1 > /sys/power/state-extended
	;;
sleep)
	# plugged in, some models hang; it isn't using the battery then
	for battery in /sys/class/power_supply/*/status; do
		case $(cat "$battery") in Charging | Full | "Not charging") exit ;; esac
	done
	# a module that was in use the first time
	if [ "$WIFI_MODULE" != wlan_drv_gen4m ]; then
		wifi_off
		wifi_loaded && exit
	fi
	sync
	echo mem > /sys/power/state
	;;
on)
	echo 0 > /sys/power/state-extended
	usleep 100000
	# an infrared touch panel stays off otherwise
	for panel in /sys/devices/virtual/input/input1/neocmd /sys/devices/platform/imx-i2c.1/i2c-1/1-0050/neocmd; do
		[ -e $panel ] && echo a > $panel
	done
	for light in /sys/class/backlight/*; do
		[ -e "$light/brightness" ] && cat "/tmp/readest-${light##*/}" > "$light/brightness"
	done
	;;
esac
