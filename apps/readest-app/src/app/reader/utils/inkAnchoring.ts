import type { FoliateView } from '@/types/view';
import type { PageRect } from '@/services/handwriting/coords';
import type { InkPoint, InkStroke } from '@/services/handwriting/model';
import {
  boundsOf,
  classifyShape,
  columnBox,
  columnLines,
  densify,
  effectiveShape,
  fitFromBox,
  fitToBox,
  fromAnchorBox,
  fromFlow,
  fromSpan,
  interiorSamples,
  isNoteShape,
  toAnchorBox,
  toFlow,
  toSpan,
  type AnchorBox,
  type InkAnchoring,
  type PinnedInk,
} from '@/services/handwriting/anchor';
import type { InkNotes, NoteFrame } from './inkNotes';
import type { InkScreen } from './inkSheets';

type Pinned = Pick<InkStroke, 'anchor' | 'shape' | 'points'>;

/** Also places pinned strokes in the current layout. */
export interface InkPlacing extends InkAnchoring {
  /** Page-normalized polylines of a pinned stroke now; null when its content isn't laid out. */
  place(stroke: Pinned): InkPoint[][] | null;
  /** The margin that a margin note is in now; null for other ink, and in vertical text. */
  noteFrameOf(stroke: Pinned): NoteFrame | null;
  /**
   * Paginated, the screen of pages a pinned stroke's content is on now. Its
   * ink past that screen was drawn in the margin beside it, and shows only
   * there (#8971). Null when scrolled or the content isn't laid out.
   */
  screenOf(stroke: Pinned): InkScreen | null;
}

/** Content ink binds to as a whole, rather than to a character inside it. */
const ELEMENT_ANCHORS = new Set(['img', 'svg', 'image', 'video', 'canvas', 'math', 'table']);

/** Steps a margin point takes toward the text looking for content. */
const PROBE_STEPS = 8;

/** Points of a stroke checked for the content it covers. */
const COVER_SAMPLES = 24;

/** How far (in line heights) ink may sit beside text and still cover it. */
const COVER_REACH = 0.6;

// caretPositionFromPoint is the standard; older WebViews only have the
// deprecated caretRangeFromPoint.
type CaretDocument = Document & {
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
};

const caretAt = (doc: CaretDocument, x: number, y: number): Range | null => {
  if (typeof doc.caretPositionFromPoint === 'function') {
    const pos = doc.caretPositionFromPoint(x, y);
    if (!pos) return null;
    const range = doc.createRange();
    range.setStart(pos.offsetNode, pos.offset);
    return range;
  }
  return doc.caretRangeFromPoint?.(x, y) ?? null;
};

/** The single character at a caret position, so the anchor has a box. */
const characterAt = (caret: Range): Range | null => {
  const node = caret.startContainer;
  if (node.nodeType !== Node.TEXT_NODE) return null;
  const length = node.textContent?.length ?? 0;
  if (length === 0) return null;
  const start = Math.min(caret.startOffset, length - 1);
  const range = node.ownerDocument!.createRange();
  range.setStart(node, start);
  range.setEnd(node, start + 1);
  return range;
};

const wordSegmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'word' })
    : null;

/** Grow a range's text ends to whole words, so ink binds to what it marks. */
const expandToWords = (range: Range) => {
  if (!wordSegmenter) return;
  const { startContainer: start, endContainer: end } = range;
  if (start.nodeType === Node.TEXT_NODE) {
    const word = wordSegmenter.segment(start.textContent ?? '').containing(range.startOffset);
    if (word?.isWordLike) range.setStart(start, word.index);
  }
  if (end.nodeType === Node.TEXT_NODE && range.endOffset > 0) {
    const word = wordSegmenter.segment(end.textContent ?? '').containing(range.endOffset - 1);
    if (word?.isWordLike) range.setEnd(end, word.index + word.segment.length);
  }
};

const isCharacter = (range: Range) =>
  range.startContainer === range.endContainer &&
  range.startContainer.nodeType === Node.TEXT_NODE &&
  range.endOffset - range.startOffset === 1;

/**
 * Paginated, a section lies on a strip of screens of pages, one shown at a
 * time. On a screen wider than the pages, the outer margin beside them is, in
 * the section's own coordinates, on the screen before or after (#8971). Where
 * the screens are now, along the strip, in window coordinates.
 */
