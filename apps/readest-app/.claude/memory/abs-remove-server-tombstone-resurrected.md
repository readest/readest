---
name: abs-remove-server-tombstone-resurrected
description: "Remove Server left one ABS book un-tombstoned (seen once, 2026-12-19, iOS); removeAbsServerBooks sets deletedAt without bumping updatedAt. UNCONFIRMED, unfiled"
metadata:
  type: project
---

Seen once on 2026-12-19, on the iPhone XS Max during the #9002 check. Removing server B tombstoned every one of its books at 18:35:59 except one: the "Narrated Stripped" audiobook stub (hash 6eaff902…). That stub still had deletedAt null and updatedAt 18:35:35, a time before the tombstones.

Suspect: `removeAbsServerBooks` (src/services/audiobookshelf/librarySync.ts) sets `deletedAt` and leaves `updatedAt` unchanged. A cloud pull, or an in-flight ABS sync, writing the 18:35:35 copy could therefore undo the tombstone. Not reproduced, not filed. The book was left in the owner's library.

**How to apply:** if an ABS book outlives Remove Server, first check whether the tombstone bumps `updatedAt`, and whether a sync was running at the time of the removal.
