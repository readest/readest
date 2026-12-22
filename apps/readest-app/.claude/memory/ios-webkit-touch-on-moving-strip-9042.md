---
name: ios-webkit-touch-on-moving-strip-9042
description: "iOS WebKit (sim, iOS 27.2): a touch on a coasting scroller never reaches JS; just after the stop a PDF strip's touch lands on the foliate-fxl host; a busy main thread does not make WebKit scroll"
metadata:
  type: project
---

Measured 2026-12-20 for #9042 (PDF edge swipe changes brightness and scrolls) on an iPad Pro 11 M5 simulator, iOS 27.2, with XCTest-synthesized touches. Requested by a peer session; fix branch fix/pdf-brightness-swipe-scrolls-9042 (b5d9d5276).

- From rest, a left-edge swipe on a scrolled PDF or EPUB changes brightness and never scrolls: every touchmove is cancelable and prevented. Clearing the pages' `touch-action: pan-x pan-y` (0.12.26 emulation) doesn't change that.
- A touch that starts while the strip still coasts from a fling (a fling coasts ~2.9 s) is taken by the native scroll view: no touchstart or touchmove reaches JS at all, so no JS fix can stop that scroll. Two swipes back to back, both native.
- Right after the stop, a PDF touch lands on the `foliate-fxl` host (its page iframes are pointer-events:none while moving and for 150 ms after), and in an EPUB on the page iframe. On main the host had no edge-swipe listener, so the swipe scrolled; the fix registers both swipes on the host.
- A busy main thread (250/300, 700/750, or one 1500 ms block) doesn't make iOS WebKit scroll: it holds the touch until the handlers run, coalesces the moves, and they stay cancelable.
- "Brightness and scroll in one swipe" was never reproduced in the simulator.

**Why:** these facts rule out hypotheses for touch-vs-scroll bugs in the reader (iframe preventDefault ignored, main-thread timeouts).
**How to apply:** for an iOS "swipe also scrolls" report, first ask whether the strip was moving when the finger landed. Recipe: [[ios-sim-tap-driver-source]], [[ios-sim-webview-drive-via-iwdp]].