const screensOf = (view: FoliateView, frame: Element) => {
  const { renderer } = view;
  const host = frame.parentElement;
  const pages = host?.parentElement?.getBoundingClientRect();
  if (renderer.scrolled || !host || !pages) return null;
  const across = renderer.scrollProp === 'scrollLeft';
  const size = across ? pages.width : pages.height;
  if (!size) return null;
  // A drag or a turn's animation moves the views, and their screens, off their place.
  const transform = getComputedStyle(host).transform;
  const matrix = transform && transform !== 'none' ? new DOMMatrix(transform) : null;
  const moved = (across ? matrix?.m41 : matrix?.m42) ?? 0;
  // A turn that scrolls passes between screens. Scroll offsets are whole
  // pixels, so at rest one can be up to a pixel off a screen's start.
  const offset = renderer.containerPosition;
  const between = offset - Math.round(offset / size) * size;
  const start = (across ? pages.left : pages.top) + moved - (Math.abs(between) < 1 ? 0 : between);
  return { across, size, start, pages };
};

const spanning = (first: Range, last: Range): Range => {
  const range = first.startContainer.ownerDocument!.createRange();
  range.setStart(first.startContainer, first.startOffset);
  range.setEnd(last.endContainer, last.endOffset);
  return range;
};

/**
 * Binds reflowable ink in one section to the content it marks, and places it
 * from where that content is laid out now, morphing it by its shape (see
 * InkShape). Returns null until the section is rendered.
 */
