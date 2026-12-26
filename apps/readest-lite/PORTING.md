# Porting Readest Lite to another device

Readest Lite runs on jailbroken Kindles, tried on a Voyage, and on the reMarkable Paper Pro and Paper
Pro Move. It is built for Kobos too, but nobody has tried it on one yet. This page says what is tied to a device and what another one needs. For a port you'd like to
send, open an issue first, with the device and what you know about it (step 1).

An Android e-ink device doesn't need Lite: it runs Readest's Android app. Lite is for Linux readers
with no browser engine.

## What depends on the device

Readest's interface, the DOM, layout and painting are the same everywhere. These parts aren't:

| Part | On a Kindle | On a reMarkable | On a Kobo | Where |
| --- | --- | --- | --- | --- |
| Binary | Static armv7 with NEON, no system libraries | Static arm64 | The Kindle's | `scripts/build-static.sh` |
| Screen | A window on the Kindle's X server, which refreshes the e-ink | A window of AppLoad, the launcher, which refreshes the e-ink | The framebuffer, refreshed through FBInk | `x11.rs`, `qtfb.rs` and `fbink.rs` in `crates/tauri-runtime-blitz/src/display/` |
| Touch and buttons | X events; the window manager passes the page buttons on as Page Up and Page Down (`BLITZ_TAURI_WM_NAME`) | AppLoad's messages: fingers, the pen, a keyboard cover's keys | `/dev/input`: the first finger, the page buttons, the power button and the cover | The same files, and `evdev.rs` |
| Start and install | A KUAL extension, copied over USB or SSH | An app of AppLoad, unpacked over SSH | An entry of NickelMenu, unpacked over USB; Kobo's software is stopped meanwhile | `devices/kindle/`, `devices/remarkable/`, `devices/kobo/` |
| Updates | The app unpacks the new package beside the library; `run.sh` moves it in and starts the app again | The same, but the app becomes `run.sh` again | The Kindle's | `src-tauri/src/update.rs`, the start of `run.sh` |
| Fonts | Shipped ones, and the Kindle's own for Chinese, Japanese and Korean | Shipped ones | Shipped ones, and those in the drive's `fonts` folder | `BLITZ_FONTS` in `run.sh`, `KINDLE_CJK` in `crates/tauri-runtime-blitz/src/fonts.rs` |
| On-screen keyboard | Readest's own | Readest's own | Readest's own | `READEST_LITE_NO_KEYBOARD=1` when building |
| Sleep | Left to the Kindle's system, which keeps running under Lite; `run.sh` only holds off the screensaver | Left to the tablet's system | The power button, the cover, or 15 minutes without a touch | `BLITZ_TAURI_SLEEP` in `run.sh`, `devices/kobo/power.sh` |
| Wi-Fi, front light | Left to the Kindle's system | Left to the tablet's system | Off for sleep; the light comes back after it, Wi-Fi only with Kobo's software | `devices/kobo/power.sh` |

## Steps

### 1. Learn the device

- How to get a shell on it, and how other apps are started and closed.
- The processor (armv7 or arm64), the memory (Lite is made for 512 MB) and the kernel version.
- The screen: size in pixels, pixels per inch, gray or color.
- Who owns the screen while an app is open: an X server, a launcher that gives apps a window, or
  nobody, so the app draws to the framebuffer and asks the driver for each refresh.
- How touches and page buttons arrive: from that server or launcher, or from `/dev/input/event*`.
- Whether the device's own software keeps running. If it has to stop, so do its Wi-Fi, sleep and
  front light controls (step 5).

