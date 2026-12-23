---
name: paginator-scroll-fixes
description: "Aggregator index for resolved/stable paginator, page-turn, TOC, FXL/PDF, and scroll-mode memories"
metadata: 
  node_type: memory
  type: reference
  originSessionId: bd78030b-1892-4a7c-8c99-79084f0310bc
  modified: 2026-08-16T09:36:59.539Z
---

Moved from MEMORY.md to keep the index small. One line per memory; open the linked file for detail.

- Reading ruler: [line-aware](reading-ruler-line-aware.md); #4865 vertical-rl; [#5491 resize anchor](reading-ruler-resize-anchor-5491.md) MERGED #5519; DOM Range anchor, reflow vs turn = anchor visibility
- [#555 slide/curl turns](page-turn-styles-viewtransitions-555.md) · [captured turn swipe gates](captured-turn-instant-highlight-scrolllock.md)
- [captured turn void promise](captured-turn-void-promise-autoturn-revert.md) MERGED #5159; wrappers of view.next must return it
- [layered vertical-swipe random turn](layered-snap-vertical-swipe-random-turn.md) MERGED #5185
- [system selection menu one-off](android-system-selection-menu-one-off.md) likely false positive
- TOC: [expand+autoscroll](toc-expand-and-autoscroll.md); [current row](toc-current-position-row.md); [#4439 clip](toc-table-heading-clip-4439.md); [#4352 booknote](booknote-view-autoscroll-4352.md)
- Paginated bg: [swipe flash](paginator-swipe-bg-flash.md); [#4399 texture](paginated-texture-occlusion-4399.md); [#4394 gutter](paginator-gutter-bleed-asymmetry-4394.md); [#4785 reflow](pageturn-bg-replace-reflow-4785.md)
- [Inline-block column overflow](inline-block-column-overflow.md) `#demoteUnfragmentableBoxes`
- FXL/PDF: [#4683 scroll reset](fixed-layout-paginated-scroll-reset-4683.md); [#4587 spread seam](pdf-spread-canvas-seam-4587.md); #4857 spine seam; [#4984 auto-spread](fxl-portrait-autospread-offcenter-4984.md)
- Scrolled: [#4727 wheel](pdf-scroll-mode-wheel-double-4727.md); [#4436 header center](scrolled-header-title-center-4436.md); [Duokan cover](duokan-fullscreen-cover-scroll.md)
- [#5375 SVG cover stretch](svg-cover-stretch-duokan-5375.md) SUPERSEDED by #5263
- [#5263 Duokan fullscreen cover letterbox](duokan-fullscreen-cover-letterbox-5263.md) ALL MERGED; letterbox + blank cover + unseeded scrollBounds dead swipe; adb gestures deliver NO touchmove
- [#5591 RTL page order for fixed layout](fixed-layout-rtl-spread-5591.md) MERGED #5712 + foliate#75; ViewMenu toggle RIDES writingMode (never a parallel setting); PDF ViewerPreferences R2L auto-detect; Shift+F settings dialog had NO bookKey (ghost '' saves)
- [#5649 FXL text follows the theme](fxl-authored-colors-5649.md) MERGED #5657; FXL docs get ONLY applyFixedlayoutStyles
- [#5663 last page unreachable on iOS 18](ios-last-page-scroll-clamp-5663.md) MERGED #5678 + foliate#73; WebKit clamps final scrollLeft after animated transforms; rAF re-apply fixes; repros 18.5 NOT 26.3
- [Scroll offsets quantize; sub-pixel rendering differs](scroll-offsets-quantize-subpixel-rendering.md) MERGED #5679 + foliate#74; Blink SNAPS composited layers to device px; measure pixels, not getBoundingClientRect
- [Scroll overlap = PDF only](scroll-overlap-fixed-layout-only.md) MERGED #6621
- [#5179 layered-turn toolbar sync](pr-5179-layered-turn-toolbar-sync.md) MERGED


## Moved from the index 2026-12-16
- [#6646 footer slider jitter](progress-slider-jitter-6646.md) MERGED
- [Huge/link-dense sections hang (KJV, #1711)](huge-section-hangs-kjv-1711.md) MERGED
- [#6484 Webtoon zoom seam](webtoon-zoom-seam-6484.md)
- [#7100 PDF blurry on iOS: detail canvas](pdf-detail-canvas-sharp-text-7100.md) MERGED
- [#7397 PDF push seam, Android fractional dpr](pdf-push-detail-seam-7397.md) MERGED #7398; #7987 = same on 0.12.20
- [Scanned PDF strip seams in dark theme](pdf-theme-strip-seams.md) MERGED
- [Duokan bleed band spills into next column](duokan-bleed-follower-rule-column-spill.md) later same-selector rule beat the bleed; MERGED #8513 (e2ca17b21); stylesheet-corpus diff recipe
- [PDF text-layer <br>s stack at the left edge](pdf-text-layer-br-stacking-7563.md) MERGED
- [PDF soft/shifted under a held curl](pdf-curl-stale-native-sheet.md) MERGED #7463 #7469
