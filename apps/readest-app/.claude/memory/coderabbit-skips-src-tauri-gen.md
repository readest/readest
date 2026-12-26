---
name: coderabbit-skips-src-tauri-gen
description: "CodeRabbit's path filter excludes src-tauri/gen/, so a PR touching only gen/apple or gen/android never gets a CodeRabbit pass and pr-status.py never prints READY; chrox OKs merging on green CI with that noted"
metadata:
  node_type: memory
  type: feedback
  originSessionId: 50ef6d3f-95a9-4ffc-bc89-64278055df1d
  modified: 2026-12-02T11:59:39.820Z
---

CodeRabbit finishes as "skipped: Path filters excluded N files" on every head of a PR whose changed files are all under `apps/readest-app/src-tauri/gen/` (e.g. the iOS widget `ReadingWidgetViews.swift`). There is no `.coderabbit.yaml` in the repo, so the filter lives in CodeRabbit's settings. `@coderabbitai review` doesn't change it. `pr-status.py` then reports ACTION forever.

**Why:** On #8199 (2026-12-02), asked whether to merge with CodeRabbit not run, chrox chose "Merge when CI green".

**How to apply:** for a gen-only PR, run the `code-review` pass at high as the stand-in. Once CI is green and no thread is open, merge, and list "CodeRabbit: not run, path filter excludes src-tauri/gen" under Not run in the merge comment. Don't wait for READY, and don't ping CodeRabbit repeatedly.

Related: [[feedback-pr-review-trust-policy]], [[ios-widget-sim-harness-recipe]].
