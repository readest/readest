---
name: crosspoint-picco-sideload-recipe
description: "The CrossPoint device on USB since 2026-12-18 is a BOOX Picco on stable 2.1.0, not the X4; release builds take no serial input; sideload Plugin Hub and Manage Fonts files over the File Transfer web API"
metadata:
  type: reference
---

**Device:** `/api/status` says `"device":"picco"` (ESP32-S3), firmware 2.1.0 stable. Never assume X4 from
[[crosspoint-x4-device-recipes]]: ask `/api/status` first. The release asset is `crosspoint-2.1.0-picco.bin`;
I nearly flashed `-x3-x4.bin` before the owner said it was already on 2.1.

**No remote input:** `CMD:SCREENSHOT` works over `/dev/cu.usbmodem*` (480x800 after rotation, same script as the
X4), but `CMD:KEY`/`CMD:TAP`/`CMD:WIFI` are compiled only with `CROSSPOINT_SERIAL_TEST_HOOKS`, which `env:default`
(dev) sets and the `*gh_release` envs do not. The owner has to start File Transfer by hand.

**On-device downloads failed** (Plugin Hub install, Manage Fonts) for the owner on 2026-12-18; cause not investigated.
Sideload instead, with `curl --noproxy '*'`:
- Plugin Hub: the firmware fetches `https://pluginhub.crosspointreader.com/{manifest.json,device.json,plugin.js,README.md}`
  into `/.crosspoint/plugins/pluginhub/` (identical to the GitHub release zip, which also carries DETAILS.md).
- Fonts: manifest `https://github.com/crosspoint-reader/crosspoint-fonts/releases/download/sd-fonts-m1-b4/fonts.json`
  (`sd-fonts-m<FONTS_MANIFEST_VERSION>-b<CPFONT_VERSION>`), files at `baseUrl + name` with size + crc32 per file.
  Family dir `/.fonts/<Family>/` or `/fonts/<Family>/` (registry scans both, hidden first). `/mkdir` refuses
  dot-prefixed names, so the web API can only create `/fonts/<Family>`.
- Web API: `POST /mkdir` (path, name); `POST /upload?path=<dir>&overwrite=1` multipart; `GET /download?path=`
  (403 on a dot-prefixed last segment); `GET /api/files?path=` returns `[]` 200 for a MISSING path too, and the root
  listing hides dot entries, so emptiness proves nothing. Upload ran at ~270 KB/s, then the Picco reset the
  connection mid-file on the 3rd font and went off the network.
- **SD card is faster and reliable:** the Picco's microSD mounts in the Mac's built-in reader as `/Volumes/NO NAME`
  (FAT32). The card has `/fonts` and no `/.fonts`, so `/fonts/<Family>/` is the device installer's own choice too.
  Copy with `cp -X` (no `._` AppleDouble files), `cmp`, then `diskutil eject`. 2026-12-18: NotoSansSC + WenKaiSC
  (12 files) installed this way, byte-identical; Plugin Hub 0.1.18 already installed (owner's on-device retry).
  A card put back while the Picco runs is NOT remounted (every `/api/files` = `[]`, downloads 404): restart it.
  Confirm a font registered via `GET /api/settings` → `fontFamily` options (both families listed after restart).
