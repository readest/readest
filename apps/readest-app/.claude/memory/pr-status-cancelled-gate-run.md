---
name: pr-status-cancelled-gate-run
description: "Editing a PR body cancels the running PR gate; pr-status.py then reports that cancelled run as red until it's re-run"
metadata:
  node_type: memory
  type: reference
  originSessionId: 33c7eaac-8a0d-49f3-9783-ae5560229472
  modified: 2026-12-03T13:38:43.897Z
---

`gh pr edit --body-file` fires the PR gate again, and concurrency cancels the gate run already going on that head. `pr-status.py --wait` then exits ACTION with `red: PR gate (cancelled)` even after the newer gate run on the same sha succeeds. Seen on #8266 (2026-12-03).

**How to apply:** check `gh run list --branch <ref> --workflow "PR gate"`. If a newer run on the same head succeeded, `gh run rerun <cancelled id>` once, then wait again. Better still, finish PR-body edits before pushing, or before the gate starts. Related: [[feedback-pr-watch-fix-conflicts]].
