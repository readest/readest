---
name: ios-sim-ats-tls-repro-recipe
description: "Sim build + ATS/TLS repro off the LAN: private TMPDIR so a parallel tauri ios build can't hijack the options-server addr; *.localhost is the only named host that survives the TUN fake-IP DNS; SSH tunnel for the demo ABS"
metadata:
  node_type: memory
  type: reference
  originSessionId: 68a84547-ac54-4506-a25f-8bf9ed72e1cb
  modified: 2026-12-19T07:34:00.638Z
---

Worked 2026-12-19 for [[abs-ios-avplayer-ats-tls]].

- **Shared options-server address.** `$TMPDIR/com.bilingify.readest-server-addr` is shared by every session. Another session's `tauri ios build` rewrote it mid-session, and my sim build's xcode-script then got release options: `tauri/custom-protocol`, failing with "frontendDist ../out doesn't exist". Fix: run both `tauri ios dev --open --host 127.0.0.1` and the `xcodebuild … -sdk iphonesimulator -destination 'generic/platform=iOS Simulator'` with `TMPDIR=<scratch>/tmpdir/`. Rust's `temp_dir()` honors it, Xcode passes it through to the build script, and the shared file is never touched. The command lines are in [[ios-sim-build-without-matching-runtime]].
- **Runtimes.** The 27.1 runtime only accepts iPhone Duo ("Incompatible device" for iPhone 17 Pro); use the 27.0 runtime.
- **Named hosts.** This Mac's TUN proxy gives every dotted name a fake 198.18.x IP, including nip.io, localtest.me and `<host>.lan`. `abs.localhost` (any `*.localhost`) resolves to 127.0.0.1 and ATS still enforces on it (-1022), so it works as the cleartext named host. /etc/hosts needs sudo, and `!`-prefixed sudo can't prompt.
- **Off the LAN.** Reach the demo ABS through SSH forwards: `ssh -N -L 127.0.0.1:<http port>:127.0.0.1:<http port> -L 127.0.0.1:<https port>:<server LAN IP>:<https port> <ssh host>`, with the two ports of the Caddy in front of ABS. The owner's values are in [[private-local-abs-demo-server]] (git-ignored). Run it in a restart loop: the tunnel dropped twice, once exactly when a large podcast MP3 started streaming. A Caddy site matched by host returns an empty 200 for any other Host, which looks like "Failed to connect" in the app and like success to `curl -k`.
- **Logs.** In the sim, AVPlayer's HTTP runs in the Readest process, so `simctl spawn <udid> log stream --level debug --predicate 'process == "Readest" OR subsystem == "com.apple.CFNetwork" OR subsystem BEGINSWITH "com.apple.coremedia"'` shows `finished with error [-1022]`, `TLS Trust evaluation failed(-9807)` and `HTTPRequest signalled err=`.
- **Driving the app.** The iwdp console stream dies when a second eval client connects; buffer `console.*` in the page instead. iOS IPC goes through `window.fetch('ipc://localhost/plugin:http|…')`, so wrapping fetch logs every HTTP-plugin request (redact the `authorization` header). The sim container's `settings.json` and `Readest/Books/library.json` are readable from the Mac for server ids and book hashes.