export const createInkAnchoring = (
  view: FoliateView,
  sectionIndex: number,
  page: PageRect,
  // A huge section is rendered as chunks, each a document of its own; the one
  // being read is listed first.
  doc = view.renderer.getContents().find((c) => c.index === sectionIndex)?.doc,
  /** The section's margin notes, which a stroke near one joins. */
  notes?: InkNotes,
): InkPlacing | null => {
  const frame = doc?.defaultView?.frameElement;
  // A re-attached view's section frame reloads, its document briefly rootless;
  // a section still streaming in has its root but no body yet (#6901).
  if (!doc?.documentElement || !doc.body || !frame) return null;

  // Section document coordinates <-> main-window coordinates. The section's
  // window is the frame's size; its root measures only one page in quirks mode
  // (a MOBI without KF8, #8982).
  const frameRect = frame.getBoundingClientRect();
  const { innerWidth, innerHeight } = doc.defaultView!;
  const scaleX = innerWidth ? frameRect.width / innerWidth : 1;
  const scaleY = innerHeight ? frameRect.height / innerHeight : 1;
  // Vertical text runs its lines across the page, so its column breaks look
  // different; treat the whole range as one box there.
  const vertical = doc.defaultView?.getComputedStyle(doc.body).writingMode.startsWith('vertical');
  // Which screen ink is on is told by where its content is, so only where
  // these are the window's coordinates: not mid-pinch.
  const unscaled =
    Math.abs(frameRect.width - innerWidth) < 1 && Math.abs(frameRect.height - innerHeight) < 1;
  const screens = unscaled ? screensOf(view, frame) : null;

  const toWindowBox = (r: DOMRect): AnchorBox => ({
    left: frameRect.left + r.left * scaleX,
    top: frameRect.top + r.top * scaleY,
    width: r.width * scaleX,
    height: r.height * scaleY,
  });

  /** The range's line boxes in window coordinates, within one column. */
  const linesOf = (range: Range): AnchorBox[] =>
    columnLines(
      (vertical ? [range.getBoundingClientRect()] : [...range.getClientRects()]).map(toWindowBox),
    );

  const boxOf = (range: Range): AnchorBox | null => columnBox(linesOf(range));

  /**
   * The box of the one character a margin note is pinned to. The first after a
   * hyphen at a line's end has the hyphen's rect too, on the line or the page
   * before its own.
   */
  const characterBox = (range: Range): AnchorBox | null => {
    const own = [...range.getClientRects()].at(-1);
    return own ? toWindowBox(own) : null;
  };

  /** Which screen of pages a box is on, 0 being the one shown. */
  const screenAt = (box: AnchorBox) => {
    const { across, size, start } = screens!;
    const middle = across ? box.left + box.width / 2 : box.top + box.height / 2;
    return Math.floor((middle - start) / size);
  };

  /** The column of text around a point, and how far the margins beside it go. */
  const columnAt = (x: number, y: number) => {
    const { scrolled, columnCount = 1 } = view.renderer;
    if (vertical || !unscaled || (!scrolled && !screens)) return null;
    const styleOf = (element: Element) => {
      const { paddingLeft, paddingRight } = doc.defaultView!.getComputedStyle(element);
      return { left: parseFloat(paddingLeft) || 0, right: parseFloat(paddingRight) || 0 };
    };
    const inner = styleOf(doc.body);
    const [cellStart, cellEnd] = [page.left, page.left + page.width];
    if (!screens) {
      const body = toWindowBox(doc.body.getBoundingClientRect());
      return {
        column: 0,
        left: body.left + inner.left,
        right: body.left + body.width - inner.right,
        start: cellStart,
        end: cellEnd,
      };
    }
    const { across, size, start: shown, pages } = screens;
    const outer = styleOf(doc.documentElement);
    const pagesEnd = pages.left + pages.width;
    // Pages lie one after another across the frame, or down it.
    const tile = across ? size / columnCount : size;
    const origin = across ? frameRect.left : frameRect.top;
    const column = Math.floor(((across ? x : y) - origin) / tile);
    const from = origin + column * tile;
    const screen = shown + Math.floor((from + tile / 2 - shown) / size) * size;
    const [left, right] = across ? [from, from + tile] : [pages.left, pagesEnd];
    const isFirst = !across || from - screen < 1;
    const isLast = !across || screen + size - right < 1;
    return {
      column,
      left: left + outer.left + inner.left,
      right: right - outer.right - inner.right,
      start: isFirst ? left - (pages.left - cellStart) : left,
      end: isLast ? right + (cellEnd - pagesEnd) : right,
      top: across ? pages.top : from,
      bottom: across ? pages.top + pages.height : from + size,
    };
  };

  const anyContentAt = (x: number, y: number): Range | null => {
    const dx = (x - frameRect.left) / scaleX;
    const dy = (y - frameRect.top) / scaleY;
    const element = doc.elementFromPoint(dx, dy);
    if (element && ELEMENT_ANCHORS.has(element.localName)) {
      const range = doc.createRange();
      range.selectNode(element);
      return range;
    }
    const caret = caretAt(doc as CaretDocument, dx, dy);
    return caret ? characterAt(caret) : null;
  };

  /**
   * Content at a point, on the screen of pages shown. Ink in the margin beside
   * them lies over another screen's content, and a caret near their edge can
   * snap to it: ink isn't bound to what it never showed beside (#8971).
   */
  const contentAt = (x: number, y: number): Range | null => {
    const range = anyContentAt(x, y);
    const box = screens && range && boxOf(range);
    return box && screenAt(box) !== 0 ? null : range;
  };

  const within = (x: number, y: number, box: AnchorBox) =>
    x >= box.left - box.height * COVER_REACH &&
    x <= box.left + box.width + box.height * COVER_REACH &&
    y >= box.top - box.height * COVER_REACH &&
    y <= box.top + box.height * (1 + COVER_REACH);

  /**
   * Content a point of ink marks. Between two lines it belongs to the line
   * above, so an underline covers the words over it, not the next line.
   */
  const coveredAt = (x: number, y: number): Range | null => {
    const hit = contentAt(x, y);
    const box = hit && boxOf(hit);
    if (hit && box && y >= box.top && y <= box.top + box.height) return hit;
    const lineHeight = box?.height ?? 0;
    for (const step of [0.5, 1]) {
      const above = lineHeight ? contentAt(x, y - lineHeight * step) : null;
      const aboveBox = above && boxOf(above);
      if (above && aboveBox && y >= aboveBox.top && within(x, y, aboveBox)) return above;
    }
    return hit && box && within(x, y, box) ? hit : null;
  };

  /** Content exactly under a point. */
  const exactlyAt = (x: number, y: number): Range | null => {
    const hit = contentAt(x, y);
    const box = hit && boxOf(hit);
    return hit &&
      box &&
      x >= box.left &&
      x <= box.left + box.width &&
      y >= box.top &&
      y <= box.top + box.height
      ? hit
      : null;
  };

  /** The content found at the samples, grown to whole words, or null when there is none. */
  const rangeOf = (
    samples: InkPoint[],
    at: (x: number, y: number) => Range | null,
    wholeWords = true,
  ) => {
    let first: Range | null = null;
    let last: Range | null = null;
    for (const [x, y] of samples) {
      const hit = at(x, y);
      if (!hit) continue;
      if (!first || hit.compareBoundaryPoints(Range.START_TO_START, first) < 0) first = hit;
      if (!last || hit.compareBoundaryPoints(Range.END_TO_END, last) > 0) last = hit;
    }
    if (!first || !last) return null;
    const range = spanning(first, last);
    if (wholeWords) expandToWords(range);
    return range;
  };

  const strokeSamples = (points: InkPoint[]) => {
    const step = Math.max(1, Math.floor(points.length / COVER_SAMPLES));
    return points.filter((_, i) => i % step === 0);
  };

  /** The text along a stroke, or just above it. */
  const markedText = (points: InkPoint[]) => rangeOf(strokeSamples(points), coveredAt);

  /**
   * What an underline or strike-through marks: text on one line. Between two
   * lines a hand's wobble touches both, and a range over both would run the
   * mark along each of them to the line's end.
   */
  const markedLine = (points: InkPoint[]) => {
    const samples = strokeSamples(points);
    if (vertical) return rangeOf(samples, coveredAt);
    const middleOf = (box: AnchorBox) => box.top + box.height / 2;
    const boxes = samples
      .flatMap(([x, y]) => coveredAt(x, y) ?? [])
      .map((hit) => boxOf(hit)!)
      .sort((a, b) => middleOf(a) - middleOf(b));
    const line = boxes[Math.floor(boxes.length / 2)];
    // Measured by the taller of the two, so an inline image on the line and
    // the words beside it stay together.
    const onLine = (x: number, y: number) => {
      const hit = coveredAt(x, y);
      const box = hit && boxOf(hit)!;
      return box &&
        line &&
        Math.abs(middleOf(box) - middleOf(line)) < Math.max(box.height, line.height) / 2
        ? hit
        : null;
    };
    const range = rangeOf(samples, onLine);
    // A word broken across lines would bring in the next line, where the end
    // of a mark drawn past this one would land.
    return range && linesOf(range).length > 1 ? rangeOf(samples, onLine, false) : range;
  };

  /**
   * What a circle, box or scribble marks: the content it encloses, or failing
   * that the content its line runs over. Its edge brushing the next line
   * doesn't count, so the ink stays on what it surrounds.
   */
  const enclosedContent = (points: InkPoint[]) =>
    rangeOf(interiorSamples(points), exactlyAt) ?? rangeOf(strokeSamples(points), exactlyAt);

  /** The first content met walking from (x, y) toward (tx, ty). */
  const contentToward = (x: number, y: number, tx: number, ty: number): Range | null => {
    for (let i = 0; i <= PROBE_STEPS; i++) {
      const t = i / PROBE_STEPS;
      const range = contentAt(x + (tx - x) * t, y + (ty - y) * t);
      if (!range) continue;
      // Margin ink is measured in its content's line height. The space ending
      // a vertical line has none (no box at all in WebKit), so ink there goes
      // with the character before it.
      if (!boxOf(range)?.height && isCharacter(range) && range.startOffset > 0) {
        const { startContainer: text, startOffset: at } = range;
        range.setStart(text, at - 1);
        range.setEnd(text, at);
      }
      if (boxOf(range)?.height) return range;
    }
    return null;
  };

  const centerX = page.left + page.width / 2;
  const centerY = page.top + page.height / 2;

  const toWindow = (points: InkPoint[]) =>
    points.map(([x, y, p]): InkPoint => {
      const w: InkPoint = [page.left + x * page.width, page.top + y * page.height];
      return p === undefined ? w : [w[0], w[1], p];
    });
  const toPage = (points: InkPoint[]) =>
    points.map(([x, y, p]): InkPoint => {
      const n: InkPoint = [(x - page.left) / page.width, (y - page.top) / page.height];
      return p === undefined ? n : [n[0], n[1], p];
    });

  const resolved = new Map<string, Range | null>();
  const resolve = (anchor: string): Range | null => {
    if (!resolved.has(anchor)) {
      let range: Range | null = null;
      try {
        const { index, anchor: toRange } = view.resolveCFI(anchor);
        if (index === sectionIndex) range = toRange(doc);
      } catch {
        range = null;
      }
      resolved.set(anchor, range);
    }
    return resolved.get(anchor) ?? null;
  };

  const cfiOf = (range: Range) => view.getCFI(sectionIndex, range);

  /** A bar or bracket beside text: the lines next to it, from its top to its bottom. */
  const linesBeside = (bounds: AnchorBox, lineHeight: number): Range | null => {
    const x = bounds.left + bounds.width / 2;
    const top = bounds.top + lineHeight / 2;
    const bottom = bounds.top + bounds.height - lineHeight / 2;
    const first = contentToward(x, top, centerX, top);
    const last = contentToward(x, bottom, centerX, bottom);
    return first && last ? spanning(first, last) : null;
  };

  /** The text column beside a stroke drawn in a margin, and on which side of it that is. */
  const marginAt = ({ left, top, width, height }: AnchorBox) => {
    const [x, y] = [left + width / 2, top + height / 2];
    // The margin beside the pages goes with the column at their edge.
    const pages = screens?.pages;
    const onPages = pages ? Math.max(pages.left + 1, Math.min(x, pages.right - 1)) : x;
    const column = columnAt(onPages, y);
    if (!column || (x >= column.left && x <= column.right)) return null;
    return { column, side: x < column.left ? ('L' as const) : ('R' as const) };
  };

  /** A stroke written in a margin: part of the note there, or the start of one. */
  const pinNote = (ink: InkPoint[], bounds: AnchorBox): PinnedInk | null => {
    const margin = marginAt(bounds);
    if (!margin) return null;
    const { column, side } = margin;
    const [x, y] = ink[0]!;
    const middle = (column.left + column.right) / 2;
    let beside =
      contentToward(side === 'L' ? column.left + 1 : column.right - 1, y, middle, y) ??
      contentToward(x, y, middle, centerY);
    if (!beside || !isCharacter(beside)) return null;
    // The caret after a hyphen at the line's end is at the first letter of the
    // next line; the one before the hyphen is on this line.
    if ((characterBox(beside)?.top ?? y) > y) {
      const { data } = beside.startContainer as Text;
      let before = beside.startOffset - 1;
      while (data[before] === '\u00AD') before--;
      const previous = beside.cloneRange();
      previous.setStart(beside.startContainer, Math.max(0, before));
      previous.setEnd(beside.startContainer, Math.max(0, before) + 1);
      const line = characterBox(previous);
      if (line && line.top <= y && line.top + line.height >= y) beside = previous;
    }
    const box = characterBox(beside);
    if (!box) return null;
    // A bar or bracket marks the lines beside it, unless it is drawn on a note.
    const isBar = classifyShape(bounds, box.height, false) === 'span';
    const note = notes?.near(bounds, isBar);
    if (note) {
      const { anchor, shape, edge } = note.strokes[0]!;
      return {
        anchor: anchor!,
        shape,
        edge,
        points: notes!.toNote(note, ink),
        joins: { drawing: note.id, scale: note.scale },
      };
    }
    if (isBar) return null;
    const textEdge = side === 'L' ? column.left : column.right;
    // One drawn over words marks them, however far out it goes: a circle around
    // the last ones, or an arrow from them. A letter can brush the text's edge.
    const inside = side === 'L' ? bounds.left + bounds.width - textEdge : textEdge - bounds.left;
    if (inside > box.height / 4 && markedText(densify(ink, box.height / 2))) return null;
    return {
      anchor: cfiOf(beside),
      shape: `note${side}`,
      edge: Math.round(((textEdge - box.left) / box.height) * 1e4) / 1e4,
      points: toAnchorBox(ink, box),
    };
  };

  return {
    pin(points, reuse) {
      const ink = toWindow(points);
      const bounds = boundsOf(ink);
      const note = pinNote(ink, bounds);
      if (note) return note;

      // The shape decides what the stroke marks, measured against the text
      // nearest to it.
      const near = contentToward(
        bounds.left + bounds.width / 2,
        bounds.top + bounds.height / 2,
        centerX,
        centerY,
      );
      const lineHeight = (near && boxOf(near)?.height) || 0;
      if (lineHeight) {
        const flat = classifyShape(bounds, lineHeight, true) === 'flow';
        const path = flat ? densify(ink, lineHeight / 2) : ink;
        // A short mark encloses nothing; it still marks the text it sits on.
        const covered = flat ? markedLine(path) : (enclosedContent(ink) ?? markedText(path));
        const lines = covered ? linesOf(covered) : [];
        const box = columnBox(lines);
        // The space ending a paragraph is laid out with no width (no height in
        // vertical text), leaving nothing to fit the mark to: it goes on to
        // the margin path below.
        if (covered && box?.width && box.height) {
          const anchor = cfiOf(covered);
          return flat
            ? { anchor, shape: 'flow', points: toFlow(path, lines) }
            : { anchor, shape: 'box', points: fitToBox(ink, box) };
        }
      }

      // Margin ink: a bar or bracket spans the lines beside it; anything else
      // is a note that moves with the nearest character.
      const nearest = contentToward(ink[0]![0], ink[0]![1], centerX, centerY);
      const nearestBox = nearest && boxOf(nearest);
      if (!nearest || !nearestBox) return null;
      if (classifyShape(bounds, nearestBox.height, false) === 'span') {
        const beside = linesBeside(bounds, nearestBox.height);
        const besideLines = beside ? linesOf(beside) : [];
        if (beside && besideLines.length) {
          const box = columnBox(besideLines)!;
          const shape =
            bounds.left + bounds.width / 2 < box.left + box.width / 2 ? 'spanL' : 'spanR';
          return {
            anchor: cfiOf(beside),
            shape,
            points: toSpan(ink, box, besideLines[0]!.height, shape),
          };
        }
      }
      // A burst's anchor on a screen not shown was left by a turn: the note
      // goes with what is beside it now.
      const prior = reuse ? resolve(reuse) : null;
      const priorBox = screens && prior && boxOf(prior);
      const reused = priorBox && screenAt(priorBox) !== 0 ? null : prior;
      const at = reused ?? nearest;
      const box = boxOf(at);
      if (!box) return null;
      const anchor = reused ? reuse! : cfiOf(nearest);
      // A stroke without a shape is placed by what it is bound to: rigidly by a
      // character, fitted to anything wider, as when it joins a stroke on a word.
      if (isCharacter(at)) return { anchor, points: toAnchorBox(ink, box) };
      return box.width ? { anchor, points: fitToBox(ink, box) } : null;
    },

    place(stroke) {
      const range = stroke.anchor ? resolve(stroke.anchor) : null;
      const lines = range ? linesOf(range) : [];
      const box = columnBox(lines);
      if (!box) return null;
      const shape = effectiveShape(stroke.shape, isCharacter(range!));
      switch (shape) {
        case 'flow':
          return fromFlow(stroke.points, lines).map(toPage);
        case 'box':
          return [toPage(fitFromBox(stroke.points, box))];
        case 'spanL':
        case 'spanR':
          return [toPage(fromSpan(stroke.points, box, lines[0]!.height, shape))];
        default:
          return [toPage(fromAnchorBox(stroke.points, box))];
      }
    },

    noteFrameOf({ anchor, shape }) {
      const range = anchor && isNoteShape(shape) ? resolve(anchor) : null;
      const box = range && characterBox(range);
      const column = box && columnAt(box.left + box.width / 2, box.top + box.height / 2);
      if (!box?.height || !column) return null;
      const side = shape === 'noteL' ? 'L' : 'R';
      const [edge, limit] =
        side === 'L'
          ? [column.left, Math.min(column.left, column.start)]
          : [column.right, Math.max(column.right, column.end)];
      return {
        side,
        column: column.column,
        edge,
        limit,
        top: box.top,
        unit: box.height,
        pageTop: column.top,
        bottom: column.bottom,
      };
    },

    screenOf(stroke) {
      const range = stroke.anchor ? resolve(stroke.anchor) : null;
      const box = range && (isNoteShape(stroke.shape) ? characterBox(range) : boxOf(range));
      if (!screens || !box) return null;
      const { across, size, start, pages } = screens;
      const index = screenAt(box);
      const from = start + index * size;
      return {
        rect: across
          ? { left: from, top: pages.top, width: size, height: pages.height }
          : { left: pages.left, top: from, width: pages.width, height: size },
        shown: index === 0,
      };
    },
  };
};
