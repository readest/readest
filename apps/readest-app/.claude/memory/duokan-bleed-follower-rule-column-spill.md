---
name: duokan-bleed-follower-rule-column-spill
description: "Duokan bleed band spilled into the next column: a later same-selector rule (width 116%, margin -8%, all !important) beat readest's duokan-bleed geometry; fixed by repeating the side geometry in later rules. Plus the stylesheet-corpus diff recipe."
metadata:
  node_type: memory
  type: project
  originSessionId: f01adde6-7fef-4e65-8e8f-1aff9862a982
  modified: 2026-12-08T11:07:58.771Z
---

Reported 2026-12-08 by the owner on web (book 清穿日常, a BookCrafter/Duokan EPUB at
`~/Documents/books/清穿日常 (多木木多) …epub`). Each chapter opens with
`div.chapter-image-frame.duokan-full-bleed`: one rule says
`duokan-bleed: lefttopright`, the next rule for the same selector says
`width: 116% !important; margin-top: -4%; margin-left/right: -8% !important`.
Same specificity, both `!important`, later wins → readest's bleed rewrite in
`transformStylesheet` (`margin: -var(--page-margin-*)`, `width: --full-width`)
lost, the band hung ~23-30px past its page tile, and a strip of it painted down
the left edge of the next page.

Not a regression of #6221/#6252 (image clamp in foliate `setImageSize`: it clamps
the `<img>` to its parent, and here the parent div is the overflowing box) nor of
#5729 (only zeroes negative margins on rules that paint a background). The bleed
code path was unchanged since April (a43845b4c); this book never rendered right.

**Fix** (worktree `readest-fix-duokan-bleed-image-column`, branch
`fix/duokan-bleed-image-column`, PR #8513 merged 2026-12-08 as e2ca17b21, worktree removed): in the bleed pass,
remember each bleed selector's left/right margins + width trio and append them
to every LATER rule with the same (whitespace-normalized) selector. Top/bottom
are deliberately not repeated: repeating top moved the band under the running
header on phones (book's -4% looked better), and vertical bleed can't reach
another column ("change only what the trigger needs").

CodeRabbit round 1 (fixed in 74ef94dcd): the repeated sides need a leading `;`
(a follower like `.band { color: red }` lost its last declaration); a `@` or `}`
in the captured selector marks an at-rule boundary, so the map is cleared there
(a bleed under `@media print` reached a screen rule); the key is `selector.trim()`
with no whitespace collapsing (quoted attribute values). A follower only picks up
the sides when it shares the bleed's exact selector text and scope.

**Proof it's narrow: stylesheet corpus diff.** Unzip every `.css` from
`~/Documents/books/**/*.epub` (632 unique sheets / 267 books), write a temp
vitest file importing `transformStylesheet` from `@/utils/style` and from a temp
copy of main's `style.ts` (`git show "$(git merge-base HEAD origin/main)":apps/readest-app/src/utils/style.ts > src/utils/style-main-tmp.ts`, run in `apps/readest-app`; not `HEAD`, which already has the change once it is committed),
compare outputs split on `}` with whitespace normalized, over 2 widths × vertical
on/off. Result: 2528 transforms, only this book's follower rule changed. Delete
both temp files after. Reusable for any `transformStylesheet` change.

Repro driver: Playwright script importing the EPUB into dev-web and calling
`view.goTo(idx)` then measuring the frame vs `root.style.width` (tile). The
section's iframe can be reached via `doc.defaultView.frameElement`; reader
settings open with `Shift+F` (header has no "Font & Layout" button anymore).

Related: [[css-fixed-attachment-negative-margin-5711]], [[paginator-gutter-bleed-asymmetry-4394]].
