---
name: wordlens-scrolled-webkit-test-fails-on-macos
description: wordlens-scrolled-position.browser.test.ts fails in local macOS WebKit on main (first line moves 15px when hints are removed) but passes in Linux CI; UNFIXED, unfiled as of 2026-12-08
metadata:
  type: project
---

Found 2026-12-08 while verifying #8508 (#8494). `pnpm test:browser:webkit` on this Mac (Playwright webkit-2287) fails one test on main, every run, alone or in the suite: "Word Lens hints in a scrolled 'horizontal' strip > drawn or removed after the reader scrolls, keep the first line in view in place": `first line moved when hints were removed: expected 15 to be less than 2`. CI's WebKit job (Linux) passes it, so CI never catches it.

**Why:** the WebKit config exists for the macOS/iOS engine; a mac-only failure may be a real reading-position jump on macOS/iOS from #8284 / #8306, or Linux vs mac WebKit layout drift. Not investigated.

**How to apply:** don't treat it as a baseline when running the WebKit config locally (acceptance: a test failing on main is a bug to fix in its own PR). It was raised with the owner; check whether it has been filed or fixed before acting.
