---
name: abs-ios-avplayer-ats-tls
description: "iOS ABS 'Playback interrupted' (0.12.26): AVPlayer gets the raw ABS URL, so ATS (-1022) blocks http:// named hosts and untrusted certs fail (-1202); the API client works. Confirmed in the sim 2026-12-19; fix PR #9002 MERGED 2026-12-19 (7c791a0c2); the uppercase HTTPS:// case was a separate bug, #9039"
metadata:
  node_type: memory
  type: project
  originSessionId: 68a84547-ac54-4506-a25f-8bf9ed72e1cb
  modified: 2026-12-19T18:50:32.662Z
---

On iOS, `openAudiobook.ts` gives `NativeAudiobookClock` the direct `<server>/api/items/<id>/file/<ino>?token=` URL, because `getMediaProxyBase()` returns null on iOS. `NativeTTSPlugin.swift` then builds `AVPlayerItem(url:)` on it. AVPlayer enforces ATS (the Info plists have no `NSAppTransportSecurity`) and the system TLS trust. The ABS API client (tauri-plugin-http, which accepts self-signed certs by default) is subject to neither.

Reproduced 2026-12-19 in the iOS 27.0 simulator on origin/main 7a828e533, against the demo ABS behind Caddy:
- `http://<IP>` plays.
- `http://<named host>` gives `NSURLErrorDomain -1022` (the ATS message). It fires 6 ms after the tap, or already when the player opens and loads the item.
- `https://` with Caddy's internal CA, or any private CA, gives `-1202 [3:-9807 / -9813]`.

In both failing cases, login, sync and `POST /api/items/<id>/play` return 200 and no file GET arrives, which matches the reporters' server logs. The toast shows 0.2 s after Play. The WebView console logs nothing. The same server-side pattern as the Android/desktop WebView case, see [[abs-media-proxy-self-signed-6216]].

**Why:** the fix direction is an iOS route for the track (a proxy or resource-loader path that applies the server's self-signed choice and isn't subject to ATS), not more API-client work.
**How to apply:** check any iOS ABS playback fix with both a cleartext named host and an untrusted-CA HTTPS server. Recipe: [[ios-sim-ats-tls-repro-recipe]].

**Fix PR #9002 (`802252685`) verified on the iPhone XS Max, iOS 18.7, 2026-12-19.** It adds `NSAllowsArbitraryLoadsForMedia` and the `set-self-signed-streams` playout action, which sends https IP servers through RemoteStreamLoader.
- A named-host http server (`<LAN IP with dashes>.nip.io`) and a self-signed https IP server both play, including podcasts and paired Read Aloud.
- Both track changes went through with the screen locked.
- With "Allow Self-Signed Certificate" off, the item fails earlier, in the API client: the toast says "Unable to connect to <host>", not "Playback interrupted", and no playout call is made.
- The loader's URLSession tries HTTP/3 to Caddy at each track start and times out after 30 s. This is harmless: playback runs over TCP.
- Rig: [[ios-device-dev-build-by-udid-recipe]], [[private-local-abs-demo-server]].


**A case #9002 doesn't cover (2026-12-19).** A named https host with a trusted certificate: login and sync worked, playback failed, and nothing from AVPlayer reached the server. The report itself is in [[private-abs-ios-playback-reporter-thread]]. What it taught:
- The API client is reqwest 0.12 + rustls + **webpki-roots** (Mozilla's list), not the iOS trust store. A server saved before `allowSelfSignedCert` existed accepts any cert. So working login proves nothing about iOS trust: Safari on the phone is the check that matches AVPlayer.
- `NativeTTSPlugin.swift` `playoutContinuousFailed` emits a bare `error` with no `item.error` and no os_log, so a user can't give us the AVPlayer error code.
- ABS doesn't log file GETs at info level, so "the server never requests the file" from an ABS log is weak. The reverse proxy's access log (UA `AppleCoreMedia`) is the evidence to ask for.
- Guesses about the network (split DNS, AAAA, Private Relay) were all wrong.

**Solved 2026-12-20: an uppercase scheme.** The address was saved as `HTTPS://…`. ABSForm checks it with `/^https?:\/\//i` and keeps it as typed. `replaceContinuousItem` in NativeTTSPlugin.swift used case-sensitive `hasPrefix("https://")`, so the path fell through to `URL(fileURLWithPath:)`. The iPhone log shows `FigAssetCreateWithURL … <file // … >`, `FigFile err=-17913`, `AVError -11800`. The reporter found it with Console.app and traced the source; retyping the address in lowercase plays.
- Fix: #9039 (MERGED, 2f90b4f43), a case-insensitive `^https?://` match that keeps the URL's spelling, so the grant prefixes still match. AVPlayer and URLSession accept `HTTP://` (tested on macOS 27).
- Sim before/after without an ABS login: from the WebView, call `playout_control` `start-session`, `load` (path `HTTP://127.0.0.1:<port>/t.m4a`), `resume`, then poll `playout_position`. Serve the file with a Range-capable server: Python's `http.server` gives AVPlayer `-11850`. Main's line gives `index -1, failedIndex 0` and the file:// log lines.
- **How to apply:** for an iOS "Playback interrupted" where nothing reaches the server, ask for the Console.app lines first (`FigAssetCreateWithURL` shows the URL scheme, `AVError` the code), and check the saved address's spelling, before theorizing about the network.
