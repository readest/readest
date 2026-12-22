---
name: ios-sim-build-without-matching-runtime
description: "tauri ios build --target aarch64-sim fails 'Xcode Simulator SDK 27.2 is not installed' when no sim runtime matches the SDK; serve xcode-script's options over a local WS and run xcodebuild directly (features must include tauri/custom-protocol, args --lib)"
metadata:
  node_type: memory
  type: reference
  originSessionId: aad47676-94f4-4c29-a0cc-1fbf7c574fed
  modified: 2026-12-18T08:31:59.918Z
---

On 2026-11-18, Xcode 27.2 had the iOS 27.2 simulator SDK but only the 27.0 and 27.1 runtimes. cargo-mobile2 (inside the tauri CLI) wants a runtime equal to the SDK, so `tauri ios build --target aarch64-sim` dies after the Next build. Downloading the runtime (~8 GB) wasn't an option with 13 GB free.

What worked (#7566):
1. The Xcode "Build Rust Code" phase runs `tauri ios xcode-script`. It reads `$TMPDIR/com.bilingify.readest-server-addr` and calls JSON-RPC `options` over a WebSocket (tauri-cli `mobile/mod.rs` `read_options`). Serve that with a 20-line node `ws` server returning `{dev:false, features:['devtools','tauri/custom-protocol'], args:['--lib'], noise_level:'Polite', vars:{}, config:[], target_device:null}`. Without `tauri/custom-protocol` the app loads devUrl `localhost:3000`.
2. `xcodebuild -workspace Readest.xcodeproj/project.xcworkspace -scheme Readest_iOS -configuration release -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' ARCHS=arm64 ONLY_ACTIVE_ARCH=NO -derivedDataPath <scratch> CODE_SIGNING_ALLOWED=NO build`. `-arch` together with a generic destination is rejected. The app runs on the 27.0 runtime.
3. `out/` must already hold the Next export; the failed CLI build leaves it there. The build rewrites quoting in project.pbxproj: `git checkout` it afterwards, so make sure it has no uncommitted edits before building.
4. Sign it, or the Files picker breaks (#6297, 2026-12-09). `CODE_SIGNING_ALLOWED=NO` gives a linker-signed binary with identifier "Readest" and no `__TEXT,__entitlements` section. With it, the picker's `copyURLToInbox` stalled at 64 files: revisiond logged `sandbox_extension_issue_file failed ... 2 (No such file or directory)` for `.DocumentRevisions-V100/AllUIDs/<id>`, once per thumbnail shown in the grid (12). Those files stayed poisoned across reboots and a signed build; only a fresh folder of new copies worked. Build instead with `CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= PROVISIONING_PROFILE_SPECIFIER=` (ad-hoc, bundle id, entitlements section; `otool -l | grep __entitlements` to check). The cause is likely, not proven: the unsigned build was never tried on a fresh folder.

Headless checks without computer use:
- A temporary `CFNotificationCenterAddObserver` hook in the plugin, fired with `xcrun simctl spawn booted notifyutil -p <name>`. Separate literal closures per name, since a ternary between closures can't form a C function pointer.
- iwdp plus a WebKit `Target.sendMessageToTarget` eval script, as in [[ios-sim-webview-drive-via-iwdp]].
- `simctl launch com.apple.Preferences` backgrounds Readest. SIGSTOP the `CoreSimulator.*WebKit.WebContent` pid to stand in for suspension.
- `simctl openurl readest://book/<hash>` didn't open the reader; `location.assign('/reader?ids=<hash>')` via the inspector did.
  For a client-side route change (no full load) use `window.next.router.push('/reader?ids=<hash>')`.

Still worked 2026-12-18 (#8928, same SDK/runtime gap): ~15 min first build with `CARGO_TARGET_DIR=<scratch>`, ~5 min for a Swift-only rebuild. The options server (write the addr to `$TMPDIR/com.bilingify.readest-server-addr`, which equals `getconf DARWIN_USER_TEMP_DIR`; save and restore the old file, a device `tauri ios build` writes it too):
```js
const { WebSocketServer } = require('<repo>/apps/readest-app/node_modules/ws');
const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 }, () =>
  require('fs').writeFileSync(process.argv[2], `127.0.0.1:${wss.address().port}`));
wss.on('connection', (ws) => ws.on('message', (d) => { const r = JSON.parse(String(d));
  ws.send(JSON.stringify({ jsonrpc: '2.0', id: r.id, result: { dev: false,
    features: ['devtools', 'tauri/custom-protocol'], args: ['--lib'], noise_level: 'Polite',
    vars: {}, config: [], target_device: null } })); }));
```
- Killing Readest's WebContent: other apps' WebContent processes run in the same sim (Safari, some from weeks ago), and a start-time filter picked the wrong one. Take the last `PID=` in Readest's own log lines (`log show --predicate 'process == "Readest" AND eventMessage CONTAINS "WebProcessProxy"'`) that is still a live `com.apple.WebKit.WebContent`.
- After a WebContent reload the inspector can sit on a stale page target and return nothing for a while; check an eval's output before acting on it.
- Sim log URLs are not redacted (`log config --mode private_data:on` fails, not needed). `defaults read <container>/Library/Preferences/<bundle id>` reads the app's live UserDefaults.
