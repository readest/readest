---
name: ios-sim-main-thread-probes
description: "Two iOS-sim Safari probes: does a touch scroll wait for JS (block the main thread, raw-drag, screenshot), and what a store write costs (time to a MessageChannel message, never setTimeout)"
metadata:
  type: reference
---

Both run in Safari on the iOS simulator against dev-web, through iwdp + the eval script ([[ios-sim-webview-drive-via-iwdp]]), with the raw-drag driver ([[ios-sim-tap-driver-source]]). Used for #8490 (PR #8510) and #8489 (PR #8512).

**Does scrolling wait for the page's JavaScript?** Reset the scroller. Then, by eval, schedule a busy loop that blocks the main thread from T to T+3000 ms. Send `rawdrag 201 650 201 300 0.5 0.2` at T+500 and screenshot (`simctl io <udid> screenshot`) at T+2300. If the shelf has already moved, iOS scrolled natively; if it moves only after T+3000 (with ~100 scroll events replayed), a non-passive touch listener is holding the scroll. Calibrate with a plain page, then add `window.addEventListener('touchmove', f, {passive: false})`: the plain page scrolls mid-block, the listener page doesn't. dnd-kit's TouchSensor adds exactly such a window listener for as long as its DndContext is mounted.

**What does one store write cost?** Expose the zustand stores with an uncommitted `window.__x = useStore` line (in the store files, outside the patch you're A/B-ing, so you can revert and re-apply the patch under one dev server). For each write: `t = performance.now(); write(); await` a `MessageChannel` message, then `performance.now() - t`. Don't await `setTimeout(0)`: Safari clamps nested timers, and the clamp, ~7.7 ms per await on the sim, buried the difference. A MessageChannel wait costs 0.1 ms, and still runs after the microtask in which React flushes a `useSyncExternalStore` update, so the render is included. Always measure an empty write as a baseline. For a transfer, add it, then set it straight to `in_progress` before ticking: the transfer manager only starts `pending` ones, so nothing really uploads. Remove it afterwards.
