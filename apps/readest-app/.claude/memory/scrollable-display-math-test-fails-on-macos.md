---
name: scrollable-display-math-test-fails-on-macos
description: "Two scrollable-display-math browser tests fail on main on macOS (Chromium) and pass in CI on Linux; UNFIXED, not filed"
metadata:
  node_type: memory
  type: project
  originSessionId: 535e148c-3683-429f-83e8-02effe936a61
  modified: 2026-12-09T16:49:46.960Z
---

On 2026-12-10, at main 58ac9bc2e, `src/__tests__/utils/scrollable-display-math.browser.test.ts` (added in #8430, 2be4eaca2) fails 2 of 4 tests in `pnpm test:browser` on this Mac: "scrolls an equation that fit at load but overflows after a relayout" and "leaves an equation that fits to the page turn", both on `fits at load: expected MathMLElement{} to be null` (line 123). It fails the same when run alone, in both the main checkout and a fresh worktree. CI on Linux passes it. The likely cause is the MEDIUM equation's width depending on the platform's math font, so it already overflows at load on macOS.

**Why:** the acceptance rules say a test that fails on main is a bug to fix in its own PR, and "fails the same on main" is not a baseline. #8565's PR body listed it as a known failure.

**How to apply:** fix it in its own PR, for example by sizing the fixture so it doesn't depend on font metrics; or file it. Compare [[wordlens-scrolled-webkit-test-fails-on-macos]], another macOS-only browser-test failure.
