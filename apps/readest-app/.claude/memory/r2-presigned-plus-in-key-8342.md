---
name: r2-presigned-plus-in-key-8342
description: Cloud upload of any book whose title has '+' failed with R2 403 SignatureDoesNotMatch; aws4fetch signs '+' as a space (#8342, MERGED #8343 1348ffdf3, deploy pending)
metadata:
  type: project
---

#8342 (filed 2026-12-05; MERGED #8343 as 1348ffdf3 on 2026-12-05; server-side, reaches users on the next web deploy): a `+`
in the book title puts a raw `+` into the cloud key
`Readest/Books/<hash>/<makeSafeFilename(title)>.epub`. `src/utils/r2.ts` built every
R2 URL from the raw key; aws4fetch (`service: 's3'`) canonicalizes `+` as a space, the
URL keeps `+`, and R2 answers `403 SignatureDoesNotMatch`. Every platform, any source
(the report said "OPDS on iOS" but neither matters).

**Why:** the report looked like a long-CJK-filename or OPDS issue; the `+` was the
only thing the two books shared that a working title lacked.

**How to apply:** #8343 sends `+` as `%2B` in every R2 object URL (`objectUrl` in
r2.ts). Only `+`: full per-segment encoding would also change keys holding a literal
`%` (allowed in titles before #3109), so it was not taken. A failed PUT also leaves its
`files` quota row behind (per the code, unfixed). Repro script, the reporter's EPUBs
and the live-R2 scripts are in `~/Documents/books/issues/8342/`. Related:
[[upload-without-books-sync-orphan-files]].
