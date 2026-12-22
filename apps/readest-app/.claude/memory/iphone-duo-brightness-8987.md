---
name: iphone-duo-brightness-8987
description: "#8987 Duo brightness went to the cover display; MERGED #9078 (2026-12-20); open: does the old UIScreen take the restore after a fold on a real Duo; per-display brightness shim recipe for the sim"
metadata:
  type: project
---

#8987 MERGED as #9078 (b05c7132e, 2026-12-20). On an unfolded Duo `UIScreen.main` is the cover display; brightness now follows `window.windowScene.screen` (Duo only) through `ScreenBrightness.swift`.

**Still open, needs a real Duo:** with auto brightness off in Readest, set a level on the inner display, fold, then open it outside Readest. iOS makes a NEW `UIScreen` object for the inner display after a fold, and the restore is written to the old one. If hardware ignores that write, the inner display stays at Readest's level. Also never tried: the Screen Brightness slider on the inner display (only the swipe was; same plugin call).

**What a fold does (sim, iOS 27.1):** no resign/become active. KVO on the scene's `effectiveGeometry` fires, and `scene.screen` is already the new display at that point.

**Testing brightness in the sim:** it ignores `UIScreen.brightness` writes (always reads 0.50). Build a dylib that replaces `setBrightness:`/`brightness` with a level per `UIScreen` and NSLogs which screen was used (`MAIN/cover` vs `INNER`), then launch with `SIMCTL_CHILD_DYLD_INSERT_LIBRARIES=<dylib> xcrun simctl launch …` and read it with `simctl spawn <udid> log show --predicate`. Replay the edge swipe with `new Touch`/`TouchEvent` on the section document through iwdp ([[ios-sim-webview-drive-via-iwdp]]).

**Folding the sim:** no CLI for it. On 2026-12-20 the background computer-use tools saw no Device Hub windows, and full-screen clicks were refused ("Could not verify which document this window is editing"). Ask the user to click the posture buttons; they did it in minutes. A Duo sim boots folded, and only takes the iOS 27.1 runtime (27.0 and 27.2: "Incompatible device").

**How to apply:** if a Duo user reports brightness stuck after a fold, start at the old-`UIScreen` restore. Related: [[iphone-duo-6307-column-gap]].
