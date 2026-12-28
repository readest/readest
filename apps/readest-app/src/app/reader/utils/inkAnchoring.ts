import type { FoliateView } from '@/types/view';
import type { PageRect } from '@/services/handwriting/coords';
import { segments, touches } from '@/services/handwriting/editor';
import { roundPoints, type InkPoint, type InkStroke } from '@/services/handwriting/model';
import {
  boundsOf,
  chordOf,
  classifyShape,
  closedPath,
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
  isLine,
  isNoteShape,
  lengthOf,
  moveEnd,
  reachOf,
  toAnchorBox,
  toFlow,
  toSpan,
  type AnchorBox,
  type InkAnchoring,
  type PinnedInk,
} from '@/services/handwriting/anchor';
import type { InkNotes, NoteFrame } from './inkNotes';
import type { InkScreen } from './inkSheets';

type Pinned = Pick<InkStroke, 'anchor' | 'shape' | 'to' | 'points'>;

/** What the far end of a line is on. */
type Tie = Omit<NonNullable<InkStroke['to']>, 'ends'>;

/** A stroke near a new one, where it shows now, in window coordinates. */
interface Mate {
  stroke: InkStroke;
  ink: InkPoint[];
}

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
  /** The screens to show a placed piece of a stroke on: its words', or for a line both its ends'. */
  screensOf(stroke: Pinned, piece: InkPoint[]): (InkScreen | null)[];
}

/** Content ink binds to as a whole, rather than to a character inside it. */
const ELEMENT_ANCHORS = new Set(['img', 'svg', 'image', 'video', 'canvas', 'math', 'table']);

/** Steps a margin point takes toward the text looking for content. */
const PROBE_STEPS = 8;

/** Points of a stroke checked for the content it covers. */
const COVER_SAMPLES = 24;

/** How far (in line heights) ink may sit beside text and still cover it. */
const COVER_REACH = 0.6;

/** How large (in line heights) a stroke of a letter written over the text can be. */
const LETTER_SIZE = 4;

