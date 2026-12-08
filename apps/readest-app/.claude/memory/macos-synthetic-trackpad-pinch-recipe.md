---
name: macos-synthetic-trackpad-pinch-recipe
description: Verify trackpad pinch on macOS without a trackpad - synthetic magnify CGEvents into the Tauri dev app or an in-process WKWebView/PDFKit, and what WebKit turns them into
metadata:
  type: reference
---

Used for #8416 (2026-12-07). A pinch can be checked in the real macOS app without a human on the trackpad.

- **Synthetic magnify event:** `CGEvent(source: nil)`, then integer field 55 = 29 (NSEventTypeGesture), 110 = 8 (kIOHIDEventTypeZoom), 132 = phase (1 began, 2 changed, 4 ended), and double field 113 = magnification. `NSEvent(cgEvent:)` gives a real `.magnify` event.
- **In-process (no permissions):** in your own Swift app, call `wkWebView.magnify(with:)`, or call `magnify(with:)` on PDFView's inner `PDFScrollView`. Calling it on the PDFView itself does nothing, and `window.sendEvent` didn't reach the page.
- **Into another app:** `cg.post(tap: .cghidEventTap)` after `CGWarpMouseCursorPosition` to a point over the PDF page iframe; the dark margin outside the iframe gets nothing. This shell has Accessibility (`AXIsProcessTrusted()` true). The target window must be in front; check it with System Events first, or the gesture lands on iTerm2. Bring iTerm2 back afterwards. Ctrl+wheel notches: `CGEvent(scrollWheelEvent2Source:units:.line, ...)` with `.maskControl`.
- **What WebKit does:** a pinch fires `gesturechange` (scale = product of 1+m). Only if the page doesn't `preventDefault` the gesture events does it also send ctrl+wheel with deltaY = -100 × m per event. Readest doesn't handle gesture events, so its PDF path gets the wheels. A Ctrl+wheel line notch arrives as deltaY 40 (3 lines = 120).
- **Preview reference:** PDFKit scales by (1 + m) per event, so 20 × 0.01 gives ×1.2202 from any zoom. Matching Preview means `exp(-deltaY / 100)`.
- **Dev app:** run it isolated as in [[desktop-dev-window-webdriver-recipe]]. `curl` to localhost needs `--noproxy '*'` (shell proxy env; an empty reply, exit 52, otherwise). WebDriver execute/sync can't use top-level await; wrap the script for execute/async. Reset zoom by dispatching a keydown `{key:'0', metaKey:true}` on window. Read commits with a MutationObserver on the renderer's `scale-factor`.
- **Swapping hook code under test:** Fast Refresh recompiles, but `useMouseEvent`'s window listener keeps the old closure until `hoveredBookKey` changes. Reload the reader after swapping `useIframeEvents.ts`.
- **Shared target:** after `pnpm worktree:rm`, `cargo clean -p` each `src-tauri/plugins/*` crate (see the recipe above).

Related: [[pdf-scroll-mode-trackpad-pinch-first-event-only]]
