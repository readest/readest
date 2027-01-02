import type { FoliateView } from '@/types/view';

// Heuristically classify a link as a possible footnote marker based on its
// text content. Matches plain digits (1, 12), prefixed/bracketed digits
// (a1, [1], (1), [1), CJK full-width digits/brackets (（注1）, 【2】, ［1］, 〖2〗, 25）),
// translation/editor note prefixes (注1, 註1, 訳注1, 訳註1, 原注2, 編注3), note ranges (61～69）),
// circled numbers (①〜⑳), and common footnote symbols with optional numbers (＊, ＊1, *, *1, ※, ※1, †, ‡).
const FOOTNOTE_MARKER_RE =
  /^[（(［\[【〔〈〖]?\s*(?:[＊*※†‡]\s*[0-9０-９]*|(?:[a-zA-Z]{1,2}|(?:訳|原|編)?[注註](?:釈)?|Notes?)\s*[0-9０-９]+(?:[〜～~-][0-9０-９]+)?|[①-⑳㉑-㊿]|[0-9０-９]+(?:[〜～~-][0-9０-９]+)?)\s*[）)］\]】〕〉〗]?$/i;

export const isFootnoteMarkerText = (text: string | null | undefined) =>
  text != null && FOOTNOTE_MARKER_RE.test(text.trim());

const isNumericMarkerText = isFootnoteMarkerText;

// Books with in-book navigation (TOC, chapter/verse indexes) often render a
// flat list of short numeric links: `<a>1</a>, <a>2</a>, ...`. Those should
// not be treated as footnote candidates. We detect that context by looking
// at the anchor's ancestors for sibling links that also match the numeric
// pattern. A single paragraph rarely has more than one or two real footnote
// markers, so a low threshold is safe.
const NAV_LIST_SIBLING_THRESHOLD = 2;
const MAX_ANCESTOR_DEPTH = 3;

const countNumericSiblings = (container: Element, anchor: HTMLAnchorElement) => {
  let count = 0;
  for (const link of Array.from(container.querySelectorAll('a'))) {
    if (link === anchor) continue;
    if (isNumericMarkerText(link.textContent)) {
      count++;
      if (count >= NAV_LIST_SIBLING_THRESHOLD) return count;
    }
  }
  return count;
};

const blockOf = (el: Element | null) => {
  let block = el;
  while (block?.matches('a, span, sup, sub, em, strong, i, b, small, big'))
    block = block.parentElement;
  return block;
};

const linkTarget = (link: Element) => {
  const id = link.getAttribute('href')?.split('#')[1];
  return id ? link.ownerDocument.getElementById(id) : null;
};

// Whether every marker in the block follows some words, as in a sentence. A
// list has nothing but separators between its links, or starts with one.
const isProse = (block: Element) => {
  const before = block.ownerDocument.createRange();
  before.setStart(block, 0);
  return Array.from(block.querySelectorAll('a'))
    .filter((link) => isNumericMarkerText(link.textContent))
    .every((marker) => {
      before.setEndBefore(marker);
      const text = before.toString();
      before.setStartAfter(marker);
      return /\p{L}/u.test(text);
    });
};

// A chapter can have any number of notes (#10321). A marker in its text whose
// note links back to the same paragraph is no entry of an index.
const isLinkedBackInProse = (marker: HTMLAnchorElement) => {
  const target = linkTarget(marker);
  const block = blockOf(marker);
  const note = blockOf(target);
  if (!target || !block || !note || !isProse(block)) return false;
  // A note's own link back points at the text before it, and a contents entry
  // at a heading, which can link back to the entry.
  const isLater = marker.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING;
  if (!isLater || note.matches('h1, h2, h3, h4, h5, h6')) return false;
  return Array.from(note.querySelectorAll('a')).some((link) => block.contains(linkTarget(link)));
};

export const shouldCheckAsFootnote = (anchor: HTMLAnchorElement): boolean => {
  if (!isNumericMarkerText(anchor.textContent)) return false;
  if (isLinkedBackInProse(anchor)) return true;
  let container: Element | null = anchor.parentElement;
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH && container; depth++) {
    if (countNumericSiblings(container, anchor) >= NAV_LIST_SIBLING_THRESHOLD) {
      return false;
    }
    container = container.parentElement;
  }
  return true;
};

// A note marker the book declares. An XHTML section keeps `epub:type`
// namespaced, an HTML one as a plain attribute.
const DECLARED_NOTE_REF =
  'a[href][*|type~="noteref"], a[href][epub\\:type~="noteref"], a[href][role~="doc-noteref"]';

// A cross-reference in the text (`〔原注47参照〕`) is a plain link to a note
// whose own marker sits elsewhere in the chapter. Report whether a declared
// marker points where the link does, so the link opens that note as the
// marker does (#7982).
export const linksToDeclaredNote = (anchor: HTMLAnchorElement): boolean => {
  const href = anchor.getAttribute('href');
  if (!href?.includes('#')) return false;
  return Array.from(anchor.ownerDocument.querySelectorAll(DECLARED_NOTE_REF)).some(
    (marker) => marker.getAttribute('href') === href,
  );
};

// The reader hides inline footnote bodies in `getLayoutStyles`
// (`.duokan-footnote-content`, `.epubtype-footnote`, `aside[epub|type~=note]`
// and friends), so a link pointing at one leads to a spot the reader cannot
// see. Report whether a link target is somewhere worth being taken to, so the
// footnote popup can withhold its jump button (#5766).
export const isLinkTargetVisible = (view: FoliateView, href: string): boolean => {
  try {
    const { index, anchor } = view.resolveNavigation(href);
    const doc = view.renderer.getContents().find((content) => content.index === index)?.doc;
    // An inline footnote body always sits beside its reference, so it is always
    // in a rendered section. Anything else is a real destination, and loading
    // its section just to measure would stall the popup.
    if (!doc || !anchor) return true;
    const resolved = anchor(doc) as unknown;
    if (!resolved || typeof resolved === 'number') return true;
    const node =
      typeof resolved === 'object' && 'startContainer' in resolved
        ? (resolved as Range).startContainer
        : (resolved as Node);
    let element = node.nodeType === 1 ? (node as Element) : node.parentElement;
    // Walk the ancestors rather than measuring boxes: footnote targets are
    // often empty inline anchors that have no box of their own even when the
    // paragraph around them is on the page.
    const window = doc.defaultView;
    while (element && window) {
      const { display, visibility } = window.getComputedStyle(element);
      if (display === 'none' || visibility === 'hidden') return false;
      element = element.parentElement;
    }
    return true;
  } catch {
    return true;
  }
};
