---
name: dev-web-iphone-safe-area-override
description: "Force iPhone safe-area insets (Dynamic Island 59 / home indicator 34) on dev-web in Playwright: fake display-mode standalone + override the --safe-area-inset-* CSS vars"
metadata:
  node_type: memory
  type: reference
  originSessionId: 88bde92b-34cc-42ba-b6d3-005427a09233
  modified: 2026-11-28T10:38:32.680Z
---

On web, `useSafeAreaInsets` reads insets only when `appService.hasSafeAreaInset`, which is `isPWA()` = `matchMedia('(display-mode: standalone)')`. Headless Chromium has no env() insets, so in `page.addInitScript`:

- wrap `window.matchMedia` to return `{matches: true, ...}` for `display-mode: standalone`;
- append `<style>:root{--safe-area-inset-top:59px!important;--safe-area-inset-bottom:34px!important}</style>` (at DOMContentLoaded if `document.head` is null);
- after the reader opens, `window.dispatchEvent(new Event('focus'))` so the hook re-reads.

Viewport 393x852 dsf 3 gives phone sizing (`useResponsiveSize` x1.25: popupPadding 12.5, toolbar 55 thick, 368 long). Vertical fixture: `src/__tests__/fixtures/data/sample-vertical-rl.epub`. Temp spec + config on port 3007 as in [[rsvp-playwright-dev-web-recipe]].

Used 2026-11-28 for #8021 (vertical selection toolbar under the Dynamic Island, reporter on 0.12.20): main puts the toolbar at y=71.5 (59+12.5). Cause was v0.12.20's `getPopupBounds` returning the bare cell rect off iPhone Duo; fixed by #7547 (5a758b795), shipped in 0.12.26.
