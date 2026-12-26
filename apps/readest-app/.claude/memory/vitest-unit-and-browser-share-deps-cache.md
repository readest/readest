---
name: vitest-unit-and-browser-share-deps-cache
description: "Don't start `pnpm test` and `pnpm test:browser` at the same time in one checkout: they share node_modules/.vite/vitest and modules go missing mid-run"
metadata:
  type: reference
---

Running the unit suite (`pnpm test --run`) and a browser suite (`pnpm test:browser`) at once in the same checkout gave 259 unit failures ("Cannot find module …/node_modules/.vite/vitest/<hash>/deps/zod.js", "Cannot access '__vite_ssr_import_6__' before initialization") and "Failed to connect to the browser session" in the browser run. The unit suite alone on the same tree right after: 20552 passed. Seen 2026-12-21 in a review worktree.

The two use one Vite deps cache directory, and one run appears to rebuild it under the other (inferred from the missing paths, not traced).

**How to apply:** run them one after the other, or in separate worktrees. Chromium and WebKit browser suites side by side were fine (three runs). Related: [[feedback-pnpm-test-file-filter]], [[build-ci-recipes]].
