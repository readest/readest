---
name: foliate-js-tests-headless-recipe
description: foliate-js has no test runner or test CI; run tests/tests.html in headless Chromium and read failed console.assert calls; eslint needs a borrowed node_modules; fork CI waits for approval
metadata:
  node_type: memory
  type: reference
  originSessionId: 2ba9369d-42aa-479a-8cb4-4efa7c16f912
  modified: 2026-12-22T02:27:37.040Z
---

foliate-js (`packages/foliate-js`, repo readest/foliate-js) tests are ES modules (`tests/tests.js` imports `epubcfi-tests.js` and `footnote-tests.js`) that report only through `console.assert`. Nothing runs them: its CI is ESLint alone. Used on foliate-js#276, 2026-12-20.

**Run them:** serve the foliate-js root over HTTP, load `/tests/tests.html` with readest-app's Playwright (`import { chromium } from 'playwright'`, so put the script inside `apps/readest-app/` and delete it afterwards), register listeners for console messages of type `assert` and for `pageerror` BEFORE `page.goto` (the CFI tests assert during the first module load), then wait for `networkidle` plus about 4 s. No assert messages alone is NOT a pass: with `footnote-tests.js` returning 404 there are 0 asserts and no `pageerror` (checked 2026-12-23). So finish with `await page.evaluate(() => import('/tests/tests.js').then(() => 'completed'))`: it resolves only when every test module loaded and ran, and rejects on a missing or throwing one. To show a test fails without a change, copy the tree, swap in `git show origin/main:footnotes.js`, and rerun.

**ESLint:** foliate-js has no `node_modules`, and its `eslint.config.js` imports `@eslint/js` and `globals` relative to itself. `npm i eslint@9 @eslint/js@9 globals@15` in a scratch dir, symlink that `node_modules` into the checkout (it is git-ignored), run `./node_modules/.bin/eslint <files>`, then remove the link.

**Worktree:** `git -C packages/foliate-js worktree add <scratch> <branch>` works. Remove it and the fetched branch afterwards, so the main checkout's submodule stays as it was.

**Pinning a new foliate-js commit in a readest worktree:** the worktree's submodule `origin` is the main checkout's `.git/modules/packages/foliate-js`, which shares only its branches, so `git fetch origin` there never brings a new main commit. Use `git fetch https://github.com/readest/foliate-js.git main`, check out the sha, then `git add packages/foliate-js`.

**Actions stopped running (seen 2026-12-22):** no ESLint run in readest/foliate-js since 2026-12-20 17:19 UTC, neither for PRs nor for pushes to main, though Actions is enabled and the workflow is active. The workflow has no `workflow_dispatch`. #285 merged on a local ESLint run, with the gap stated in its merge comment. Check `gh api "repos/readest/foliate-js/actions/runs?per_page=3"` before waiting on checks.

**Fork CI:** a first-time contributor's push gets an ESLint run in `action_required`, and `gh pr checks` says "no checks reported". Find it with `gh api "repos/readest/foliate-js/actions/runs?head_sha=<sha>"` and approve it with `gh api -X POST repos/readest/foliate-js/actions/runs/<id>/approve`, after reading the whole diff. Related: [[feedback-pr-review-no-posting-offer]].
