---
name: ink-trailing-space-crash-webkit-message-8027
description: "iOS/macOS crash screen 'undefined is not an object (evaluating [a,s,l])' while drawing = #8027 pen-after-trailing-space crash, fixed by #8029"
metadata:
  node_type: memory
  type: project
  originSessionId: d54465b6-f58f-4672-8440-9a5a4d9a3314
  modified: 2026-12-05T16:18:02.517Z
---

A pen stroke just after a paragraph that ends in a space gets non-finite points, then
`traceOutline` destructures `discs[n - 1]` of an empty array. Chromium shows
"undefined is not iterable"; WebKit (iPad/Mac app) shows
`undefined is not an object (evaluating '[a,s,l]')` with frames `C9 <- C7 <- anonymous`
(traceOutline <- renderStrokes <- canvas render). JSC prints that same text for any
3-element destructuring of undefined, so match on the drawing context, not the text alone.

Fixed by #8029 (0ddc56b61, merged 2026-11-28), after v0.12.26, so 0.12.26 and earlier still crash.
`pnpm test:browser:webkit src/__tests__/app/reader/utils/inkAnchoring.browser.test.ts`
passes on main and fails 5/6 with the v0.12.26 inkAnchoring.ts (checked 2026-12-06).

The crash page (`src/app/error.tsx`) prints only the top 3 stack frames, so the innermost frame is first.

First seen this way in an iPad support email on 2026-12-05. See [[handwriting-ink-6674]].
