---
name: pdf-scroll-mode-trackpad-pinch-first-event-only
description: UNFIXED - scroll-mode PDF trackpad pinch (ctrl+wheel) zooms only on its first event or two; foliate makes page iframes inert on any wheel, including a pinch
metadata:
  type: project
---

Found on 2026-12-07 while verifying #8416 (merged as daf956bc9, which makes the PDF wheel pinch match Preview: `exp(-deltaY/100)`, capped at 10 per event, rounded commit).

In scroll mode (Shift+J), a macOS trackpad pinch on a PDF zooms 1-3% and then stops. In the macOS dev app, 20 synthetic magnify events delivered 1-2 ctrl+wheel messages, on main as with #8416. Paginated mode gets all 20.

Cause, in foliate `fixed-layout.js`: the scroll-page iframe's `wheel` listener calls `#setScrollIframeInteraction(false)` on every wheel. That clears the inline `pointer-events`, so `:host([flow="scrolled"]) .scroll-page iframe { pointer-events: none }` applies again. Only `#handleScrollEvent`'s 150 ms settle restores it, or `pinchEnd(false)`/a commit re-render. A pinch doesn't scroll, so the rest of the gesture hits the host, and nothing forwards ctrl+wheel from there.

Likely fix: skip the inert toggle when `e.ctrlKey`. That keeps the owner's "iframes interactive when idle, inert only during active scroll" design from [[scrolled-pdf-pinch-zoom-4817]]. It needs a foliate-js PR and then a submodule bump in readest.

**Status:** reported to the owner, who hasn't yet said whether to open the foliate PR or file an issue. Not verified with a physical trackpad.

Related: [[macos-synthetic-trackpad-pinch-recipe]]
