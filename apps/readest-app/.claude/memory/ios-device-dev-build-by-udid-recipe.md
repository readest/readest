---
name: ios-device-dev-build-by-udid-recipe
description: "Hot-reload debug build on a physical iPhone when two iPhones share a name: tauri ios dev --open + xcodebuild by UDID; drive it headlessly over iwdp (router push, fiber store reads, bootstrap script)"
metadata:
  node_type: memory
  type: reference
  originSessionId: aef7adeb-7484-45b2-8989-8cf77b6a8e1c
  modified: 2026-12-18T18:07:09.404Z
---

Worked 2026-12-19 on the iPhone XS Max (iOS 18.7) for PR #8968 (ABS audiobook before/after, TS-only fix).

- Both iPhones have the same name, so `tauri ios dev <name>` could deploy to the owner's 18 Pro Max. Instead run
  `pnpm tauri ios dev --open --host <mac LAN ip>` (starts next dev and the CLI options server, opens Xcode), then build yourself:
  `CARGO_TARGET_DIR=<scratchpad>/target-ios xcodebuild -project Readest.xcodeproj -scheme Readest_iOS -configuration debug -destination 'id=<UDID>' -allowProvisioningUpdates -derivedDataPath <scratchpad>/dd build`
  (from `src-tauri/gen/apple`, after copying the ignored files per [[ios-worktree-device-build-gotchas]]). Took about 6 min from cold.
  Install: `xcrun devicectl device install app --device <UDID> <dd>/Build/Products/debug-iphoneos/Readest.app`. The page loads at `tauri://localhost` proxied to the dev server, so a before/after swap is `git checkout origin/main -- <files>` + `location.reload()`. The checkout overwrites uncommitted edits in those files: `git status --short -- <files>` must be empty first, so commit, or compare in a clean worktree. xcodebuild dirties `project.pbxproj`; revert it afterwards, and check it has no edits of yours before building (`git status --short` on it is empty), because the revert drops those too.
- Driving with no taps (`ios_webkit_debug_proxy -c <UDID>:9322 -F`, WebKit protocol via `Target.sendMessageToTarget`): navigate with `window.next.router.push('/player?id=<hash>')`; click by aria-label (the UI follows the phone's language, zh here). Read the in-memory library through React fiber props: walk `__reactFiber$*.return` from any card to the `libraryBooks` prop (the grid is virtualized, so cards for far-down books aren't in the DOM). Prove which code is loaded by fetching `script[src]` chunks and grepping for a marker string.
- `Page.setBootstrapScript({source})` over iwdp injects a script before page scripts on the next reload (clear it with `{}`).
- Pushing the router right after an HMR compile threw "Router action dispatched before initialization" and left a blank page (Providers waiting on appService) through a reload and a relaunch; a later reload cleared it.
- ABS test detail: on native, a held cover download ends at the 30 s `READ_TIMEOUT` in `transfer_file.rs`, so sync race windows are about 30 s, not the proxy's 60 s.

Related: [[ios-device-screenshot-and-install-recipe]], [[ios-sim-webview-drive-via-iwdp]].