/** How far apart (in line heights) the sides of one box can end. */
const FIGURE_GAP = 0.75;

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
export const expandToWords = (range: Range) => {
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

/** Whether a range has only the space between words in it. */
const isBlank = (range: Range) =>
  range.startContainer.nodeType === Node.TEXT_NODE && !range.toString().trim();

/**
 * A space where a line ends can have no box, or one on both lines: ink there
 * goes with the letter before it.
 */
const lastLetter = (character: Range): Range => {
  if (!isBlank(character)) return character;
  const { startContainer: text, startOffset } = character;
  const at = text.textContent!.slice(0, startOffset).trimEnd().length;
  if (!at) return character;
  const letter = character.cloneRange();
  letter.setStart(text, at - 1);
  letter.setEnd(text, at);
  return letter;
};

/** A line without its ends. */
const middleOf = (ink: InkPoint[]) => {
  // By its length: the ends of a loop can all but meet.
  const path = densify(ink, lengthOf(ink) / 20);
  return path.slice(Math.ceil(path.length / 5), Math.floor((path.length * 4) / 5));
};

/** Whether two strokes cross, other than at their ends. */
const crosses = (a: InkPoint[], b: InkPoint[]) =>
  touches({ points: middleOf(a), width: 0 }, segments(middleOf(b)), 0);

/** Whether a stroke is a side of an arrow's head on a line, or all of it: short, and back from its tip. */
const isHeadOf = (ink: InkPoint[], line: InkPoint[], lineHeight: number) =>
  isLine(line) &&
  [line, [...line].reverse()].some((path) => {
    const tip = path[0]!;
    const back = path.find((point) => chordOf([tip, point]) > lineHeight / 2);
    const barbs = [ink[0]!, ink.at(-1)!].filter((end) => chordOf([tip, end]) > lineHeight / 4);
    return (
      !!back &&
      barbs.length > 0 &&
      reachOf(ink, tip) < lineHeight * 0.4 &&
      barbs.every((end) => {
        const [length, reach] = [chordOf([tip, end]), chordOf([tip, back])];
        const along =
          (end[0] - tip[0]) * (back[0] - tip[0]) + (end[1] - tip[1]) * (back[1] - tip[1]);
        const cos = along / length / reach;
        return length < chordOf(line) * 0.7 && cos > 0.4 && cos < 0.97;
      })
    );
  });

/** The angle at which a line comes to its end at `head`, from the straight way between its ends. */
const slantOf = (
  line: InkPoint[],
  head: InkPoint[],
  [from, to]: [InkPoint, InkPoint],
  lineHeight: number,
) => {
  const [start, end] = [line[0]!, line.at(-1)!];
  const path = reachOf(head, start) < reachOf(head, end) ? line : [...line].reverse();
  const tip = path[0]!;
  const back = path.find((point) => chordOf([tip, point]) > lineHeight / 2) ?? path.at(-1)!;
  const angle = (a: InkPoint, b: InkPoint) => Math.atan2(b[1] - a[1], b[0] - a[0]);
  return Math.round((angle(back, tip) - angle(from, to)) * 1e3) / 1e3;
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
   * The lines a flow mark runs along, those in the columns after its first one
   * too. Right to left text goes on from the left end of a line to the right of
   * the next, so from the left its last line is first.
   */
  const flowLinesOf = (range: Range): AnchorBox[] => {
    if (vertical) return linesOf(range);
    const lines = columnLines([...range.getClientRects()].map(toWindowBox), true);
    const { parentElement } = range.startContainer;
    const isRtl =
      !!parentElement && doc.defaultView!.getComputedStyle(parentElement).direction === 'rtl';
    return isRtl ? lines.reverse() : lines;
  };

  /**
   * The box of the one character a margin note is pinned to. The first after a
   * hyphen at a line's end has the hyphen's rect too, on the line or the page
   * before its own.
   */
  const characterBox = (range: Range): AnchorBox | null => {
    const own = [...range.getClientRects()].at(-1);
    return own ? toWindowBox(own) : null;
  };

  /** The box of the character or element that an end of a line is on. */
  const ownBoxOf = (range: Range) => (isCharacter(range) ? characterBox(range) : boxOf(range));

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
    if (!hit) return null;
    const hits = [hit];
    // Past the middle of a letter the caret is before the next one.
    if (isCharacter(hit) && hit.startOffset > 0) {
      const before = hit.cloneRange();
      before.setStart(hit.startContainer, hit.startOffset - 1);
      before.setEnd(hit.startContainer, hit.startOffset);
      hits.push(before);
    }
    const isUnder = (range: Range) => {
      const box = boxOf(range);
      return (
        !!box &&
        x >= box.left &&
        x <= box.left + box.width &&
        y >= box.top &&
        y <= box.top + box.height
      );
    };
    return hits.find(isUnder) ?? null;
  };

  /**
   * The content found at the samples, grown to whole words, or null when there is
   * none. Not the spaces around it: those can go on another line than the words.
   */
  const rangeOf = (
    samples: InkPoint[],
    at: (x: number, y: number) => Range | null,
    wholeWords = true,
  ) => {
    let first: Range | null = null;
    let last: Range | null = null;
    const hits = samples.flatMap(([x, y]) => at(x, y) ?? []);
    const content = hits.filter((hit) => !isBlank(hit));
    for (const hit of content.length ? content : hits) {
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
  const enclosedContent = (points: InkPoint[], lineHeight: number) =>
    rangeOf(interiorSamples(points, lineHeight * COVER_REACH), exactlyAt) ??
    rangeOf(strokeSamples(points), exactlyAt);

  /** Whether a line is over text for most of its way; a brace beside ragged lines isn't. */
  const isOverText = (path: InkPoint[]) => {
    const middle = middleOf(path);
    return middle.filter(([x, y]) => exactlyAt(x, y)).length > middle.length / 2;
  };

  /** Whether ink is a bar or bracket beside lines of text, or over the ends of them. */
  const isBarBeside = (path: InkPoint[], bounds: AnchorBox, lineHeight: number) => {
    if (classifyShape(bounds, lineHeight, false) !== 'span') return false;
    const reach = lineHeight * COVER_REACH;
    const { left, width } = bounds;
    const isAtEdge = [left - reach, left + reach].some((at) =>
      marginAt({ ...bounds, left: at, width }),
    );
    return isAtEdge || !isOverText(path);
  };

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

  const endBoxOf = (anchor: string) => {
    const range = resolve(anchor);
    return range && ownBoxOf(range);
  };

  /** The column of text at a point, or next to one in the margin beside the pages. */
  const columnNear = (x: number, y: number) => {
    const pages = screens?.pages;
    return columnAt(pages ? Math.max(pages.left + 1, Math.min(x, pages.right - 1)) : x, y);
  };

  /** A bar or bracket beside text: all of the lines next to it, from its top to its bottom. */
  const linesBeside = (bounds: AnchorBox, lineHeight: number): Range | null => {
    const x = bounds.left + bounds.width / 2;
    const top = bounds.top + lineHeight / 2;
    const bottom = bounds.top + bounds.height - lineHeight / 2;
    const column = columnNear(x, top);
    const [start, end] = column ? [column.left + 1, column.right - 1] : [x, x];
    const first = contentToward(start, top, centerX, top);
    const last = contentToward(end, bottom, centerX, bottom);
    // At a line's end is the space after it, which can be on the next.
    return first && last ? spanning(lastLetter(first), lastLetter(last)) : null;
  };

  /** The text column beside a stroke drawn in a margin, and on which side of it that is. */
  const marginAt = ({ left, top, width, height }: AnchorBox) => {
    const [x, y] = [left + width / 2, top + height / 2];
    const column = columnNear(x, y);
    if (!column || (x >= column.left && x <= column.right)) return null;
    return { column, side: x < column.left ? ('L' as const) : ('R' as const) };
  };

  type Margin = NonNullable<ReturnType<typeof marginAt>>;

  /** The character on the line beside a point in a margin. */
  const lineBeside = ({ column, side }: Margin, [x, y]: InkPoint): Range | null => {
    const middle = (column.left + column.right) / 2;
    const met =
      contentToward(side === 'L' ? column.left + 1 : column.right - 1, y, middle, y) ??
      contentToward(x, y, middle, centerY);
    if (!met || !isCharacter(met)) return null;
    let beside = side === 'R' ? lastLetter(met) : met;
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
    return beside;
  };

  /** How far the text's edge is from a character beside it, in line heights. */
  const edgeFrom = ({ column, side }: Margin, box: AnchorBox) =>
    Math.round((((side === 'L' ? column.left : column.right) - box.left) / box.height) * 1e4) / 1e4;

  /** A stroke written in a margin: part of the note there, or the start of one. */
  const pinNote = (ink: InkPoint[], bounds: AnchorBox, mates: Mate[]): PinnedInk | null => {
    const margin = marginAt(bounds);
    const beside = margin && lineBeside(margin, ink[0]!);
    const box = beside && characterBox(beside);
    if (!box) return null;
    const { column, side } = margin;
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
    const start = { anchor: cfiOf(beside), edge: edgeFrom(margin, box) };
    // A line that led here before there was a note now leads to it.
    const changes = mates.flatMap(({ stroke }) => {
      const { to } = stroke;
      const end = to?.edge !== undefined && !notes?.pointOn(to) && farEndOf(to);
      if (!to || !end || reachOf(ink, end) > box.height * 2.5) return [];
      const at = roundPoints(toAnchorBox([end], box))[0]!;
      return [{ ...stroke, to: { ...to, ...start, at } }];
    });
    return {
      ...start,
      shape: `note${side}`,
      points: toAnchorBox(ink, box),
      ...(changes.length && { changes }),
    };
  };

  const noteFrameOf = ({ anchor, shape }: Pinned): NoteFrame | null => {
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
  };

  const screenOfBox = (box: AnchorBox): InkScreen => {
    const { across, size, start, pages } = screens!;
    const index = screenAt(box);
    const from = start + index * size;
    return {
      rect: across
        ? { left: from, top: pages.top, width: size, height: pages.height }
        : { left: pages.left, top: from, width: pages.width, height: size },
      shown: index === 0,
    };
  };

  const screenOf = ({ anchor, shape }: Pinned): InkScreen | null => {
    const range = anchor ? resolve(anchor) : null;
    const box = range && (isNoteShape(shape) ? characterBox(range) : boxOf(range));
    return screens && box ? screenOfBox(box) : null;
  };

  /** Ink fitted to what it marks: along its line, to wrap with it, or around its lines. */
  const fitTo = (range: Range, ink: InkPoint[], anchor = cfiOf(range)): PinnedInk | null => {
    const lines = linesOf(range);
    const box = columnBox(lines);
    // The space ending a paragraph is laid out with no width (no height in
    // vertical text), leaving nothing to fit the mark to.
    if (!box?.width || !box.height) return null;
    return lines.length === 1 && !vertical
      ? { anchor, shape: 'flow', points: toFlow(densify(ink, box.height / 2), lines) }
      : { anchor, shape: 'box', points: fitToBox(ink, box) };
  };

  /** The strokes among `near` that show here in one piece. */
  const matesOf = (near: readonly InkStroke[]) =>
    near.flatMap((stroke): Mate[] => {
      const [piece, ...more] = place(stroke) ?? [];
      const here = piece && !more.length && screenOf(stroke)?.shown !== false;
      return here ? [{ stroke, ink: toWindow(piece) }] : [];
    });

  /**
   * Strokes that mark something only together with the new one, which all go
   * with it: the sides of a box, or two lines that cross something out.
   */
  const pinFigure = (ink: InkPoint[], recent: Mate[], lineHeight: number): PinnedInk | null => {
    const isOpen = (stroke: InkPoint[]) => chordOf(stroke) > lineHeight * FIGURE_GAP;
    if (!isOpen(ink)) return null;
    const open = recent.filter((mate) => isOpen(mate.ink));
    const pinAll = (range: Range | null, parts: Mate[]): PinnedInk | null => {
      const pinned = range && fitTo(range, ink);
      if (!pinned || !parts.length) return null;
      const drawing = parts[0]!.stroke.session;
      const changes = parts.map(({ stroke, ink: part }) => {
        const { edge: _edge, to: _to, ...rest } = stroke;
        return { ...rest, session: drawing, ...fitTo(range, part, pinned.anchor)! };
      });
      return { ...pinned, changes, ...(drawing && { joins: { drawing, scale: 1 } }) };
    };

    const closed = closedPath([ink, ...open.map((mate) => mate.ink)], lineHeight * FIGURE_GAP);
    if (closed) {
      const { width, height } = boundsOf(closed.path);
      // Two lines under one word close a path too, around nothing.
      const range =
        Math.min(width, height) > lineHeight * 0.8 &&
        rangeOf(interiorSamples(closed.path, lineHeight * COVER_REACH), exactlyAt);
      if (range) {
        return pinAll(
          range,
          open.filter((mate) => closed.used.includes(mate.ink)),
        );
      }
    }
    const isSlash = (stroke: InkPoint[]) =>
      isLine(stroke) && boundsOf(stroke).height > lineHeight * 0.9;
    const crossing = open.findLast(
      (mate) =>
        !isNoteShape(mate.stroke.shape) &&
        isSlash(ink) &&
        isSlash(mate.ink) &&
        crosses(ink, mate.ink),
    );
    if (!crossing) return null;
    return pinAll(rangeOf([...strokeSamples(ink), ...strokeSamples(crossing.ink)], exactlyAt), [
      crossing,
    ]);
  };

  /** The head of an arrow just drawn: it comes to an end of its line. */
  const pinHead = (
    ink: InkPoint[],
    { width, height }: AnchorBox,
    recent: Mate[],
    lineHeight: number,
    mates: Mate[],
  ): PinnedInk | null => {
    if (Math.max(width, height) > lineHeight * 1.2) return null;
    const line = recent.findLast(
      (mate) =>
        mate.stroke.to &&
        [mate.ink[0]!, mate.ink.at(-1)!].some((end) => reachOf(ink, end) < lineHeight * 0.4),
    );
    if (line) {
      const { anchor, to } = line.stroke;
      const box = endBoxOf(anchor!)!;
      // Drawn at the line's end as it is now, which may have moved since the line was drawn.
      const end = farEndOf(to!);
      const far = end ? roundPoints(toAnchorBox([end], box))[0]! : to!.ends[1];
      const ends: [InkPoint, InkPoint] = [to!.ends[0], far];
      // It can be the other side of the head that was found, not the line.
      const slant = to!.slant ?? slantOf(line.ink, ink, ends, lineHeight);
      return {
        anchor: anchor!,
        shape: 'link',
        to: { ...to!, ends, slant },
        points: toAnchorBox(ink, box),
      };
    }
    // A short line, or one from the edge of the text, is known for an arrow by its head.
    const shaft = recent.findLast((mate) => isHeadOf(ink, mate.ink, lineHeight));
    const others = mates.filter((mate) => mate !== shaft);
    const pinned = shaft && pinLink(shaft.ink, boundsOf(shaft.ink), lineHeight, others, true);
    if (!pinned) return null;
    const { edge: _edge, ...rest } = shaft.stroke;
    const drawing = rest.session;
    const to = pinned.to!;
    return {
      ...pinned,
      to: { ...to, slant: slantOf(shaft.ink, ink, to.ends, lineHeight) },
      points: toAnchorBox(ink, endBoxOf(pinned.anchor)!),
      changes: [{ ...rest, ...pinned }],
      ...(drawing && { joins: { drawing, scale: 1 } }),
    };
  };

  /**
   * Writing over the text: letters written one after another, bound to one
   * character so that they stay together. A stroke can look like a mark or a
   * line until the next one, and is bound again with that.
   */
  const pinWriting = (
    ink: InkPoint[],
    bounds: AnchorBox,
    recent: Mate[],
    lineHeight: number,
  ): PinnedInk | null => {
    // An underline or a circle means its words, unless it is a tall O.
    const isLetter = (stroke: InkPoint[]) => {
      const box = boundsOf(stroke);
      const { width, height } = box;
      const size = Math.max(width, height);
      if (size > lineHeight * LETTER_SIZE) return false;
      // The dot of an i or a question mark.
      if (size < lineHeight / 4) return true;
      if (classifyShape(box, lineHeight, true) === 'flow') return false;
      const isTall = height > lineHeight * 1.5;
      return (isTall && width < height) || isLine(stroke) || !interiorSamples(stroke).length;
    };
    if (!isLetter(ink)) return null;
    // Strokes bound to the same words, or along the same line, are a figure of their own.
    const loose = recent.filter(
      ({ stroke: { id, anchor, shape, to }, ink: drawn }) =>
        !isNoteShape(shape) &&
        (to ? to.edge === undefined : shape) &&
        !marginAt(boundsOf(drawn)) &&
        isLetter(drawn) &&
        !recent.some(({ stroke }) => stroke.id !== id && stroke.anchor === anchor),
    );
    const last = recent.findLast(
      ({ stroke }) => !stroke.shape && isCharacter(resolve(stroke.anchor!)!),
    );
    const written = last?.stroke.anchor;
    // Writing over the text can go on into the margin; a note there is further off.
    const isOut = ([x, y]: InkPoint) => !!marginAt({ left: x, top: y, width: 0, height: 0 });
    const gap = last ? Math.min(...ink.map((point) => reachOf(last.ink, point))) : Infinity;
    if (gap > lineHeight && [ink[0]!, ink.at(-1)!].some(isOut)) return null;
    if (!written) {
      const words = loose.length ? enclosedContent(ink, lineHeight) : null;
      const box = words && boxOf(words);
      const isOnWords =
        box && bounds.height < lineHeight * 1.5 && bounds.width >= box.width / 2 && !isBlank(words);
      if (!loose.length || isOnWords) return null;
    }
    const middle = boundsOf(loose[0]?.ink ?? ink);
    const beside = written
      ? resolve(written)
      : contentToward(
          middle.left + middle.width / 2,
          middle.top + middle.height / 2,
          centerX,
          centerY,
        );
    const letter = beside && lastLetter(beside);
    const box = letter && isCharacter(letter) && boxOf(letter);
    if (!box || !box.height) return null;
    const anchor = written ?? cfiOf(letter);
    const changes = loose.map(({ stroke, ink: drawn }) => {
      const { shape: _shape, to: _to, ...rest } = stroke;
      return { ...rest, anchor, points: toAnchorBox(drawn, box) };
    });
    return { anchor, points: toAnchorBox(ink, box), ...(changes.length && { changes }) };
  };

  /** The letter of the words just marked that ink beside the mark is nearest to: it is about them. */
  const markedBeside = (
    { left, top, width, height }: AnchorBox,
    recent: Mate[],
    lineHeight: number,
  ): Range | null => {
    const [x, y] = [left + width / 2, top + height / 2];
    const mark = recent.findLast(
      ({ stroke: { shape }, ink }) =>
        (shape === 'flow' || shape === 'box') &&
        reachOf(densify(ink, lineHeight / 2), [x, y]) < lineHeight * 1.5,
    );
    const box = mark && endBoxOf(mark.stroke.anchor!);
    if (!box) return null;
    const within = (at: number, start: number, size: number) =>
      Math.max(start + 1, Math.min(at, start + size - 1));
    const letter = exactlyAt(within(x, box.left, box.width), within(y, box.top, box.height));
    return letter && lastLetter(letter);
  };

  /** The text an end of a line is on, or comes to within a line's height. */
  const textAtEnd = (
    [x, y]: InkPoint,
    [fromX, fromY]: InkPoint,
    lineHeight: number,
    mates: Mate[],
    isArrow: boolean,
  ): Range | null => {
    const lineOf = (range: Range) => ownBoxOf(range)?.[vertical ? 'left' : 'top'];
    const textToward = (dx: number, dy: number) => {
      let space: Range | null = null;
      for (const step of [0, 0.25, 0.5, 0.75, 1]) {
        const hit = exactlyAt(x + dx * step, y + dy * step);
        if (!hit) continue;
        // Between two words, it is on the one ahead, but not on another line.
        if (!isBlank(hit) && (!space || lineOf(hit) === lineOf(space))) return hit;
        if (!space && isBlank(hit)) space = hit;
      }
      return space && lastLetter(space);
    };
    // At the mark around some words, it comes to those.
    const mark = mates.findLast(
      ({ stroke: { shape }, ink }) =>
        (shape === 'flow' || shape === 'box') &&
        reachOf(densify(ink, lineHeight / 4), [x, y]) < lineHeight / 2,
    );
    if (mark) {
      const { left, top, width, height } = boundsOf(mark.ink);
      const marked = textToward(left + width / 2 - x, top + height / 2 - y);
      if (marked) return marked;
    }
    // Margin ink can brush the text's edge; an arrow there is from the word at it.
    const isOut = (at: number) => marginAt({ left: at, top: y, width: 0, height: 0 });
    const out = [-lineHeight / 4, lineHeight / 4].filter((brush) => isOut(x + brush)).length;
    if (out > (isArrow ? 1 : 0)) return null;
    const scale = lineHeight / (Math.hypot(x - fromX, y - fromY) || 1);
    const ahead = textToward((x - fromX) * scale, (y - fromY) * scale);
    if (ahead) return ahead;
    const beside = coveredAt(x, y);
    return beside && lastLetter(beside);
  };

  /** Where a line leads that ends in a margin: to the note there, or what is written at its end. */
  const marginAtEnd = (end: InkPoint): Tie | null => {
    const spot = { left: end[0], top: end[1], width: 0, height: 0 };
    const margin = marginAt(spot);
    if (!margin) return null;
    const note = notes?.near(spot);
    if (note) {
      const { anchor, edge } = note.strokes[0]!;
      return { anchor: anchor!, edge, at: notes!.toNote(note, [end])[0]! };
    }
    const beside = lineBeside(margin, end);
    const box = beside && characterBox(beside);
    if (!box?.height) return null;
    return { anchor: cfiOf(beside!), edge: edgeFrom(margin, box), at: toAnchorBox([end], box)[0]! };
  };

  /**
   * A line or arrow that leads from text to other text, or out to the margin.
   * One along or beside lines of text marks those instead.
   */
  const pinLink = (
    drawn: InkPoint[],
    bounds: AnchorBox,
    lineHeight: number,
    mates: Mate[],
    isArrow = false,
  ): PinnedInk | null => {
    if ((!isArrow && chordOf(drawn) < lineHeight) || !isLine(drawn)) return null;
    const path = densify(drawn, lineHeight / 2);
    const startOf = (ink: InkPoint[]) =>
      textAtEnd(ink[0]!, ink[Math.min(2, ink.length - 1)]!, lineHeight, mates, isArrow);
    const reversed = [...path].reverse();
    const start = startOf(path);
    const end = startOf(reversed);
    const near = start ?? end;
    const box = near && ownBoxOf(near);
    if (!box?.height) return null;
    const [from, to] = start ? [path[0]!, reversed[0]!] : [reversed[0]!, path[0]!];
    const flat = classifyShape(bounds, lineHeight, true) === 'flow';

    let tie: Tie | null;
    if (start && end) {
      const [first, last] =
        start.compareBoundaryPoints(Range.START_TO_START, end) <= 0 ? [start, end] : [end, start];
      const { width, height } = toWindowBox(spanning(first, last).getBoundingClientRect());
      // A short one is as likely a letter written over the lines.
      if (!isArrow && (flat || chordOf(drawn) < lineHeight * 2.5)) return null;
      if ((vertical ? width : height) < lineHeight * 1.5) {
        // On one line of text only an arrow leads anywhere, from a word to another.
        const along = vertical ? to[1] - from[1] : to[0] - from[0];
        if (!isArrow || Math.abs(along) < lineHeight) return null;
      }
      if (!isArrow && isBarBeside(path, bounds, lineHeight)) return null;
      const target = ownBoxOf(end)!;
      tie = target.height ? { anchor: cfiOf(end), at: toAnchorBox([to], target)[0]! } : null;
    } else {
      tie = marginAtEnd(to);
      // A line under words can run a little past them.
      const margin = flat && marginAt({ left: to[0], top: to[1], width: 0, height: 0 });
      if (margin) {
        const { side, column } = margin;
        const out = side === 'L' ? column.left - to[0] : to[0] - column.right;
        if (out < Math.max(lineHeight, bounds.width / 2)) return null;
      }
    }
    if (!tie) return null;
    const ends = toAnchorBox([from, to], box) as [InkPoint, InkPoint];
    return {
      anchor: cfiOf(near!),
      shape: 'link',
      to: {
        ...tie,
        at: roundPoints([tie.at])[0]!,
        ends: roundPoints(ends) as [InkPoint, InkPoint],
      },
      points: toAnchorBox(drawn, box),
    };
  };

  /** Where the far end of a line is now, in window coordinates. */
  const farEndOf = (tie: Tie): InkPoint | null => {
    const { anchor, edge, at } = tie;
    if (edge === undefined) {
      const box = endBoxOf(anchor);
      return box && fromAnchorBox([at], box)[0]!;
    }
    const onNote = notes?.pointOn(tie);
    if (onNote) return onNote;
    const frame = noteFrameOf({ anchor, shape: edge > 0 ? 'noteR' : 'noteL', points: [] });
    if (!frame) return null;
    const x = frame.edge + (at[0] - edge) * frame.unit;
    const [least, most] = [Math.min(frame.edge, frame.limit), Math.max(frame.edge, frame.limit)];
    return [Math.max(least, Math.min(x, most)), frame.top + at[1] * frame.unit];
  };

  /**
   * The box of the range's lines in each column they are in, and where a bracket
   * goes there: as far from each column as the longest line reaches in any, as the
   * first or the last one can have only a short line. A range over several
   * paragraphs has their boxes too, which don't come in the order of the lines, so
   * it is their place that tells which column they are in.
   */
  const spanColumns = (range: Range, side: 'spanL' | 'spanR') => {
    const edgeOf = ({ left, width }: AnchorBox) => (side === 'spanL' ? left : left + width);
    const columns = new Map<number, { left: number; rects: AnchorBox[] }>();
    for (const rect of [...range.getClientRects()].map(toWindowBox)) {
      if (!rect.width && !rect.height) continue;
      const at = columnAt(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (!at) {
        // Not told apart in vertical text, or while the page is zoomed.
        const box = boxOf(range)!;
        return [{ ...box, edge: edgeOf(box) }];
      }
      const column = columns.get(at.column) ?? { left: at.left, rects: [] };
      columns.set(at.column, { ...column, rects: [...column.rects, rect] });
    }
    const found = [...columns.values()].map(({ left, rects }) => ({
      left,
      box: columnBox(rects)!,
    }));
    const reach = found.map(({ left, box }) => edgeOf(box) - left);
    const furthest = side === 'spanL' ? Math.min(...reach) : Math.max(...reach);
    return found.map(({ left, box }) => ({ ...box, edge: left + furthest }));
  };

  const place = (stroke: Pinned): InkPoint[][] | null => {
    const range = stroke.anchor ? resolve(stroke.anchor) : null;
    const lines = range ? linesOf(range) : [];
    const box = columnBox(lines);
    if (!box) return null;
    const shape = effectiveShape(stroke.shape, isCharacter(range!));
    switch (shape) {
      case 'flow':
        return fromFlow(stroke.points, flowLinesOf(range!)).map(toPage);
      case 'box':
        return [toPage(fitFromBox(stroke.points, box))];
      case 'spanL':
      case 'spanR':
        return fromSpan(stroke.points, spanColumns(range!, shape), lines[0]!.height).map(toPage);
      case 'link': {
        const own = ownBoxOf(range!)!;
        const target = stroke.to && farEndOf(stroke.to);
        const ink = fromAnchorBox(stroke.points, own);
        if (!target) return [toPage(ink)];
        const ends = fromAnchorBox(stroke.to!.ends, own) as [InkPoint, InkPoint];
        return [toPage(moveEnd(ink, ends, target, stroke.to!.slant))];
      }
      default:
        // As pinned: a note by the character's own box (see characterBox).
        return [toPage(fromAnchorBox(stroke.points, isNoteShape(shape) ? ownBoxOf(range!)! : box))];
    }
  };

  return {
    pin(points, near = [], burst = new Set()) {
      const ink = toWindow(points);
      const bounds = boundsOf(ink);
      // The shape decides what the stroke marks, measured against the text
      // nearest to it.
      const beside = contentToward(
        bounds.left + bounds.width / 2,
        bounds.top + bounds.height / 2,
        centerX,
        centerY,
      );
      const nearest = beside && lastLetter(beside);
      const lineHeight = (nearest && ownBoxOf(nearest)?.height) || 0;
      const mates = lineHeight ? matesOf(near) : [];
      const recent = mates.filter(({ stroke }) => burst.has(stroke.id));
      const joined =
        lineHeight &&
        (pinFigure(ink, recent, lineHeight) ??
          pinHead(ink, bounds, recent, lineHeight, mates) ??
          pinWriting(ink, bounds, recent, lineHeight) ??
          pinLink(ink, bounds, lineHeight, mates));
      if (joined) return joined;

      const note = pinNote(ink, bounds, mates);
      if (note) return note;
      if (!nearest || !lineHeight) return null;

      const flat = classifyShape(bounds, lineHeight, true) === 'flow';
      const path = flat ? densify(ink, lineHeight / 2) : ink;
      // A short mark encloses nothing; it still marks the text it sits on.
      const isBar = classifyShape(bounds, lineHeight, false) === 'span';
      const covered = isBarBeside(ink, bounds, lineHeight)
        ? null
        : flat
          ? markedLine(path)
          : (enclosedContent(ink, lineHeight) ?? markedText(path));
      const lines = covered ? linesOf(covered) : [];
      const box = columnBox(lines);
      const isSmall = Math.max(bounds.width, bounds.height) < lineHeight * 1.5;
      if (covered && box?.width && box.height) {
        if (flat) {
          return {
            anchor: cfiOf(covered),
            shape: 'flow',
            points: toFlow(path, flowLinesOf(covered)),
          };
        }
        // A letter, tick or caret over a part of a word isn't stretched with it.
        const isPart = vertical ? bounds.height < box.height / 2 : bounds.width < box.width / 2;
        if (!(isSmall && isPart) && !isBlank(covered)) return fitTo(covered, ink);
      }
      // What is drawn inside a mark goes with it.
      const around = recent.findLast(({ stroke: { shape }, ink: mark }) => {
        const { left, top, width, height } = boundsOf(mark);
        const [x, y] = [bounds.left + bounds.width / 2, bounds.top + bounds.height / 2];
        const isMark = shape === 'flow' || shape === 'box';
        return isMark && x > left && x < left + width && y > top && y < top + height;
      });
      const marked = around?.stroke.anchor;
      const inside = marked && fitTo(resolve(marked)!, ink, marked);
      if (inside) return inside;

      // Margin ink: a bar or bracket spans the lines beside it; anything else
      // moves with the nearest character, a burst's strokes with the same one.
      if (isBar) {
        const passage = linesBeside(bounds, lineHeight);
        const besideLines = passage ? linesOf(passage) : [];
        if (passage && besideLines.length) {
          const box = columnBox(besideLines)!;
          const shape =
            bounds.left + bounds.width / 2 < box.left + box.width / 2 ? 'spanL' : 'spanR';
          return {
            anchor: cfiOf(passage),
            shape,
            points: toSpan(ink, box, besideLines[0]!.height, shape),
          };
        }
      }
      const prior = recent.findLast(({ stroke: { shape } }) => !shape || shape === 'box')?.stroke
        .anchor;
      const at = prior ? resolve(prior)! : (markedBeside(bounds, recent, lineHeight) ?? nearest);
      const own = boxOf(at);
      if (!own) return null;
      const anchor = prior ?? cfiOf(at);
      // A stroke without a shape is placed by what it is bound to: rigidly by a
      // character, fitted to anything wider, as an image.
      if (isCharacter(at)) return { anchor, points: toAnchorBox(ink, own) };
      return own.width ? { anchor, points: fitToBox(ink, own) } : null;
    },

    place,
    noteFrameOf,
    screenOf,

    screensOf(stroke, piece) {
      const { anchor, shape, to } = stroke;
      const own = screenOf(stroke);
      if (!own) return [null];
      if (to) {
        // Drawn on both screens it goes between: off one and onto the other.
        const other = screenOf({ anchor: to.anchor, points: [] });
        const isSame =
          !other || (other.rect.left === own.rect.left && other.rect.top === own.rect.top);
        return isSame ? [own] : [own, other];
      }
      const range = resolve(anchor!)!;
      const isSpan = shape === 'spanL' || shape === 'spanR';
      const lines = shape === 'flow' ? flowLinesOf(range) : isSpan ? spanColumns(range, shape) : [];
      if (lines.length < 2) return [own];
      const { left, top, width, height } = boundsOf(toWindow(piece));
      const [x, y] = [left + width / 2, top + height / 2];
      const gapTo = (line: AnchorBox) =>
        Math.hypot(
          Math.max(line.left - x, 0, x - line.left - line.width),
          Math.max(line.top - y, 0, y - line.top - line.height),
        );
      return [screenOfBox(lines.reduce((a, b) => (gapTo(b) < gapTo(a) ? b : a)))];
    },
  };
};
