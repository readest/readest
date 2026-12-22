---
name: block-images-classed-inline-glyph-8807
description: "#8807: since v0.12.26 (#7437), block or floated illustrations beside a text <span> get has-text-siblings and shrink to 1em; FIXED #8809 (4360b96b7), unreleased"
metadata:
  type: project
---

#8807 (filed 2026-12-16, from Reddit plus a book sent by email): `applyImageStyle` in `src/utils/style.ts` tags an image `has-text-siblings`, and `img.has-text-siblings { height: 1em }` sizes it like a glyph. #7437 (df09eff59, first shipped in v0.12.26) made `hasInlineTextSibling` count text inside a sibling `<span>`/`<em>`/…, not only bare text nodes. calibre books that end a paragraph with `<span>text</span><img class="calibreN">`, where `.calibreN` is `display: block` (and sometimes `float`), now draw the picture about 19px tall. In the reporter's book, 31 of 102 images were affected, all `display: block`.

**Why:** the classifier never reads the image's own computed `display`/`float`; a block or floated image is never on the text's line. Fixed in #8809, merged 2026-12-16 as 4360b96b7 and not yet in a release: `applyImageStyle` skips the class when the image's own computed display isn't inline-level or it floats; read float with `getPropertyValue('float')`, because happy-dom leaves `cssFloat` empty. Left out: `hasTextOnLine` (alone-on-line) also ignores the image's display. Under Use Book Layout, a block picture after a text span that the book sizes with a type selector still gets reset to its natural size. Paginated WebKit draws this book's page-3 float about 300px below the three lines it pushes aside. A plain CSS-columns page doesn't reproduce that, so the cause is unknown.

**How to apply:** a fix must cover block images and floats together, and keep the #7437 glyph/gaiji/ruby cases and #7039 (percent-sized title images) passing. Repro and survey scripts plus the EPUB are in `~/Documents/books/issues/8807/`. The inline-image label has a long history of size regressions (#1251, #1340, #1507, #1518); check them before changing the 1em clamp. Related: [[css-style-fixes]].
