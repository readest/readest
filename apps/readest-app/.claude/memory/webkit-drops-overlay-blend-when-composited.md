---
name: webkit-drops-overlay-blend-when-composited
description: "WebKit blends the highlight overlay over the iframe only until something in the chapter is composited (a scrolling table); then the bare fill shows. B&W e-ink went white on iOS and macOS"
metadata:
  type: project
---

Report 2026-12-20 (0.12.26, iOS): "Highlighting now whites out text regardless of light/dark theme." Reproduced in the 0.12.26 app on an iOS 27.2 sim with E-ink on and `sample-table-wide.epub`. Whether the reporter has E-ink on is NOT confirmed.

- WebKit DOES blend `<g style="mix-blend-mode">` across the iframe on a plain chapter. It stops once anything inside is composited: `overflow: auto` (our own `.scroll-wrapper` and `math`), `position: fixed`, `will-change`. It stays broken after that element is removed, so test each trigger from a fresh launch.
- B&W e-ink is an opaque white fill + `difference`, so a dropped blend = solid white box. Fixed by #9123 (merged 2026-12-20, c6cd6f7d2): WebKit gets `#808080`, `normal`, 0.4.
- Same fault, NOT fixed: highlight opacity set to 100% hides text under the color on iOS in such chapters.
- Also left: the footnote popup takes blend and opacity from the global e-ink setting but color from the book's, so they mismatch with "Apply to This Book".
- A fix at the source exists: `mix-blend-mode` on the overlay `<svg>` itself blends even when split (checked on iOS), but it needs a second svg in foliate-js's Overlayer, as underlines and bubbles share the one there.

- macOS has it too: on 27.0.1 the system WebKit (a WKWebView on dev-web, window captured with `screencapture -l`) went white on every trigger, light and dark.
- Anything else drawn with `Overlayer.highlight` must take its color from `getAnnotationOverlayColor`: the link-target flash kept a fixed gray, which `difference` at opacity 1 turned into gray on gray.

**How to apply:** Playwright's WebKit does NOT reproduce the split, so a pass there proves nothing; use a WKWebView or the iOS simulator. When scoring screenshots, check that the heading and page number are still there: a blank page scores the same as a whited-out highlight.

Related: [[overlayer-blend-mode-follows-page-not-theme-5790]], [[eink-highlight-difference-mask-5667]].
