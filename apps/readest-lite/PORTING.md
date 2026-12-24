# Porting Readest Lite to another device

Readest Lite runs on jailbroken Kindles, tried on a Voyage. Nothing else is supported in this
repository yet. This page says what is tied to the Kindle and what another device needs. For a port
you'd like to send, open an issue first, with the device and what you know about it (step 1).

An Android e-ink device doesn't need Lite: it runs Readest's Android app. Lite is for Linux readers
with no browser engine.

## What depends on the device

Readest's interface, the DOM, layout and painting are the same everywhere. These parts aren't:

| Part | On a Kindle | Where |
| --- | --- | --- |
| Binary | Static armv7 with NEON, no system libraries | `scripts/build-kindle.sh` |
| Screen | A window on the Kindle's X server, which refreshes the e-ink | `crates/tauri-runtime-blitz/src/display.rs` |
| Touch and buttons | X events; the window manager passes the page buttons on as Page Up and Page Down | `display.rs`, `BLITZ_TAURI_WM_NAME` in `kindle/run.sh` |
| Start and install | A KUAL extension, copied over SSH | `kindle/`, `scripts/deploy-kindle.sh` |
| Fonts | Shipped ones, and the Kindle's own for Chinese, Japanese and Korean | `BLITZ_FONTS` in `run.sh`, `KINDLE_CJK` in `crates/tauri-runtime-blitz/src/fonts.rs` |
| On-screen keyboard | Readest's own | `READEST_LITE_NO_KEYBOARD=1` when building |
| Wi-Fi, sleep, front light | Left to the Kindle's system, which keeps running under Lite; `run.sh` only holds off the screensaver | None |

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

An armv7 device with NEON can start from the binary `scripts/build-kindle.sh` makes: it is static, so
the device's own libraries don't matter. Another processor needs its Rust target, and freetype,
pixman and cairo built for it the same way.

### 4. Show frames and take input

This is most of the work. `Display` in `display.rs` is the only place that knows X11, and `webview.rs`
uses two things of it:

- `Display::from_env(w, h, title, on_input)` opens the screen, and calls `on_input` from its own thread
  with an `Input`: a finger down or up, a move, a key by its DOM name, or a close.
- `present(data, stride, within)` gets each frame as 32-bit BGRX rows and the box it may differ in. It
  sends only what changed and returns that box. On e-ink each update is a refresh, so a page at rest
  must send nothing.

On a device with an X server, start with the code that is there. Otherwise write a second kind of
display behind the same two functions, chosen by `BLITZ_TAURI_WINDOW`. Send page buttons as `PageUp`
and `PageDown` keys, not as taps: Readest handles them itself, in the library and in a book.

### 5. Start it, and look after the device

Write the device's own `run.sh`. It sets `BLITZ_TAURI_WINDOW` (`1` for X11, or your display's own value;
without it Lite runs with no window), the screen size and scale, `HOME` and `TMPDIR` on storage with
room, `BLITZ_FONTS`, `READEST_LITE_DOCUMENTS` (where Import starts), `READEST_LITE_EINK=1` and
`READEST_LITE_DEVICE` (the name in Readest's list of devices).

Lite has no code for Wi-Fi, sleep or the front light. If the device's own software isn't running, or
turns Wi-Fi off while Lite is open, the port has to add what it needs.

### 6. Test on the device

Go through the checks in [Device QA](QA.md#5-device-qa-kindle-voyage) with a scratch `HOME`, and add what
your device has that a Voyage doesn't. The scripts named there were made for the Voyage and aren't in the
repository; by hand is fine. The `fsrkeypad` settings are the Kindle's. A first build has no earlier one to
compare speed and memory with, so write its numbers down for the next. In the pull request, say which
model and firmware you used, and what you couldn't try.

## An example

[Readest Lite for reMarkable](https://github.com/timj91/Readest-Lite-reMarkable) is an independent port,
kept as patches on a fixed Readest commit. `01-tablet.patch` adds a second display (`qtfb.rs`, a window
of the AppLoad launcher), touch, pen and Wi-Fi, and `scripts/build-app.sh` builds for armv7 and arm64.

## When a second device lands here

Kindle is the only device in this repository, so its parts sit where they were first needed. The second
one is the time to put each device's screen, input, power and launcher in a folder of its own, behind one
interface, as KOReader does.
