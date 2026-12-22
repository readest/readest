---
name: opds-catalog-removal-reappears
description: "A catalog removed in the OPDS manager came back in settings.json within a minute, twice on iOS (2026-12-18); cause not found, UNFIXED, unfiled"
metadata:
  node_type: memory
  type: project
  originSessionId: aad47676-94f4-4c29-a0cc-1fbf7c574fed
  modified: 2026-12-18T08:32:05.586Z
---

On 2026-12-18, on the owner's iPhone XS Max (iOS 18.7.12, signed in with cloud sync, PR #8901 builds), I removed the "BookOrbit 8870 test" catalog with the catalog's overflow menu → Remove. It vanished from the UI. When I pulled `settings.json` 20–60 s later (app terminated), the catalog was back in `opdsCatalogs` with no `deletedAt`. It happened on both tries. Both times I removed it by editing the file, and a relaunch didn't bring it back.

`handleRemoveCatalog` (CatalogManager.tsx) tombstones the entry in memory, and `saveCustomOPDSCatalogs` filters tombstones out of `settings.opdsCatalogs` (by mutating the settings object), then calls `saveSettings` without awaiting it. Something wrote the catalog back afterwards. Suspects, none verified: a settings save from a stale settings object, or a replica pull that ran before `publishOpdsDelete` reached the server.

**Why:** #8870's session passed it to the owner as an unconfirmed observation. Nothing has been filed.

**How to apply:** if a user reports a removed OPDS catalog coming back, reproduce it on a signed-in device and watch which writer re-adds it. Don't treat a UI-only check as proof that a removal persisted.
