# Patches to upstream code

`scripts/vendor.sh` fetches each tree at the pinned version into `vendor/` and applies
`<tree>.diff`. Only these patches are committed. To change one, edit `vendor/`, then run
`scripts/vendor.sh diff`.

## blitz.diff (DioxusLabs/blitz f9d0e8c76, 0.3.0-beta.4)

- `blitz-dom` mutator: an element whose children are all dropped at once is laid out and painted
  again. `textContent = ''`, which is how React clears a text, left the old text on screen.
- `Cargo.toml`: the workspace cut to the six packages Lite builds (`blitz-dom`, `blitz-html`,
  `blitz-paint`, `blitz-traits`, `stylo_taffy`, `debug_timer`).
- `<input placeholder>` is laid out and painted (`blitz-dom` layout/construct, damage, node/text;
  `blitz-paint` render): a second text editor holds the placeholder, drawn while the input is
  empty in the colour and opacity of the page's `::placeholder` rules (`blitz-dom` document
  `placeholder_style`, read when painted), or at half alpha when none applies. Readest's
  search box showed nothing without it, and its e-ink mode makes placeholders solid ink. A
  `placeholder` set again rebuilds the input's box (`blitz-dom` mutator), so its new text is
  drawn: the library's search box kept "Search Books..." once it read "Search in 3 books...".
  As in Chromium, the placeholder is laid out in its `::placeholder` font and line height
  (Readest's `placeholder:text-sm` fields), a single-line input's on its value's baseline and a
  textarea's from the top of its content box (with stylo.diff for the line height).
- `blitz-dom` node/serialize: `currentColor` in inline SVG is serialized as `rgba()`, so SVG
  icons take their CSS colour instead of black.
- `blitz-paint` render/box_shadow: fully transparent inset shadows are skipped. daisyUI's
  depth-0 buttons have one, and drawing it as a hole erased the button's background.
- `blitz-dom` layout/paint_tree, `blitz-paint` render: a static box that clips its contents
  (`overflow` other than visible, `contain: paint`) no longer paints its positioned
  descendants itself. They paint at the positioned level of the nearest positioned ancestor,
  in tree order (CSS 2.1 Appendix E), clipped to the padding boxes of the clipping boxes they
  were lifted past (`lifted_clip_rect`). foliate-js's section views (`position: relative` in a
  static `overflow: hidden` container) were painted under its positioned white background.
- Columns on the root element (`blitz-dom` layout/columns, document, node, resolve, tree;
  `blitz-paint` render): CSS multi-column with a definite height, as foliate-js's paginator
  styles a section. The content is laid out once as one column; after layout it is cut into
  column slices at line boundaries, and paint, element rects, `scrollWidth`/`scrollHeight`
  and hit testing map between that flow and the columns. Turning a page lays out nothing.
  Whether a line fits is measured at its unrounded position, as Chromium breaks; the cut is
  where it is painted. break-* properties are not honoured (Stylo parses them only for Gecko).
- `blitz-paint` render: clip rectangles (columns, lifted boxes) are in the painter's clip
  space, without its initial offset; in an iframe they were off by the iframe's position.
- `blitz-dom` node: `clip-path` clips hit testing (`inset()`, `polygon()` and reference
  boxes; other shapes do not yet). Readest clips full-page overlays down with `inset()`, so
  every tap on the page hit its top-inset strip.
- `blitz-dom` events/pointer: a finger or pen tap fires `mousedown` and `mouseup` before its
  `click`, as browsers' compatibility mouse events. Readest times a long hold from
  `mousedown`; without it every tap read as a hold.
