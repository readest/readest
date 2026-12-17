---
name: dev-web-same-book-two-views-recipe
description: "How to open one book in two reader views on dev-web with Playwright (non-primary view), and what doesn't work"
metadata:
  node_type: memory
  type: reference
  originSessionId: a7dbe7e9-4cec-4000-8c95-dce59a6ff110
  modified: 2026-12-05T11:06:18.318Z
---

To get a second, non-primary view of the same book on dev-web, use the in-app route: Sidebar → `[aria-label="Book Menu"]` → click "Parallel Read" (it expands on click, not on hover) → click the same book's title in `.book-menu`. `openParallelView` then calls `appendBook(id, sideBarBookId != id, …)`, so the second view has `isPrimary: false`.

`page.goto('/reader?ids=H,H')` does not work: the full reload drops the in-memory library and the reader throws "Book not found".

Per view, target `.foliate-viewer`, `.header-bar` and `foliate-view` with `.nth(i)` (0 = primary). Count hidden or changed elements per view through `foliate-view.renderer.getContents()`.

Used on 2026-12-05 to reproduce #8329: per-book settings that reload the book (Allow JavaScript, Remove Blank Lines) are lost when changed in the second view. Related: [[verify-reader-chrome-needs-e2e]].
