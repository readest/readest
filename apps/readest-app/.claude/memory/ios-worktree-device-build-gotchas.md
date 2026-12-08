---
name: ios-worktree-device-build-gotchas
description: "iOS device build from a worktree - copy ignored gen/apple files; \"Bundle has no member main\" can be stale SwiftPM state in cargo out dirs, not the Xcode 26 swift-rs bug"
metadata:
  node_type: memory
  type: project
  originSessionId: cb51df53-15ef-424f-9bd4-07f9f549b5d5
  modified: 2026-11-03T15:52:29.889Z
---

Hit 2026-10-11 building PR #6674 for the iPad Air M2 (iPadOS 27, Xcode 26.3) from `readest-pr-6674`.

1. `pnpm worktree:new` does not bring the gitignored iOS project files. `tauri ios build` dies with
   `failed to parse plist .../Readest_iOS/Info.plist`. Copy them from the main checkout's
   `src-tauri/gen/apple`: `.gitignore Assets.xcassets ExportOptions.plist LaunchScreen.storyboard Podfile Sources
   Readest.xcodeproj/{project.xcworkspace,xcshareddata} ReadestWidget/Info.plist Readest_iOS/Info.plist`. Leave `build/` and `Externals/` behind.
2. Swift plugin builds failed with the [[xcode26-swiftrs-ios-build-broken]] symptoms (`Bundle has no member 'main'`,
   `CALayer has no member cornerRadius`) EVEN WITH the vendored swift-rs. Not env, not a parallel race: the same
   `swift build` passes in a fresh `--build-path` and fails in cargo's
   `target/aarch64-apple-ios/release/build/<plugin>-<hash>/out/swift-rs/<pkg>`, which holds stale SwiftPM state.
   Fix: `rm -rf target/aarch64-apple-ios/release/{build,.fingerprint}/tauri*` and rebuild. Deleting only `out/swift-rs` is
   wrong: cargo keeps the cached build-script result and the link fails with `could not find native static library`.
3. Install pinned: `ideviceinstaller -u <UDID> install src-tauri/gen/apple/build/arm64/Readest.ipa` (an iPhone is also
   paired; see [[feedback-pin-adb-serial]]). The user's shell exports `iPad`/`iPhone` UDID vars.
4. SILENT stale Swift (2026-10-30, Xcode 27.1 / Swift 6.4): the build SUCCEEDS but the app runs old plugin Swift
   ("No command paper_curl found for plugin native-bridge"; Page Curl and Page Flip both dead on device). Swift 6.4's
   default `--build-system swiftbuild` writes to `out/swift-rs/<pkg>/out/Products/Release-iphoneos/`, while
   packages/swift-rs/src-rs/build.rs linked `<triple>/release/`, where libs from a pre-6.4 build lingered. With that
   dir cleared, every iOS build fails: "could not find native static library `Tauri`". Fix MERGED in #7160:
   build.rs reruns the swift command with `--show-bin-path` and links that dir.
   Check: `nm <lib>.a | grep <new command>`.
5. Seeded `target/` from another worktree (2026-11-03, #7294): BUILD FAILED with `missing required module
   'SwiftShims'` and "precompiled file ... was compiled with module cache path '/Users/chrox/dev/readest-<other
   worktree>/target/...'". Same fix as item 2 (`rm -rf target/aarch64-apple-ios/release/{build,.fingerprint}/tauri*`);
   do it BEFORE the first iOS build in any new worktree to save a failed ~15 min run.
6. Seeded `target/` again (2026-11-04, #7100): clearing only `tauri*` was NOT enough. First run: 4 plugins failed at once with
   "The folder artifacts doesn't exist"; second: `module '_DarwinFoundation1' is defined in both '/Users/chrox/dev/readest/target/...ModuleCache...'
   and '<worktree>/target/...'` (swift-frontend signal 11). Fix that worked: `rm -rf target/aarch64-apple-ios/release` (full iOS
   Rust recompile, ~20 min). Do this up front in a worktree whose target/ was seeded from the main checkout.
7. `target/` is now a SYMLINK to the main checkout's (2026-11-28, #8045 sim build). The same "`_DarwinFoundation1` is
   defined in both '/Users/chrox/dev/readest/target/...' and '<worktree>/target/...'" failure hits, because one cache is
   reached by two paths. Don't wipe the shared dir (other sessions build from it): build with
   `CARGO_TARGET_DIR=<scratchpad>/target-ios xcodebuild ...` (full Rust compile took ~8 min for aarch64-apple-ios-sim).
   Also `mkdir src-tauri/gen/apple/assets`: the main checkout's is empty and gitignored, and without it Xcode fails
   "The file “assets” couldn’t be opened" after the Rust phase.