- `blitz-dom` layout/inline/build, node/text, document: each inline layout records the byte
  range of its text that every text node became (`TextLayout::text_nodes`), and
  `BaseDocument::text_rects` gives the per-line boxes of part of a text node (DOM offsets
  mapped across collapsed white space, boxes from glyph-run clusters as element boxes are, in
  the root's columns): CSSOM View's Range rects, which foliate-js uses for the visible range,
  highlights and popups.
- `blitz-dom` node/svg, `blitz-paint` render: an SVG without a `viewBox` is not stretched (a
  user unit is a CSS px, scaled only by the device scale, as in browsers); usvg sizes such a
  tree to its content, and stretching that over the box moved every shape. foliate-js's
  Overlayer draws highlights in a CSS-sized `<svg>` with no viewBox.
- `blitz-dom` node/serialize: inside an inline SVG, an element's computed opacity and
  mix-blend-mode are written for usvg (the root's are painted as CSS; the blend mode joins
  the `style` attribute, the only place usvg reads it). Inline styles set by script are not
  attributes, and usvg can't read `var()`: Readest's highlights take both from CSS variables.
- `blitz-html` html_sink: `DocumentHtmlParser::parse_html_into_mutator` parses as HTML
  without sniffing for XHTML, as `DOMParser` does for `text/html` (readest-lite's
  `DOMParser` gives such documents to DOMPurify, which sanitizes every book section).
- `blitz-dom` resolve: a resolve with nothing to do (no dirty or damaged node, no stylesheet,
  device, animation or deferred change) skips style, layout and paint-tree work and only resolves
  the iframes, whatever damage it has yet to hand over. After a resolve the document node's dirty flag is cleared too: the style traversal
  starts below it and the damage pass returns before clearing it, so after any change that
  damaged nothing every later resolve redid all layout. foliate-js reads hundreds of element and
  range rects per page turn, each resolving first; a clean one went from 0.2–0.4 ms to under 10 µs.
- `blitz-html` html_sink: a fragment (`innerHTML`) is parsed under a detached root. html5ever
  appends the fragment's root to the document node, and a change to the document node's child
  list restyled every element once a selector had tested `:first-child` on the root element, as
  daisyUI's `:is(.stack, …) > :first-child` does. foliate-js clears its background layer with
  `innerHTML = ''` three times per page turn; each made the next rect query ~18 ms.
- `blitz-dom` document, mutator: `:has()` is parsed (`layout.css.has-selector.enabled`), and a
  change to an element's attributes, state or child list restyles the `:has()` anchors whose
  search reached it (from Stylo's search-direction and anchor selector flags; coarser than
  Gecko's dependency-based invalidation, never finer). Without the pref a selector list holding
  `:has()` was dropped whole, and Readest's book paragraph rule (`p, blockquote,
  div:not(:has(…))`) with it, so book text had `line-height: normal`.
- `blitz-dom` node, document, util: an inline element's box and a text range's rects span their
  font's content area (ascent above the baseline, descent below, each rounded to a whole pixel),
  as CSSOM View and browsers give, instead of the whole line box. foliate-js finds the visible
  range and places highlights from these rects.
- `blitz-dom` resolve: the root's columns are recomputed after every relayout. They were gated
  on the damage the root keeps, whose relayout bit damage propagation clears once it has dropped
  the layout cache, so after the first layout each section kept stale column cuts: a later
  restyle or viewport change moved the text but not the cuts, cutting lines in two and skipping
  columns.
- `blitz-dom` document, layout/columns: element rects as browsers give them. A scroll
  container's own box no longer moves with its scroll offset (foliate-js's paginator container
  reported its scrolled-away position). A box broken across the root's columns has one client
  rect per column, each reaching the column's bottom while the box goes on, as a fragmented
  block's fragments do; they stopped at the column cut and were merged into one. A box that ends
  under a pixel past a cut (its unrounded bottom against the next box's rounded top) does not
  go on: its rect ends at its own bottom.
- `blitz-dom` layout/inline/build, document, node/text: inline elements are recorded in
  `TextLayout::text_nodes` too, so an element with no glyphs (an empty span, such as an EPUB
  page-break marker) has a zero-width box where it sits instead of none. Beside an atomic inline
  inserted at its text offset (white space collapsed away around a page-break span before a
  full-page image), the box is at that inline's edge: the left of the first after it in tree
  order, else the right of the last before it. On a line with no text, its height is the
  content area of its own primary font, as Chromium's; it took the next text's position, or the
  whole line box. After a space that collapses into the text after it (`the <span/>carefully`),
  the box is after that space, at the next word, as in Chromium. When its inline root's lines
  hold nothing (only white space and empty inlines), its line box has no height and the element
  is a 0x0 box at the root's content start; it had no rect. Range rects walk each
  shaped run's clusters once: spans that change only the brush share one shaped run, which was
  walked again from every span's offset, shifting the rects of text after a span.
- `blitz-dom` layout/inline/layout, layout, node, node/text; `stylo_taffy` wrapper: an
  absolutely positioned box whose containing block is an inline span (a `position: relative`
  link) is laid out against that span's box, the bounding box of its fragments (CSS 2 §10.1),
  by Taffy's `compute_oof_layout_for_area`. Upstream's inline root claimed the box itself
  (`SPAN_*_CB` flags, removed) and laid it out against its own padding box, so Readest's link
  hit area (`a::before { inset: -10px }`) covered the whole line of a link alone in its block:
  a tap anywhere on a table of contents entry, page-turn zones included, followed the link. The
  root keeps the box as a hoisted child (`TextLayout::span_hoisted`), so paint and hit testing
  find it where they did.
- `blitz-dom` layout/inline/layout: a block-level absolutely positioned box in a line has its
  static position at the line's top unless inline content comes before it on that line; then
  below the line, as before (Chromium's rule). Readest prepends a 1x1 skip link to every
  section's body, and in a fixed-layout page, whose body holds only an `<img>`, it went below
  the image.
- `blitz-dom` layout/construct, layout/inline/build, document, node, stylo, traversal, damage,
  resolve: `::first-letter` (CSS Pseudo-Elements 4 §2.3). A block container whose own inline
  content starts with text gets an anonymous box after `::before` holding the first letter with
  the punctuation around it, styled by Stylo's eager `::first-letter` style; the text node is laid
  out with that box in the letter's place, so a floated one is a drop cap. Range rects of the
  letter's offsets are that box's when it is not inline. A block whose first line starts with
  `::before` content, or whose letter is in a descendant block, gets none.
- `blitz-dom` stylo_to_parley: `serif` is followed by the Noto Serif CJK family for the text's
  language, so a Japanese book in a serif font gets Japanese characters, in a serif face.
- `blitz-dom` stylo_to_parley: text is shaped at the size Chromium on Linux gives FreeType, so
  lines break where Readest's do: floored to a hundredth of a pixel (Blink's font cache precision,
  `FontDescription::EffectiveFontSize`), then truncated to a 64th (Skia's `SkScalarToFDot6`).
  14.4px text was 0.065% wider than Readest's at the exact size; 8.672px text was 0.17% wider
  when truncated to a 64th alone. A unitless line height is passed as
  a length from the computed size, so line boxes keep their height. Both steps are in device
  pixels (`style`'s `scale`, with layout/inline/build, list, construct, document), where Chromium
  sizes text at a device scale: at 2, 12.672px text had normal lines 14.5px tall, 15 in Chromium.
- `blitz-paint` text: faux italics lean forward. The glyph skew is applied in y-down space,
  so its sign is negated; every synthesized italic used to slant backwards.
- `blitz-dom` layout/columns: a column ends early to honour `orphans` and `widows` (with
  stylo.diff): at least `widows` lines of a paragraph start the next column, and a paragraph that
  would leave fewer than `orphans` lines at a column's bottom moves to the next one; when both
  can't hold, orphans win, as in Chromium. Readest sets 2 for Latin text and 1 for CJK; a column ended
  at the first line that didn't fit, so pages differed from Readest's wherever a paragraph met a
  column's end.
- `blitz-dom` layout/columns: column metrics come from the root's unrounded layout. foliate-js
  gives the root a fractional side padding; from the rounded one each column was 0.42 px wider
  than Chromium's, and the error added up column by column.
- `blitz-dom` document: element and range rects include transforms (`border_box_to_document`:
  each box's location and transform up the containing-block chain, and the scroll offsets
  passed), as CSSOM View gives them. Readest's closed dialogs are scaled to 95%; their rects were
  the unscaled boxes.
- `blitz-dom` layout/sticky, resolve, scrolling, document: `position: sticky`. Taffy lays a
  sticky box out as a static one; after each resolve and each scroll its offset (its non-auto
  insets kept inside the nearest scroll container's padding box or the viewport, the box kept in
  its parent's content box) becomes a translation ahead of its transform, which paint, hit
  testing and rects read. Readest's dialog headers (`sticky top-1`) sat 4 px high.
- `blitz-dom` document, layout/inline/layout (with stylo.diff): `line-clamp` and the legacy
  `-webkit-line-clamp` (Tailwind's `line-clamp-N`) end a block's content box after that many
  lines; the `overflow: hidden` that comes with them clips the rest. Chromium honours the legacy
  property only in a `display: -webkit-box`; Blitz clamps any block.
- `blitz-dom` layout/inline/ellipsis, node/text, and `blitz-paint` text, render: the last line
  `line-clamp` shows, and each line `text-overflow: ellipsis` cuts (Tailwind's `truncate`), ends in
  a `…` in the block's font. The text is laid out whole, so selections and rects don't change;
  paint leaves out the characters and boxes past the cut. They were clipped with nothing to show
  for it. Only the end of a line gets one, and only a `…`, not a string of the page's.
- `blitz-dom` assets/default.css: a range input has Chromium's slider size (129 x 16, 2 px
  margin, no border or padding). It had no intrinsic size, so Readest's footer slider was 0 px
  tall. Blitz paints no slider.
- `blitz-dom` util, node, document: the space at a line's end has no box (CSS Text 3 removes it).
  Parley keeps it in the line's last glyph run and reports it as `hanging_advance`; an inline
  element's piece on that line and a range's rect stop where the line's content does, instead of
  reaching a space's width past the paragraph's edge. A range or line piece holding only that
  space has no rect, as in browsers; foliate-js bisects a page's visible range on it and ends the
  range before the space.
- `stylo_taffy` convert: an absolute length (padding, margin, width, `fit-content()`) is a whole
  number of 64ths of a pixel, truncated, as Chromium's `LayoutUnit`. foliate-js gives a section a
  fractional side padding (16.2105px); Lite kept it whole and its content box was 0.016 px
  narrower than Readest's, enough to wrap a line that fits there.
- `blitz-dom` mutator, document, node/element: a write that leaves the element as it was restyles
  nothing and asks for no repaint. That covers an attribute set to the value it has (an `src`
  set again still loads; a `style` attribute set again still replaces the declarations script
  changed), an absent attribute removed, and a style property set to its value or removed when
  absent (Stylo's `prepare_for_update`, as CSSOM's `setProperty`). foliate-js sets its views'
  `aria-hidden` several times a page turn, and each set made the next layout read lay the page
  out again.
- `blitz-traits` shell, `blitz-dom` mutator, resolve, document: a change to an attribute that
  reaches the screen only through selectors (`name`, `class`, `role`, `tabindex`, `title`,
  `aria-*`, `data-*`) asks the shell for a restyle (`ShellProvider::request_restyle`, which
  defaults to `request_redraw`), not a redraw, and `BaseDocument::damaged_by_last_resolve` says
  whether the next resolve damaged any node, subdocuments included. React 19 clears an input's
  `name` and sets it back on every update of the input; foliate-js sets its views' `aria-hidden`
  on every page turn and gives a section it loads classes, `tabindex` and `data-*` attributes.
  The runtime resolves such a page and paints it only if something was damaged.
- `blitz-dom` document, events/pointer: a hover change asks for a restyle, not a redraw (it
  reaches the screen only through `:hover` styles, or the devtools hover outline, which still
  redraws), and a press on text repaints only to remove a highlighted selection (the collapsed
  selection it starts draws nothing). A page turn on a Kindle is a tap on the book's text; each
  asked for two repaints of an unchanged frame, and the first one held back the pointer-up.
- `blitz-paint` render/border, kurbo_css/css_box: a border edge of width 0 draws nothing, and
  a rounded corner next to one splits at its limit angle (π/2) instead of ∞/∞. Tailwind's
  preflight gives every element `border: 0 solid`, so Blitz drew four empty edges per element;
  on Readest's rounded `html` and `body` the corner split was NaN, which put a NaN fill in every
  frame. A rounded box with one zero-width side drew its other edges washed out.
- `blitz-paint` render: an iframe's document culls against what its ancestors leave in view,
  not its whole box, and the root of a document's columns is not culled by its flow box (its
  columns cull themselves). foliate-js makes a section's iframe as wide as all its pages and
  shows one, so every frame drew the whole section for the clip to discard.
- `blitz-paint` render: an iframe whose transform scales evenly (`transform: scale()`) draws its
  document at that scale, its text included (which is laid out at the document's own scale);
  other transforms keep only their translation, as before. foliate-js fits a fixed-layout page
  (a comic's, a pre-paginated EPUB's) to the window by scaling its iframe, and Blitz drew every
  such page at its natural size.
- `blitz-dom` resolve, document: `resolve` drops the cached images no node shows any more (the
  cache held every image a document ever loaded, by URL). The library's decoded covers stayed
  in memory while a book was read.
- `blitz-paint` render/box_shadow: a shadow's offsets are in its element's own space, applied
  before the element's transform (daisyUI's menu chevron, `inset 2px 2px` on a box turned 45deg,
  drew one stroke), and an inset shadow's offsets are scaled to device px. Without blur an inset
  shadow is filled as the padding box less the hole, so no line shows where the hole crosses the
  box's edge.
- `blitz-dom` assets/default.css, layout/construct, layout, node; `blitz-paint` form_controls: a
  checkbox or radio with `appearance: none` is an ordinary box (its own size, display and
  pseudo-elements, no native control), as in Chromium, whose UA sheet gives them
  `appearance: auto`. Readest's settings switches are daisyUI toggles built this way.
- `blitz-paint` form_controls, render: a `<progress>` is filled up to its `value`, in its text
  colour and with its corners, as daisyUI styles `::-webkit-progress-value`; right to left in
  right-to-left text. Without it an update's download showed a bare track from start to end.
- `blitz-dom` document: `media_matches` evaluates a media query list against the document's device
  (Readest Lite's `matchMedia`).
- `blitz-dom` layout, layout/construct: a single-line input's editor is as wide as its content box
  and keeps its value on one line, so `text-align` places the value (Readest's right-aligned
  stepper values).
- `blitz-dom` layout: layout is rounded to device pixels, not CSS pixels (Taffy's `round_layout`
  is handed device-px layouts), as Chromium lays out at a real device scale. At the Kindle's
  scale of 2 a box can start or end on a half CSS pixel, and Readest's 0.5px search-box rule is
  drawn.
- `blitz-dom` assets/default.css, layout/construct, document, mutator: a drop-down select shows
  its selected option's label, in an anonymous block it owns (a select is `inline-block`, as in
  Chromium), sized like text, which is what `field-sizing: content` gives. A change to an option
  rebuilds it, and an anonymous block frees the nodes it owns.
- `stylo_taffy` wrapper, `blitz-dom` layout: a relatively positioned box's percentage `top` or
  `bottom` is `auto` when its containing block's height isn't definite (CSS 2 §9.4.3; Taffy
  resolves it against the final height). The flag is set where the layout parent has
  `height: auto`, unless it is absolutely positioned with `top` and `bottom` set or is a flex or
  grid item of a definite container. Readest's dropdowns are `relative` with `top: 100%` inside
  an auto-height `<details>`, and opened at the bottom of the screen.
- `blitz-dom` node/serialize: an inline SVG is serialized with the computed `fill` and `stroke`
  as a style declaration where the page's CSS sets them (a value that differs from the inherited
  one, or on the `<svg>` a non-initial inherited value without an attribute), so they beat the
  attributes as in CSS. Readest colours icons with Tailwind's `fill-*` and `stroke-*`.
- `blitz-dom` node: hit testing skips an element's children and inline text outside its padding
  box when paint clips them (`overflow` not `visible`, or `contain: paint`). A tap below a
  scrolling menu chose the menu items hidden there.
- `blitz-dom` events/pointer, events/driver, node: a press with the main button focuses the
  nearest focusable element (`Node::is_focusable_area`: a focusable one, or one with an integer
  `tabindex`, -1 included), or clears focus, before the click, as HTML does on mousedown; a
  sub-document's container isn't focused this way. With nothing focused, key events go to the
  body, not the root element. Readest's dialogs and dropdown toggles stop the Escape aimed at
  them; Lite sent every key to the root, where the window's handlers saw it too.
- `blitz-dom` events/pointer: a click goes to the nearest element that holds both where the press
  began and where it ended (UI Events), not to what lies under the pointer as it lifts, and moves no
  focus: the press did. daisyUI's open dropdown makes its button `pointer-events: none`; a press
  there closes the list by taking the focus, the button then took the click, and the font lists in
  Readest's settings opened again.
- `blitz-dom` stylo, document, events/driver, node: `:focus-visible` matches a focus that shows
  (`ElementState::FOCUSRING`), as Chromium decides it: after a key press without Alt, Ctrl or
  Meta (which also shows the focus already there), not after a pointer press; a text input's
  focus always shows. It never matched, so Readest's focus rings (the dropdown toggle that gets
  the focus back after Escape) were missing. `blitz-dom` default.css gives it Chromium's
  `outline: auto 1px #101010`, and `blitz-paint` render/border paints `auto` as Chromium's ring
  (at least 2px, centred on the border box's edge, corners rounded); render paints the outline
  over the element's own box (CSS 2 Appendix E), not under it.
- `blitz-dom` document: an element without a box (`display: none` on it or an ancestor, or
  `display: contents`) has no client rects (`getClientRects()` empty, `getBoundingClientRect()`
  zero), and Tab and Shift+Tab skip it and a `visibility: hidden` one, as in Chromium
  (`generates_box`; upstream's `has_boxes` was unused and missed ancestors). Readest counts a
  dialog's controls by their client rects, and Tab went to the Settings dialog's hidden Close.
- `blitz-dom` stylo, mutator, default.css: a table's `border` attribute gives it that many
  pixels of outset border (1 for an empty or invalid value, none for 0) and its own cells 1px
  inset, as presentational hints; the UA sheet makes tables' border color gray and has rows, row
  groups and a bordered table's cells inherit it, as Chromium's does. Blitz's UA sheet, Firefox's,
  borders them with Gecko's `:-moz-table-border-nonzero`, which Stylo drops outside Gecko, so no
  `border="1"` table had lines.
- `blitz-dom` document: a table row or row group has client rects, from its table's grid as in
  Chromium (`table_track_box`): a row spans the columns over its track, a group its rows, and
  with collapsed borders each reaches the middle of the borders around it. Blitz lays out only
  the cells, so they were 0,0,0,0 (and a parity capture of any page showing a table differed).
- `blitz-dom` layout, layout/table; `blitz-paint` render: a table's `<caption>`s, as in Chromium
  (CSS 2's table wrapper box): each is a block across the table's border box, above the grid or
  below it (`caption-side`), its margins inside the table's box, and the table is at least as
  wide as their min-content widths. Taffy lays the grid out with the captions' heights added to
  its top and bottom padding; the table's background and border go around the grid only. A
  caption's min-content width is measured width-only, since a full measure wraps its text at that
  width and a cached layout at the table's width doesn't wrap it back. Blitz skipped captions (no
  box, nothing drawn), so their text was missing from books.
- `blitz-dom` layout: a transformed box adds its transformed bounds to its parent's scrollable
  overflow, as in Chromium (with taffy.diff; horizontal writing modes only). Readest's
  `.touch-target::before` (a 44px hit area moved back over its button by `translate(-50%, -50%)`)
  counted 30px right of the button, so the Online Library's catalog list got a horizontal
  scrollbar and was 15px taller than Readest's.
- `blitz-dom` node: an inline element's fragments leave out the box placed for an absolutely
  positioned descendant unless the element has nothing else on that line (an empty positioned
  link is still the containing block of its `::before`). That box sits before the collapsible
  space ahead of the element, so Readest's link hit area (`a::before { position: absolute;
  inset: -10px }`) put that space in the link's client rect and in its hit area.
- `blitz-dom` document, mutator, net, node/element: an `<img>` records whether its image arrived
  or failed (`take_image_loads`, for its `load` and `error` events), reports whether it is still
  loading (`image_loading`) and its natural size (`ImageData::natural_size`). A failed fetch is
  reported (the image handler dropped errors, so the element waited forever), a broken image or an
  empty `src` shows no image, a new `src` replaces the request the element was waiting on, and an
  `<img>` out of the document loads its `src` (`new Image()`); inserting one that has or awaits its
  image doesn't load it again. `has_pending_images` says whether any of a document's images is
  still on its way: an iframe's `load` waits for them, as in a browser (foliate-js sizes a comic's
  page from its image on that event).
- `stylo_taffy` wrapper, `blitz-dom` layout, node; `blitz-paint` render: a block fieldset's first
  `<legend>` (not floated or out of flow) sits on the top border, as in Chromium: as wide as its
  content up to the fieldset's content box, at that box's inline start, centred on the border
  when the border is thicker, else at the top, with the fieldset's content below it (Taffy lays
  the fieldset out without the legend and with that much more top padding). The fieldset's
  background and border start at the legend's middle, and the border has a gap under the
  legend's border box.
- `stylo_taffy` wrapper, convert; `blitz-dom` layout, layout/inline, node, resolve; `blitz-paint`
  render/scrollbars: scroll containers show classic scrollbars, as Chromium on Linux does (the
  overlay `scrollbars` feature stays off). The gutter is 15px (10px for `scrollbar-width: thin`,
  none for `none`) and comes out of the scrollport for `overflow: scroll`, and for `auto` once
  the content overflows that axis: layout records which `auto` axes overflowed
  (`Node::auto_scrollbars`), lays the box out again with those gutters, and then re-runs the
  layout of its ancestors, which measured it without them. Inline content breaks its lines inside
  the gutter. Paint draws a triangle at each end and a rounded thumb between them in
  `scrollbar-color`'s thumb colour on its track colour, with the sizes and thumb rounding Chromium
  has at a real device scale of 2. Readest's dialogs and menus laid their content 15px wider than
  Readest does.
- `blitz-dom` events/pointer, events/driver, document: a finger pans only after it moves more
  than Chromium's touch slop (15px from where it landed, not 2px), and the page gets no
  `touchmove` until then, as Chromium sends none inside the slop. A tap whose finger shifted a few
  pixels lost its click, and foliate-js's paginator took it for a swipe.
  Nor do those moves drag the end of a text field's selection to the finger: a number typed over
  the one that focus had selected was put into it.
- `blitz-dom` assets/default.css: an inline `<svg>` has `overflow: hidden`, as in the UA
  stylesheets of Chromium and Firefox, so as a flex item its automatic minimum size is 0 and it
  shrinks into a smaller button. The sheet's default namespace is XHTML, so the rule names the SVG
  namespace. Readest's icons kept their `width`/`height` and overflowed their buttons: the
  sidebar's Close chevron (27.5px in a 24px button) was drawn a quarter too big.
- `blitz-paint` text: `opacity` on an inline element fades its text and text decorations,
  multiplied through nested inline elements (the inline root's own opacity is its layer, as
  before), by the run's colour alpha rather than a layer per run. Blitz ignored it, so the words
  Readest's Speed Reading context panel dims (`opacity-70`) were drawn in full ink and the current
  word didn't stand out. An inline element's own background and border don't fade yet.
- `blitz-paint` text: a selection covers justified lines to their ends. Parley gives the lines between
  the first and the last the width they had before they were justified.
- `blitz-dom` layout/inline/build, document: a `<br>` records where its line break is in the
  inline root's text, so its client rect is a zero-width box where its line ends, after the text
  before it, with that text's top and height (at the line's start on a line holding nothing
  else), as in Chromium. Every `<br>` was an empty box at its paragraph's start.
- `blitz-dom` document: `caret_position_from_point` (CSSOM View's `caretPositionFromPoint`) maps
  a point to the text node under it and the byte offset of the caret nearest it, through the
  inline root's text (`find_text_position`) and back to the node's own text, counting the white
  space the line collapsed (`dom_offset`, the inverse of `laid_out_offset`) and a floated
  `::first-letter`. Generated text (`::before`, `::after`) has no caret. Readest selects the word
  under a double tap with it. Off text it answers as Chromium on Linux does
  (`caret_text_position`): from a block with block children, or past the root's box, the point
  goes to the first in-flow child whose bottom is below it (else the last) down to an inline
  root, and in an inline root a point above its first line box is a caret at its start, one below
  its last at its end (`Node::caret_offset_at_point`). It answered nothing on blank page, so ink
  drawn there in Readest was saved unbound to the text. `caret_position_on_text` keeps the old
  answer (an inline root's box only) for Lite's own long press.
- `blitz-dom` node/text, layout/construct, events/keyboard, form: a password field shows a bullet
  (U+2022) for each character, as Chromium draws `-webkit-text-security: disc`, while its value
  is the text typed or set (`TextInputData::secret`). The editor holds the bullets; after each edit
  the characters it typed or pasted (those that are not bullets, ending at the caret) and the ones
  it deleted go into the value (`unmask_edit`). Switching `type` to `text` shows the text again.
  Blitz painted the text: a password typed into Readest's sign-in form could be read off the screen.
- `blitz-paint` render/mask: a CSS mask's layers are clipped to the border box plus a 2 px
  margin, not to the box itself. Applied within the box's clip, the mask erased a pixel that a
  rotated box's edge crosses only in part: Readest's e-ink spinner, turned 45° at a time,
  drew a faint diamond around itself at every other step.
- `blitz-dom` net, node/element; `blitz-paint` render: a raster image is decoded to BGRA with each
  colour premultiplied by its alpha (`(c * a + 127) / 255`), cairo's ARGB32 on a little-endian
  CPU, and painted as `Bgra8`, `AlphaPremultiplied`. anyrender_cairo draws those pixels in place.
  It converted the RGBA into a full-size surface of its own for every image it drew, which it kept
  for an image drawn at its size and remade for each new shrink: a book's 1227x2200 cover was
  10.5 MB more on a Kindle, and each step of zooming it in the image viewer converted it again.
- `blitz-dom` document: `set_input_checked` sets a checkbox's or radio's checkedness, for
  script's `checked`; a radio unchecks the rest of its group, as `toggle_radio` does for a tap.
- `blitz-dom` layout/columns; `blitz-paint` render: a right-to-left root's columns go on to the
  left, as in Chromium: their offsets, which column a point is in, and the paint clips of the
  first and last columns are mirrored. A Hebrew book's chapter counted one page in foliate-js,
  whose range over the body ended where the root does.
- `blitz-dom` layout/paint_tree: a stacking context that isn't positioned (a transform, opacity,
  a filter, `isolation`, a blend mode) paints as a positioned box with z-index 0, in tree order
  with the positioned boxes, and is lifted past a static parent as they are (CSS Transforms 1
  §3). foliate-js's scrolled flow gives its container `transform: translateZ(0)` after the
  positioned white `#background`, which covered the whole book.
- `blitz-dom` layout/damage: a box whose transform changed (Servo's `RECALCULATE_OVERFLOW`, which
  runs no layout) lays out its parent again, from its own cached layout, so the transformed
  bounds the parent's scrollable overflow takes from it (`transform_overflow_contribution`) are
  the new ones. Readest's Paragraph Mode moves each paragraph from `translate-y-2` to
  `translate-y-0`: the frame kept the 8px of overflow and showed a scrollbar.
- `blitz-dom` node (hit test): a box lifted past static boxes that clip their contents (positioned,
  or a stacking context) is hit only inside their clip (`lifted_clip_rect`), as paint draws it.
  Readest's note list keeps each note's Edit and Delete buttons (`opacity-0`) in a
  `max-h-0 overflow-hidden` bar: a tap just below a note pressed them unseen.
- `blitz-dom` events/pointer, document: a finger whose long press selected text
  (`start_touch_selection`, called by the runtime's long press) starts no pan when it moves: its
  drag extends the selection, as a touch selection takes the drag on Android and iOS.
- `blitz-dom` events: a finger that lands leaves a highlighted selection, and one that taps removes it,
  as in Chromium. It was removed as the finger landed, also when it then slid: the text beside
  Readest's toolbar lost its highlight, though the page still had it selected.
- `blitz-dom` layout/columns, node, document: a point above or below the text of a column is on the
  page itself, and its caret is the start or end of that column's text (Chromium's values). Blitz
  went on into the text of the column beside it, on another page of the book: a selection dragged
  to the bottom of the page took it in, and a tap there could open its link.
- `blitz-dom` scrolling: a user scroll leaves an axis it can't scroll where a script put it. It took
  an `overflow: hidden` box to 0, and the pages of a book in foliate-js are one.
- `blitz-dom` scrolling, events, resolve: a frame's document that can't take a user scroll (a
  pan, its fling, the wheel) records it (`outer_scroll`), and the document around the frame
  scrolls by it from the frame's parent after forwarding the event, or after resolving the frame
  for a fling (`scroll_past_frame`). foliate-js sizes each section's frame to its content in
  Scrolled Mode, and a finger drag on the book scrolled nothing.
- `blitz-dom` scrolling, events/pointer: a fling slows down by 5% every 60th of a second however long
  a frame takes, and none starts faster than 8000 px a second (Android's limit). The slowing down
  went below zero after a frame of a third of a second, so Readest's library turned round after a
  flick on a slow device and landed at its top; moves that had waited for a busy page threw it to
  its end.
- `blitz-dom` layout/inline/layout: measuring a text that has its final layout puts its lines back
  after (with taffy.diff). Measuring breaks them at another width, and Taffy then answers the
  final layout from its cache, so the text was drawn in the lines of the measurement: Readest's
  update window had its texts in columns one word wide, over each other, while it downloaded.

## stylo.diff (servo/stylo 2dca34592, 0.23.0)

Blitz's pin, all eleven crates of the repository (the root `Cargo.toml` patches each, so there is
one of each).

- `style` properties: `orphans` and `widows` are inherited Servo longhands (positive integers,
  initially 2). Stylo had them only as counted unknown properties, which drops the declarations.
- `style` properties: the `-webkit-line-clamp` shorthand is parsed for Servo too (it sets
  `line-clamp`, which Blitz enables with its pref).
- `style` values/specified/font: for Servo a computed font size under 1024 px is kept as computed,
  as Chromium keeps it, instead of snapped to a 60th of a pixel. Readest's `0.813em` body text is
  13.008px there and was 13px here, so every unitless line height built on it was 0.011 px short
  and lines drifted down the page.
- `style` properties: `line-height` applies to `::placeholder` for Servo, as in Chromium (Gecko's
  UA sheet once forced it). Readest's `placeholder:text-xs` textareas set it.
- `style` servo/animation: an animation that a new style drops marks the element's animation set
  dirty, so the element is cascaded again without the animation's values. The new style had been
  cascaded with them, and nothing restyled it after: an element whose class change dropped its
  animation kept the animation's last value. Readest's download progress on a cover replaces the
  e-ink spinner with the percentage in the same element, which stayed turned at the spinner's
  angle.

## taffy.diff (DioxusLabs/taffy fca167cf6)

Blitz's pin, the crate alone (`src`, `Cargo.toml`); the root `Cargo.toml` patches it.

- `compute/block`: a scroll container's scrollable overflow reaches the block-end margin edge of
  each in-flow child, including the margin collapsed through it from its own last child, plus the
  container's end padding, as in Chromium. Taffy added only negative margins, so Readest's
  Settings dialog (content ending in `my-4`) scrolled 16px less than Readest and drew a longer
  thumb. Taffy's hand-written test `block_end_margins_do_not_extend_scrollable_overflow` asserts
  the opposite and fails with this patch; Chromium 151 gives its 150px-margin case 350px, not 200.
- `compute/flexbox`: an item's percentage size resolves against the container's cross size only
  when that size is definite (the container's style sets it, or it was stretched in a container
  with a definite size), as for the main size; otherwise it behaves as `auto`, also when the item
  is measured. A container centred in its line was given its measured height as a known but
  indefinite size, and Readest's library header grouped its buttons in a 36px box where Readest
  has 32px.
- `compute/flexbox`: a scroll container's contribution to the container's min- or max-content
  main size is its flex basis clamped by its min and max main size, as any item's is. Taffy
  counted the flex basis alone: Readest's toast (`width: max-content`, its message `flex: 1;
  overflow-y: auto; min-width: 60vw`) was 271px wide where Readest's is 432, its close button
  outside it.
- `compute/flexbox`: a row container measured in a definite width takes no more than that (its
  fit-content width), and no less than its items' min-content widths. Taffy gave a single line its
  max-content width, so Readest's error page, a flex row centered in a grid, ran off a small screen
  at both sides. Taffy's 6689 generated fixture tests pass with it, as without.
- `compute/flexbox`: a definite size in one axis transfers through `aspect-ratio` to the other, as
  `compute/block` does (css-sizing-4): a container stretched to its block parent's width takes its
  height from its ratio. Taffy applied the ratio to the container's `width` and `height` styles
  only, so Readest's library group cards (an `aspect-[28/41]` flex card around a 2x2 grid of
  covers) took their content's height, 220px where Readest's are 230. Taffy's 6689 generated
  fixture tests pass with it, as without.
- `tree/traits`, `compute/block`, `compute/flexbox`, `compute/grid/alignment`, `compute/oof`: a
  child's scrollable overflow contribution goes through `transform_overflow_contribution`, a
  `LayoutPartialTree` method that leaves it unchanged unless the tree knows transforms (Blitz's
  applies the child's CSS transform, with blitz.diff).
- `tree/cache`: `Cache::has_final_layout`, for blitz.diff.

## tauri.diff (readest/tauri d6ef6e4c7, feat/cef)

- `Cargo.toml`: the workspace cut to the seven crates Lite builds.
- `tauri` and `tauri-runtime`: GTK 3 is an optional, default-on `gtk` feature. Without it the
  runtime trait has no GTK types (`gtk_window`, `default_vbox`, `transient_for`) and menus
  keep their state without native widgets, so a runtime with no GTK can implement the trait.
- `tauri-utils` assets, `tauri-codegen` embedded_assets: under the `compression` feature, QuickJS
  bytecode (`.qjsc`, `stored_raw`) is embedded as it is and served without a copy. A script load
  reads it whole on the main thread, and decompressing the page's 7.4 MB of it took ~0.7 s of a
  single-core Kindle's launch. Its codegen output is named `<hash>.raw`, so a build doesn't reuse
  the compressed file an earlier build wrote for the same input.

## muda.diff (crates.io 0.19.3)

- A no-op Linux backend (`platform_impl/stub`) when the `gtk` feature is off, for Tauri's menu
  API without GTK.

## rquickjs-sys.diff (crates.io 0.10.0, with QuickJS-NG v0.18.0)

`vendor.sh` replaces rquickjs-sys's bundled QuickJS-NG 0.10.1 with v0.18.0's sources: 0.10.1
cannot compile one of Readest's script chunks.

- `build.rs`: compiles 0.18's file set (every header; there is no `cutils.c` any more).
  Bindings come from bindgen (blitz-qjs-script enables the feature). It reruns when
  `quickjs/` changes, so a patched source is rebuilt.
- `src/inlines/ptr_64.rs`: 0.18 keeps ints and bools in the low half of the `uint64` value.
- `quickjs/quickjs.c` `map_hash_key`: the hash ends with murmur3's finalizer. A Map picks a
  bucket by the hash's low bits, which the number hash left zero for small integers: the DOM
  shim's wrapper tables, keyed by node id, kept most nodes in a few buckets.

## rquickjs-core.diff (crates.io 0.10.0)

The 0.18 API:

- ArrayBuffer free callbacks are realloc-style.
- `JS_LoadModule` takes an attributes argument.
- The `concat` atom is gone.
- Rope strings (`JS_TAG_STRING_ROPE`) are strings.
