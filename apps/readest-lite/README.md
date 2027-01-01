# Readest Lite

readest-app's React UI on a Tauri runtime with no browser engine, for e-ink readers with 512 MB
of RAM. It runs on Kindles and on the reMarkable Paper Pro and Paper Pro Move, and is built for
Kobos, where nobody has tried it yet; [PORTING.md](PORTING.md) says what another device needs. The page is a
[Blitz](https://github.com/DioxusLabs/blitz) document (Stylo CSS, Taffy layout, Parley text)
scripted by QuickJS-NG and painted by cairo; Tauri's commands, plugins, events and IPC run
unchanged.

Readest Lite is the name of this architecture in the code. For its users it is Readest, as everywhere
else: in menus, folders, files and downloads.

Status: a baseline. readest-app's Tauri export reaches its library page on the host in about 1.2 s
(debug build). On an emulated armv7 (QEMU, 512 MB) the same page took 25–28 s on 2026-11-07,
nearly all of it QuickJS running Readest's startup JS. Performance work comes next.

## Download (beta)

Nightly builds, and releases after 0.12.26, come with Readest for three kinds of e-readers:

- **Kindle**, jailbroken and with KUAL: unpack `Readest_<version>_beta-kindle.zip` onto the Kindle's
  USB drive, which adds `extensions/readest` there. Then open Readest in KUAL.
- **Kobo** from 2015 or later, with [NickelMenu](https://pgaskin.net/NickelMenu/): unpack
  `Readest_<version>_beta-kobo.zip` onto the Kobo's USB drive, which adds files to the hidden
  folder `.adds` there. Then open Readest in NickelMenu's menu. It hasn't run on a real Kobo yet:
  if it doesn't start or gets stuck, hold the power button until the Kobo restarts.
- **reMarkable Paper Pro and Paper Pro Move**, with AppLoad: with the tablet on USB, run the command
  below, tap Reload in AppLoad, and open Readest.

  ```sh
  ssh root@10.11.99.1 'tar -xzf - -C /home/root/xovi/exthome/appload' < Readest_<version>_beta-remarkable-paper-pro.tar.gz
  ```

It updates itself, as Readest does elsewhere: it looks for a newer version when it starts and at Check
Update in About Readest, and starts again once that is installed. Turn on Nightly Builds in the settings to
get those. On a Kobo, turn on Wi-Fi before you open Readest. The first builds can't update themselves: close
Readest and install a newer one the same way as above. The library and the settings stay.

The very first one was called Readest Lite. On a Kindle its library and settings move over at the first
start, and the old app stays in KUAL until `extensions/readest-lite` is deleted. On a reMarkable nothing
moves: the old app, or timj91's port, stays beside Readest with a library of its own.

A nightly's files are in `https://download.readest.com/nightly/<version>/`, and
[latest.json](https://download.readest.com/nightly/latest.json) there names the newest version.
[Below](#on-a-kindle) is what each device needs and where Readest keeps its files.

## Layout

| Path | What |
| --- | --- |
| `src-tauri/` | `readest-lite`: the Tauri app (fs + os plugins, stubs of the Readest commands its startup calls) |
| `crates/tauri-runtime-blitz/` | The Tauri runtime: web APIs (`web.js`, `dom-parser.js`), IPC and custom schemes, the event loop, painting (headless or an X11 window) |
| `crates/blitz-qjs-script/` | The DOM for QuickJS: Rust ops on Blitz nodes + a JS bootstrap; bytecode cache; `qjs-precompile` |
| `crates/anyrender_cairo/` | Blitz's painter on cairo/pixman (vello_cpu has no armv7 SIMD) |
| `src/` | Node tests of the runtime's JS (`dom-parser.test.js`) |
| `patches/` | Readest's patches to the upstream code in `vendor/` |
| `vendor/` | Built by `scripts/vendor.sh`, gitignored: the patched upstream code, and web-streams-polyfill (npm) that the runtime embeds |

It is its own Cargo workspace, excluded from the repository's: Lite uses cairo-rs 0.22, Readest's
Tauri build reaches cairo-sys-rs 0.18 through GTK, and both declare `links = "cairo"`.

## Build and run

```sh
cd apps/readest-lite
scripts/vendor.sh                     # vendor/ = upstream at pinned versions + patches/
scripts/build-frontend.sh             # dist/ = readest-app's export + QuickJS bytecode
cargo run                                          # headless (frames with BLITZ_TAURI_OUT)
BLITZ_TAURI_WINDOW=1 cargo run --features window   # in a desktop window
```

`scripts/build-frontend.sh` runs `pnpm build` in readest-app first; `SKIP_APP_BUILD=1` reuses an
existing `apps/readest-app/out`. Use a scratch `HOME` for test runs: the app reads and writes
Readest's data directories under it.

It also writes the word lists of the on-screen Chinese and Japanese keyboards to `dist/keyboard/`
(`scripts/keyboard-words.py`), from Android's Pinyin IME, McBopomofo and Mozc, fetched once at
pinned versions into `words/` (about 110 MB, gitignored). Their licenses go in with them.

After editing anything under `vendor/`, `scripts/vendor.sh diff` rewrites `patches/`.

### On a Kindle

A jailbroken Kindle with KUAL; tried on a Voyage (firmware 5.13.6). `scripts/build-static.sh armv7`
builds one static binary; `KINDLE_FONTS=DIR devices/kindle/deploy.sh BINARY` installs it
with the KUAL menu and `run.sh` beside it and the fonts in DIR as
`/mnt/us/extensions/readest`, over KOReader's SSH server; `devices/kindle/package.sh BINARY OUT.zip`
packs the same for the USB drive. Start it from KUAL: Readest.
It is a full-screen window on the Kindle's X server at scale 2, in Readest's e-ink mode, with
Readest's own on-screen keyboard (`READEST_LITE_NO_KEYBOARD`, set by the build). Chinese, Japanese
and Korean are drawn in the Kindle's own fonts, read from `/usr/java/lib/fonts`. The library stays
in `/mnt/us/readest`, Import starts in `/mnt/us/documents`, the log is
`/mnt/us/readest/readest.log`, and Readest's close button quits. A Voyage's page
buttons turn pages as Page Up and Page Down: the Kindle's window manager sends them to a window with
`WT:true` in its title. An Oasis's take the same way (not tried).

### On a Kobo

A Kobo of 2015 or later (Linux 3 or newer) with NickelMenu, or a Tolino with Kobo's firmware. Written
from what KOReader and FBInk know of these devices, and tried only against a stand-in for their drivers.
`scripts/build-static.sh armv7` builds the binary the Kindle has too, and two small tools beside it;
`KOBO_FONTS=DIR devices/kobo/package.sh BINARY OUT.zip` packs them with the fonts in DIR.

Kobo's own software (Nickel) draws the screen itself, so `run.sh` stops it, and starts it again once
Readest's close button quits Lite. Meanwhile Lite draws and reads the touch panel through
[FBInk](https://github.com/NiLuJe/FBInk), which knows each model, and turns pages with a Libra's, Forma's
or Sage's buttons. The power button, the sleep cover and 15 minutes without a touch put the Kobo to
sleep (`power.sh`). The page stays, with a moon in the corner; with Save Book Cover on (the library's
menu, Advanced Settings), the last book's cover shows instead. The front light keeps the level it had.
Wi-Fi stays as it was until the first sleep, which turns it off: only Nickel turns it on again. To
connect the Kobo to a computer, close Lite first.

The library, settings and `readest.log` are in `.adds/readest/data`, Import starts at the
drive's root, and fonts in the drive's `fonts` folder are used too, for example for Chinese, Japanese
and Korean.

### On a reMarkable

A reMarkable Paper Pro or Paper Pro Move in developer mode with
[AppLoad](https://github.com/asivery/rm-appload) 0.6.0, which runs apps in windows of the tablet's own
interface. `scripts/build-static.sh arm64` builds one static binary; `REMARKABLE_FONTS=DIR
devices/remarkable/package.sh BINARY OUT.tar.gz` packs it with the fonts in DIR as an app of AppLoad, to
unpack in `/home/root/xovi/exthome/appload`. Then tap Reload in AppLoad, and Readest.

It takes a finger, the pen, and the arrow keys, Space and Page Up/Down of a keyboard cover, and starts
with color highlights. A pull down from the top edge stays AppLoad's: it shows the bar with its close
button, which ends Lite at once, so wait two seconds after a page turn or the place isn't saved. Lite
leaves Wi-Fi and sleep to the tablet. The library and `readest.log` are in
`/home/root/readest`, and Import starts in `Import` there.

The port is timj91's [Readest Lite for reMarkable](https://github.com/timj91/Readest-Lite-reMarkable),
brought in step by step.

Tests for `src/`: `node --test apps/readest-lite/src/*.test.js` (from the repository root).

Rust tests, in two runs:

```sh
cargo test -p blitz-dom -p blitz-html                 # the vendored engine
cargo test -p blitz-qjs-script -p tauri-runtime-blitz # the script layer and the runtime
```

blitz-dom's own tests assume its default features (system fonts among them). In one run with
blitz-qjs-script, which takes blitz-dom without them, cargo builds blitz-dom without them too and
`hover_styles_apply_and_clear` and `scroll_by_clamps_and_bubbles` fail.

## Runtime switches

| Variable | Effect |
| --- | --- |
| `BLITZ_TAURI_WINDOW=1\|gray` | Show frames in an X11 window (feature `window`); clicks, the wheel, arrow keys, Space and Page Up/Down are input |
| `BLITZ_TAURI_WINDOW=qtfb` | Show frames in the AppLoad window that `QTFB_KEY` names, on a reMarkable |
| `BLITZ_TAURI_WINDOW=fbink` | Show frames on a Kobo's whole screen (feature `fbink`), which has its own size and scale |
| `BLITZ_TAURI_SLEEP=PROGRAM` | With `fbink`: run it to put the device to sleep and wake it (`off`, `sleep`, `on`). Readest then offers the book's cover for it |
| `BLITZ_TAURI_WM_NAME` | The X11 window's title instead of the app's (Kindle's window manager places windows by title), for a window that fills the screen, whatever `BLITZ_TAURI_SIZE` says |
| `BLITZ_TAURI_OUT=DIR` | Write each frame as `DIR/<label>-NNN.pgm` |
| `BLITZ_TAURI_SIZE=WxH`, `BLITZ_TAURI_SCALE` | Viewport in device pixels (default 1236x1648, a Paperwhite 5) and scale (2.5) |
| `BLITZ_TAURI_TAPS="x,y;#sel"`, `BLITZ_TAURI_TAP_MS` | Scripted taps (CSS px or a selector), `key:Name` presses and `wait:MS` pauses, one per painted frame |
| `BLITZ_TAURI_EVAL=file.js`, `BLITZ_TAURI_EVAL_MS` | Evaluate a probe script after a delay |
| `BLITZ_TAURI_INIT=file.js` | Evaluate a script before the page's scripts |
| `BLITZ_QJS_PROFILE=FILE` | Sample the running JS stack (at most once a millisecond) into FILE |
| `BLITZ_TAURI_QJS_CACHE=DIR\|off` | Local bytecode cache (default `$HOME/.cache/tauri-runtime-blitz/qjs`) |
| `BLITZ_QJS_SHIPPED=off` | Ignore shipped `.qjsc` bytecode (for stacks with file and line) |
| `BLITZ_FONTS=PATHS` | Bundled fonts instead of fontconfig: folders and files, separated by colons |
| `BLITZ_TAURI_TRACE_FETCH`, `BLITZ_TAURI_TRACE_LOOP` | Trace IPC/fetch and slow event-loop turns to stderr |

Timings go to stderr as JSON lines (`navigate`, `frame`, `tap`).
