---
name: dev-web-instant-draw-playwright-recipe
description: "Make a real drawing (margin note) on dev-web with headless Playwright mouse strokes, and capture the Export Annotations download; used for the Notebook/drawings export (2026-12-30)"
metadata:
  node_type: memory
  type: reference
  originSessionId: 2c9b2312-bbe5-4aeb-bb30-2fc9b7d863fe
  modified: 2026-12-30T04:07:22.222Z
---

Used 2026-12-30 to check Export Annotations with drawings and a Notebook page on dev-web when the Chrome extension was not connected.

- dev-web's library has six sample books (Meditations first); click the first cover at about (87, 150) to open it. TOC entry `THE FIRST BOOK` gives text pages.
- The header hides: `mouse.move(700, 8)`, wait, then click `getByRole('button', { name: 'Instant Draw' | 'Notebook' | 'Toggle Sidebar' })` with `force: true` (a hover strip intercepts otherwise). Book Menu sits in the sidebar header.
- **Only margin notes (reflowable) and fixed-layout page ink get a picture** (`inkPreviewOf`); marks on text don't. At a 1100x860 viewport with the sidebar hidden, the ~36 px gap between the two columns counts as a margin: short `mouse.down/move/up` strokes there become margin notes, shrunk to one line beside the text. Each stroke saved as its own drawing. Finish with the `Done` button.
- Notebook page: click into the editor and `keyboard.type`; it auto-continues `- ` lists, so typed bullets come out as `- - item`.
- Export on web is a download: `Promise.all([page.waitForEvent('download'), click Export])`, then `download.saveAs`. The dialog has no `role=dialog`; query `img[src^="data:image/svg"]` page-wide.
- Playwright may ask for a newer headless shell than is installed; pass `executablePath` of an installed `~/Library/Caches/ms-playwright/chromium_headless_shell-*/…/chrome-headless-shell`.

Setting `data-eink`/`dir` on `<html>` only flips the CSS rules, not the e-ink theme or a real RTL UI language; say so when reporting. Related: [[rsvp-playwright-dev-web-recipe]], [[handwriting-ink-6674]].