[KOReader](https://github.com/koreader/koreader) has most of these answers:
`frontend/device/<brand>/device.lua` for the models, their screens and buttons, `platform/<brand>/`
for the start scripts, and `ffi/framebuffer_*.lua` in
[koreader-base](https://github.com/koreader/koreader-base) for the e-ink refresh.

### 2. Try the screen size on a computer

Before touching the device, open Lite at its size, in gray and e-ink mode, after `scripts/vendor.sh`
and `scripts/build-frontend.sh` as in the [README](README.md#build-and-run):

```sh
READEST_LITE_NO_KEYBOARD=1 cargo build --release --features window
env -u XDG_DATA_HOME -u XDG_CONFIG_HOME -u XDG_CACHE_HOME HOME=$(mktemp -d) READEST_LITE_EINK=1 \
  BLITZ_TAURI_WINDOW=gray BLITZ_TAURI_SIZE=1404x1872 BLITZ_TAURI_SCALE=2 \
  target/release/readest-lite
```

The scratch `HOME` keeps the run away from your own library; a set `XDG_*_HOME` would win over it. The
scale is device pixels per CSS pixel. The Voyage (300 pixels per inch) uses 2.

### 3. Build for its processor

`scripts/build-static.sh armv7` makes a binary for armv7 devices with NEON, and `arm64` one for 64-bit
ones. They are static, so the device's own libraries don't matter. Another processor needs a case of its
own there: its Rust target and compiler flags.

### 4. Show frames and take input

This is most of the work. `webview.rs` uses two things of `Display` (`display.rs` in
`crates/tauri-runtime-blitz/src/`):

- `Display::from_env(w, h, title, on_input)` opens the screen, and calls `on_input` from its own thread
  with an `Input`: a finger down or up, a move, a key by its DOM name, or a close.
- `present(data, stride, within)` gets each frame as 32-bit BGRX rows and the box it may differ in. It
  sends only what changed and returns that box. On e-ink each update is a refresh, so a page at rest
  must send nothing.

Finding what a frame changed and converting its pixels is shared. The screen itself is a file in
`display/`. On a device with an X server, start with `x11.rs`. On one where nobody owns the screen, see
whether [FBInk](https://github.com/NiLuJe/FBInk) knows it: `fbink.rs` is built for Kobos, and FBInk can be
built for PocketBooks, Cervantes and others too. Otherwise add a file with the same two functions, as
`qtfb.rs` does for AppLoad, and let `from_env` choose it by the value of `BLITZ_TAURI_WINDOW`:

- `open` opens the screen, starts the thread that passes on its input, and returns the pixel format the
  screen takes. If that isn't in `PixelFormat`, add it there.
- `put` sends one box of those pixels.

Send page buttons as `PageUp` and `PageDown` keys, not as taps: Readest handles them itself, in the
library and in a book.

The page takes one pointer. Pass on the first finger, or the pen, until it lifts, and leave out what
touches the screen meanwhile: a palm, a second finger. Keep the launcher's own gestures from the page
too, such as a swipe that opens its bar, or they turn pages.

### 5. Start it, and look after the device

Write the device's own `run.sh`, in `devices/<device>/` with what builds and installs it. It sets
`BLITZ_TAURI_WINDOW` (`1` for X11, or your display's own value; without it Lite runs with no window),
the screen size and scale, `HOME` and `TMPDIR` on storage with room, `BLITZ_FONTS`,
`READEST_LITE_DOCUMENTS` (where Import starts), `READEST_LITE_EINK=1` and `READEST_LITE_DEVICE` (the
name in Readest's list of devices). For the user the app is Readest, not Readest Lite: call it so in the
device's menu, and its folders too.

The port adds what its device needs:

- **Sleep**, if the device's own software isn't running. `fbink.rs` decides when, from the power button,
  the cover and the time since the last touch, and runs the program in `BLITZ_TAURI_SLEEP` for it:
  `devices/kobo/power.sh` is one. Lite has no code yet for the rest.
- **Wi-Fi and the front light**, if the device's own software isn't running or turns Wi-Fi off
  while Lite is open. A reader may also keep Wi-Fi off: turn it on only for a sync, put it back
  afterwards, and leave it alone in flight mode. What they change meanwhile has to go with the next sync.
- **Leaving.** E-ink keeps the last page until something draws over it. When Lite ends, have the device
  show its own screen again (the Kindle's `run.sh` asks for Home), with a full refresh if the page still
  shows through.
- **Updates.** `READEST_LITE_PACKAGE` names the device's package: `kobo` for
  `Readest_<version>_beta-kobo.zip`, which `build-lite.yml` builds and signs, and the key in `latest.json`.
  Copy the part of another `run.sh` that moves `update` in. When the app ends with 75, start `run.sh`
  again; where nothing waits for the app, set `READEST_LITE_LAUNCHER` to `run.sh` instead. Without
  `READEST_LITE_PACKAGE` the app doesn't look for updates.
- **Closing.** `Close` from the display, or a signal from the launcher, ends Lite at once, and what the
  page hasn't saved or synced is lost. Readest saves the reading position a second or two after a page
  turn. If the launcher has a close button, give the page time to finish first.
- **Color.** In e-ink mode highlights are black and white. For a color screen Readest has Color E-Ink Mode
  in its settings, off at first. `run.sh` can turn it on by writing `settings.json` before the first
  start: `{"globalViewSettings": {"isColorEink": true}, "telemetryEnabled": false}`, in
  `$HOME/.config/com.bilingify.readest/`, with `XDG_CONFIG_HOME` unset (it would win over `HOME`). Keep
  the second part: Readest takes a settings file that is already there for an earlier reader's, and would
  turn usage statistics on without asking.

### 6. Test on the device

Go through the checks in [Device QA](QA.md#5-device-qa-kindle-voyage) with a scratch `HOME`, and add what
your device has that a Voyage doesn't. The scripts named there were made for the Voyage and aren't in the
repository; by hand is fine. The `fsrkeypad` settings are the Kindle's. A first build has no earlier one to
compare speed and memory with, so write its numbers down for the next. In the pull request, say which
model and firmware you used, and what you couldn't try.

## An example

The reMarkable port here is the smallest there is: `display/qtfb.rs` and the files in
`devices/remarkable/`. It comes from timj91's
[Readest Lite for reMarkable](https://github.com/timj91/Readest-Lite-reMarkable), which is kept as patches
on a fixed Readest commit and does more: it turns Wi-Fi on to sync, saves before it closes, and has a build
for the reMarkable 1 and 2.

## Where a device's files go

- `devices/<device>/`: its launcher, and the scripts that build and install Lite for it.
- `crates/tauri-runtime-blitz/src/display/`: its screen and input, if no file there fits.

Nothing here turns Wi-Fi on or sets the front light yet, so there is no place for that either. The
first port that needs it makes one, which other devices can then share.
