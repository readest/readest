---
name: ios-widget-sim-harness-recipe
description: "Render the iOS reading widget on a simulator Home Screen in ~2 min without building Readest: xcodegen harness (seed app + widget from the 4 ReadestWidget Swift files + SpringBoard driver); gotchas that faked results"
metadata:
  node_type: memory
  type: reference
  originSessionId: 50ef6d3f-95a9-4ffc-bc89-64278055df1d
  modified: 2026-12-02T11:59:35.116Z
---

Worked 2026-12-02 verifying PR #8199 (#8167 zoomed widget cover) on an iPhone 18 Pro Max sim, iOS 27.0. No Rust/Next build needed.

- **Harness** (xcodegen, in the session scratchpad `wh/`): Host app (bundle `dev.local.pr8199.host`) + app-extension `ReadestWidget` whose sources are symlinks to `src-tauri/gen/apple/ReadestWidget/{ReadestWidgetBundle,ReadingWidgetProvider,ReadingWidgetViews,WidgetSnapshot}.swift`. Both get entitlements with app group `group.com.bilingify.readest` and build with `CODE_SIGN_IDENTITY=-`; the sim honours the group with ad-hoc signing. The host's `onAppear` seeds the group as `ReadingWidgetWriter` does: `widget/covers/<hash>.jpg` (<=240 px long edge) plus JSON under `readingWidgetSnapshot`, then calls `WidgetCenter.reloadAllTimelines()`. Launch args `-books N -nocover 1` pick the case. To compare builds, repoint the `ReadingWidgetViews.swift` symlink (main via `git show origin/main:...`), rebuild, and `simctl install`.
- **Placing widgets**: the SpringBoard XCUITest driver from [[ios-sim-pwa-webclip-cli-recipe]], plus `label <text>`, `type <text>` (searchFields) and `dump`. On iOS 27: long-press empty home → top-left button (86,33 pt) → menu "Add Widget" (158,93) → search field (220,187) → type the HOST app's name → tap result → swipe the carousel for medium/large → "Add Widget" button by coordinate (220,872). `label Add Widget` does NOT match that button. Large + medium went to their own page.
- **Gotchas that faked results**: (1) `simctl launch` on a running app only foregrounds it, so `onAppear` doesn't reseed; use `--terminate-running-process`. (2) After a reinstall the Home Screen showed the PREVIOUS build's render for a few seconds; take a screenshot only after two frames 2 s apart match (`magick compare -metric AE`). (3) Pressing home twice goes to page 1; navigate pages from there.
- System content margins (iOS 17+) inset the widget content ~16 pt, which is why covers show side bars.

Related: [[mobile-reading-widgets]], [[coderabbit-skips-src-tauri-gen]].
