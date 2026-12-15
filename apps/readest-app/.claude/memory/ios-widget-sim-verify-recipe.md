---
name: ios-widget-sim-verify-recipe
description: "Verify the iOS home-screen widget (Tinted/Clear/Dark) in the simulator without a full app build: build only the ReadestWidget target, swap it into the 0.12.16 sim build (has the App Group entitlements section), let the app write the snapshot, drive SpringBoard with the XCUITest tap driver"
metadata:
  node_type: memory
  type: reference
  originSessionId: 46efb8ea-8326-4d41-b87e-e5695caffbe7
  modified: 2026-12-02T12:12:34.471Z
---

Worked 2026-12-02 for PR #8197 (#8093, tinted covers) on iOS 27.0 and 18.5 sims; about 30 min end to end.

- **Build only the widget**: `xcodebuild -project Readest.xcodeproj -target ReadestWidget -configuration debug -sdk iphonesimulator ARCHS=arm64 SYMROOT=… OBJROOT=… CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= build`. `-scheme ReadestWidget` also builds Readest_iOS and dies in the Rust phase (missing server-addr file). A worktree lacks the gitignored generated `ReadestWidget/Info.plist`: copy it from the main checkout. CI never compiles Swift, so this build is the only compile check.
- **App Group on the simulator comes from the `__TEXT,__entitlements` section, not the signature.** Re-signing an app ad hoc with `--entitlements` makes AMFI kill it at launch ("Code has restricted entitlements, but the validation of its code signature failed"). Sim builds made with `CODE_SIGNING_ALLOWED=NO` have no section, so their widget is always empty. `src-tauri/gen/apple/build/arm64-sim/Readest.app` (0.12.16, 2026-10-25) has it: ditto it, replace `PlugIns/ReadestWidget.appex`, `codesign -f -s -` without entitlements, install.
- Installing a differently signed bundle re-keys the data container (data kept, new UUID): look it up again with `simctl get_app_container <udid> com.bilingify.readest data`.
- **Data**: copy only `Library/Application Support/com.bilingify.readest/Readest/Books` from another sim (no settings or sign-in). Launch, then `simctl launch <udid> com.apple.Preferences` to background it: `readingWidgetSnapshot` lands in the group plist and covers in `widget/covers/<hash>.jpg`. Moving a cover JPEG out and reinstalling (reloads timelines) shows the coverless title tile.
- **SpringBoard** (402x874 pt, screenshots 3x): long-press an empty area, then the top-left paintbrush (iOS 27) or "Edit" (iOS 18) gives Add Widget / Customize. In the gallery, scroll; `typeText` fails (the search field isn't in SpringBoard) and ends the driver test. Customize offers Default/Dark/Clear/Tinted on 27 (18.5: Light/Dark/Automatic/Tinted, no Clear). The panel's option row moves with the mode, so screenshot before tapping. `home` twice jumps to page 1.
- **Driver**: the XCUITest runner from [[ios-sim-pwa-webclip-cli-recipe]]; copy it per session and point `dir` at your own scratchpad. Use a dedicated sim; don't retheme a shared one.
- **CodeRabbit**: its default `!**/gen/**` filter skips gen/apple-only PRs, so `pr-status.py` never prints READY. On #8197 the owner OK'd merging with CodeRabbit listed as not run.

Related: [[mobile-reading-widgets]], [[ios-sim-build-and-drive-workflow]].
