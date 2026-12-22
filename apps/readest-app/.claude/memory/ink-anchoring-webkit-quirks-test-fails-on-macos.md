---
name: ink-anchoring-webkit-quirks-test-fails-on-macos
description: "inkAnchoring.browser.test.ts quirks-mode circle test (#8982) fails in local macOS WebKit on main every run ('w94 ' vs 'w94'); UNFIXED, unfiled as of 2026-12-20"
metadata:
  type: project
---

Found 2026-12-20 while reviewing foliate-js#277, on readest origin/main with foliate b208e96. `vitest run --config vitest.browser.webkit.config.mts src/__tests__/app/reader/utils/inkAnchoring.browser.test.ts` fails 1 of 11 on this Mac, every run, alone or in the suite: "a section in quirks mode, its frame wider than its root (#8982) > binds a circle around a word on the second page to that word": `expected 'w94 ' to be 'w94'` (a trailing space in the marked text). The test doesn't load the paginator. Linux CI not checked.

**Why:** acceptance says a test failing on main is a bug to fix in its own PR; the trailing space may be a real macOS/iOS anchoring slip.

**How to apply:** don't count it against an unrelated PR, and don't call it a baseline either; check whether it has been filed or fixed. Same kind: [[wordlens-scrolled-webkit-test-fails-on-macos]], [[scrollable-display-math-test-fails-on-macos]].

CI (Linux WebKit) passes it: seen on readest#9156, 2026-12-21. So it fails on macOS only.
