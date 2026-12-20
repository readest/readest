import type { Renderer } from '@/types/view';

type CaretDocument = Document & {
  caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
};

const caretAt = (doc: Document, x: number, y: number) => {
  const caret = (doc as CaretDocument).caretPositionFromPoint?.(x, y);
  if (caret) return { node: caret.offsetNode, offset: caret.offset };
  const range = doc.caretRangeFromPoint?.(x, y);
  return range ? { node: range.startContainer, offset: range.startOffset } : null;
};

// The section's text nodes without its hints or translations. Hints wrap and
// unwrap words, translations are added to paragraphs, and both add or drop
// text of their own, but leave offsets into this text the same.
const bookText = (doc: Document) => {
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode())
    if (!n.parentElement?.closest('rt, .translation-target')) nodes.push(n as Text);
  return nodes;
};

const hasBox = (rect: DOMRect) => rect.width > 0 && rect.height > 0;

const elementOf = (node: Node) =>
  node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;

const charRect = (node: Text, offset: number) => {
  const range = node.ownerDocument.createRange();
  range.setStart(node, offset);
  range.setEnd(node, offset + 1);
  return range.getBoundingClientRect();
};

const charAt = (doc: Document, offset: number) => {
  for (const n of bookText(doc)) {
    if (offset < n.length) return charRect(n, offset);
    offset -= n.length;
  }
  return undefined;
};

// How far into the view a rect of the section lies, along the reading
// direction: lines run down horizontal text and right to left vertical text.
const intoView = (strip: Element, frameElement: Element, vertical: boolean) => {
  const view = strip.getBoundingClientRect();
  const frame = frameElement.getBoundingClientRect();
  return (rect: DOMRect) =>
    vertical ? view.right - (frame.left + rect.right) : frame.top + rect.top - view.top;
};

// The first character at or past `edge`, its node and its offset into the
// text: the renderer starts its reading position there, and Back returns to it.
// A line the edge cuts through doesn't count, unless by less than a pixel: the
// scroll that keeps a line at the edge is rounded. An original a translation
// hides ends the search with no character, as does a caret in a translation
// with no text shown after it in the section: an element there holds the
// place, as the text shown after can lie screens further, or not be there.
const firstPast = (
  strip: Element,
  frameElement: Element,
  doc: Document,
  vertical: boolean,
  edge: number,
  caret: ReturnType<typeof caretAt>,
) => {
  if (!caret) return null;
  const nodes = bookText(doc);
  // A caret in a hint, or in an element (at an image, between blocks), starts
  // at the text after it.
  const at = doc.createRange();
  at.setStart(caret.node, caret.offset);
  let first = nodes.findIndex((n) => n === caret.node || at.comparePoint(n, 0) >= 0);
  if (first < 0) first = nodes.length;
  const into = intoView(strip, frameElement, vertical);
  let offset = nodes.slice(0, first).reduce((sum, n) => sum + n.length, 0);
  // At most a few lines past the caret.
  for (let i = first, budget = 1000; i < nodes.length && budget > 0; i++) {
    const node = nodes[i]!;
    if (node.parentElement?.closest('.translation-source-hidden'))
      return { node, offset: undefined };
    // Past the end of a short line, the caret is after its last character: look
    // at that one before the next line.
    const start = node === caret.node ? Math.max(0, caret.offset - 1) : 0;
    for (let o = start; o < node.length && budget > 0; o++, budget--) {
      const rect = charRect(node, o);
      if (hasBox(rect) && into(rect) > edge - 1) return { node, offset: offset + o };
    }
    offset += node.length;
  }
  // Only spaces between the blocks, or nothing, after it.
  const translation = elementOf(caret.node)?.closest('.translation-target');
  return translation ? { node: translation, offset: undefined } : null;
};

// Sections whose text in view is held already, until the next frame.
const held = new WeakSet<Document>();

/**
 * Run `change` on a section's text without moving the reading position of a
 * scrolled reader. Text added or removed before it (Word Lens hints make their
 * lines taller, a translation its paragraph) pushes it along the strip: the
 * paginator re-anchors after such a reflow only when paginated, and browsers
 * don't anchor a scroll to text inside a frame, nor WebKit to a section before
 * the view. Keeping the very text the renderer reads its position from in place
 * also keeps its next relocate there, so Back returns to the same text.
 */
