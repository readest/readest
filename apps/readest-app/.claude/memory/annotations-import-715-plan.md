---
name: annotations-import-715-plan
description: "#715 import highlights from any app: owner builds text-to-library alignment infra first, then one common import interface; outside contributors only add per-app importers after that"
metadata:
  node_type: memory
  type: project
  originSessionId: 1e31fa6d-8f2c-4de7-aef2-515763e71672
  modified: 2026-12-05T15:41:07.968Z
---

Owner decision (2026-12-05, on the CMU Qatar 17-313 student team's offer to keep working on #715): build the infrastructure first, then open it up.

1. **Alignment infra:** align any text snippet into the library, i.e. find which book and where in it a quoted passage sits, not just within the book already open.
2. **One common import interface** for highlights from any other app, on top of that.
3. Only then do per-app importers become small, separate tasks that contributors can take.

Today the import is per book, inside the reader: `ImportAnnotationsDialog` with providers in `src/services/annotation/providers/` (foliate, mrexpt, readera, readest). See [[annotation-json-export-import-5400]] for the re-anchoring limits (exact substring match, EPUB-only `resolveCFI`).

**Why:** the owner told the team on 11-21 that #715 "requires large refactoring effort on both the data layer and algorithm layer"; the owner wants that core done in-house before taking per-app work.

**How to apply:** don't hand #715, or a one-off importer for a single app, to an outside contributor before steps 1 and 2 land. Point offers of help at the per-app importer stage. The 17-313 team (#925 RTL UI, PRs #8144 #8291 #8292 #8308 #8325) asked to continue; they were offered the importers once the interface exists, and #8334 in the meantime.
