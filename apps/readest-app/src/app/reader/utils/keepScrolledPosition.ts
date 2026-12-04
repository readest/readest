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

// The section's text nodes without its hints. Hints wrap and unwrap words and
// add or drop their own text, but leave offsets into this text the same.
const bookText = (doc: Document) => {
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode())
    if (!n.parentElement?.closest('rt')) nodes.push(n as Text);
  return nodes;
};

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
const intoView = (renderer: Renderer, frameElement: Element, vertical: boolean) => {
  const frame = frameElement.getBoundingClientRect();
  const host = renderer.getBoundingClientRect();
  return (rect: DOMRect) =>
    vertical ? host.right - (frame.left + rect.right) : frame.top + rect.top - host.top;
};

// The first character past `edge` into the view, as an offset into the text:
// the renderer starts its reading position there, and Back returns to it. A
// line the edge cuts through doesn't count.
const firstPast = (
  renderer: Renderer,
  frameElement: Element,
  doc: Document,
  vertical: boolean,
  edge: number,
  caret: ReturnType<typeof caretAt>,
) => {
  if (!caret) return null;
  const nodes = bookText(doc);
  // A caret in a hint starts at the text after it.
  const first = nodes.findIndex(
    (n) =>
      n === caret.node ||
      !!(caret.node.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING),
  );
  if (first < 0) return null;
  const into = intoView(renderer, frameElement, vertical);
  let offset = nodes.slice(0, first).reduce((sum, n) => sum + n.length, 0);
  // At most a few lines past the caret.
  for (let i = first, budget = 1000; i < nodes.length && budget > 0; i++) {
    const node = nodes[i]!;
    const start = node === caret.node ? caret.offset : 0;
    for (let o = start; o < node.length && budget > 0; o++, budget--) {
      const rect = charRect(node, o);
      if (rect.width && rect.height && into(rect) > edge) return offset + o;
    }
    offset += node.length;
  }
  return null;
};

// Sections changed since the last frame, their reading position held already.
const held = new WeakSet<Document>();

/**
 * Run `change` on a section's text without moving the reading position of a
 * scrolled reader. Text added or removed before it (Word Lens hints make their
 * lines taller) pushes it along the strip: the paginator re-anchors after such
 * a reflow only when paginated, and browsers don't anchor a scroll to text
 * inside a frame. Keeping the very text the renderer reads its position from
 * in place also keeps its next relocate there, so Back returns to the same
 * text.
 */
export const keepScrolledPosition = (renderer: Renderer, doc: Document, change: () => void) => {
  // An earlier change since the last frame holds the text already.
  if (held.has(doc)) return change();
  const win = doc.defaultView;
  const frameElement = win?.frameElement;
  if (!renderer.scrolled || !doc.body || !win || !frameElement) return change();
  const frame = frameElement.getBoundingClientRect();
  const vertical = renderer.sideProp === 'width';
  if (vertical && win.getComputedStyle(doc.documentElement).writingMode !== 'vertical-rl')
    return change();
  // The reading position starts past the margin at the start of the view: the
  // top, or the right of vertical text. A section starting past there, or
  // ending before it, moves nothing in view.
  const host = renderer.getBoundingClientRect();
  const margin =
    parseFloat(renderer.getAttribute(vertical ? 'margin-right' : 'margin-top') ?? '') || 0;
  const x = host.right - margin - frame.left;
  const y = host.top + margin - frame.top;
  if (vertical ? x <= 0 || x > frame.width : y < 0 || y >= frame.height) return change();
  const caret = vertical
    ? caretAt(doc, x - 1, doc.documentElement.clientHeight / 2)
    : caretAt(doc, doc.documentElement.clientWidth / 2, y + 1);
  const offset = firstPast(renderer, frameElement, doc, vertical, margin, caret);
  const rect = offset === null ? undefined : charAt(doc, offset);
  if (offset === null || !rect) return change();
  const before = intoView(renderer, frameElement, vertical)(rect);
  held.add(doc);
  // Scroll once the paginator has given the section its new size, which it
  // does when it sees the body resize, still before the next paint: a relocate
  // the scroll causes sizes its fraction against the section, and the strip
  // can't scroll past the section's old end. An observer reports once when it
  // starts observing, after the observers made before it, such as the
  // paginator's.
  const observer = new ResizeObserver(() => {
    observer.disconnect();
    held.delete(doc);
    // Unloaded meanwhile.
    if (!frameElement.isConnected) return;
    const rect = charAt(doc, offset);
    if (!rect) return;
    // Measured in the view, this also takes back the growth of the sections
    // before this one, which Chromium anchors the strip to and WebKit doesn't.
    const moved = intoView(renderer, frameElement, vertical)(rect) - before;
    // A vertical strip runs right to left: scroll the other way.
    if (Math.abs(moved) >= 0.5) renderer.containerPosition += (vertical ? -1 : 1) * moved;
  });
  observer.observe(doc.body);
  change();
};