export const keepScrolledPosition = (renderer: Renderer, doc: Document, change: () => void) => {
  const strip = renderer.shadowRoot?.getElementById('container');
  const changed = doc.defaultView?.frameElement;
  if (!renderer.scrolled || !strip || !changed) return change();
  const vertical = renderer.sideProp === 'width';
  // The reading position starts past the margin at the start of the view: the
  // top, or the right of vertical text.
  const margin =
    parseFloat(renderer.getAttribute(vertical ? 'margin-right' : 'margin-top') ?? '') || 0;
  const view = strip.getBoundingClientRect();
  const x = view.right - margin;
  const y = view.top + margin;
  // A section starting past there moves nothing in view.
  const section = changed.getBoundingClientRect();
  if (vertical ? section.right < x : section.top > y) return change();
  // The section the reading position is in: this one, or one after it.
  const reading = renderer.getContents().find(({ doc }) => {
    const frame = doc?.defaultView?.frameElement?.getBoundingClientRect();
    if (!frame) return false;
    return vertical ? frame.left < x && x <= frame.right : frame.top <= y && y < frame.bottom;
  })?.doc;
  const win = reading?.defaultView;
  const frameElement = win?.frameElement;
  if (!reading?.body || !win || !frameElement || held.has(reading)) return change();
  // The renderer reads the mode from the body, which a book may set alone.
  if (vertical && win.getComputedStyle(reading.body).writingMode !== 'vertical-rl') return change();
  const frame = frameElement.getBoundingClientRect();
  const caret = vertical
    ? caretAt(reading, x - frame.left - 1, reading.documentElement.clientHeight / 2)
    : caretAt(reading, reading.documentElement.clientWidth / 2, y - frame.top + 1);
  const first = firstPast(strip, frameElement, reading, vertical, margin, caret);
  if (!first) return change();
  // What holds the place, nearest first: that character, then the elements
  // around it, such as a paragraph whose original a translation hides.
  const boxes: Array<() => DOMRect | undefined> = [];
  const { offset } = first;
  if (offset !== undefined) boxes.push(() => charAt(reading, offset));
  for (let el = elementOf(first.node); el && el !== reading.body; el = el.parentElement) {
    const element = el;
    boxes.push(() => element.getBoundingClientRect());
  }
  const into = intoView(strip, frameElement, vertical);
  const places = boxes.flatMap((box) => {
    const rect = box();
    return rect && hasBox(rect) ? [{ box, before: into(rect) }] : [];
  });
  if (!places.length) return change();
  const scrolledBefore = renderer.containerPosition;
  held.add(reading);
  // Scroll once the paginator has given the changed section its new size,
  // which it does when it sees the body resize, still before the next paint: a
  // relocate the scroll causes sizes its fraction against the section, and the
  // strip can't scroll past the section's old end. An observer reports once
  // when it starts observing, after the observers made before it, such as the
  // paginator's.
  const observer = new ResizeObserver(() => {
    observer.disconnect();
    held.delete(reading);
    // Unloaded or remounted meanwhile.
    if ((frameElement as HTMLIFrameElement).contentDocument !== reading || !reading.body) return;
    // Measured in the view, this also takes back the growth of the sections
    // before this one, which Chromium anchors the strip to and WebKit doesn't.
    const into = intoView(strip, frameElement, vertical);
    let moved: number | undefined;
    for (const { box, before } of places) {
      const rect = box();
      if (rect && hasBox(rect)) {
        moved = into(rect) - before;
        break;
      }
    }
    if (moved === undefined) return;
    // A vertical strip runs right to left: scroll the other way.
    const sign = vertical ? -1 : 1;
    // Text that didn't move along the strip moved by a scroll since, such as
    // the reader's: leave that.
    const alongStrip = moved + sign * (renderer.containerPosition - scrolledBefore);
    if (Math.abs(alongStrip) < 0.5) return;
    if (Math.abs(moved) >= 0.5) renderer.containerPosition += sign * moved;
  });
  observer.observe(reading.body);
  change();
};
