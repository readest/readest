import { getOSPlatform } from '@/utils/misc';
import {
  type Box,
  getPdfSlices,
  getSliceRange,
  heightOf,
  isInColumn,
  measurePdfPage,
  overlapX,
  overlapY,
  type PdfPage,
  type PdfSlice,
  pointToUpright,
  toUpright,
  union,
  widthOf,
} from '@/utils/pdfLayout';

/**
 * Draws the selection of a PDF page as one shape. The browser paints a box for
 * each run of the text layer, as wide and as high as its stand-in text: they
 * leave gaps between words, overlap in formulas and miss tall brackets.
 */

type Region = Box & {
  column: Box | undefined;
  /** In a column of its own, like the cells of a table. */
  isCell: boolean;
};

// In em of the body text
const PADDING_X = 0.18;
/** Letters reach out of their run's box, which is one font size high. */
const PADDING_Y = 0.25;
const CORNER = 0.32;
/** Edges closer than this are drawn as one, as of the lines of justified text. */
const SNAP = 0.1;
/** Parts of a line, or of a formula, this far apart are filled as one. */
const MAX_GAP = 3.7;
const MAX_CELL_GAP = 1.5;
const MAX_LINE_GAP = 1.9;
/** Lines closer than this belong together however little they overlap. */
const LINE_GAP = 0.75;

const isClear = (area: Box, others: Box[], tolerance: number) =>
  !others.some((o) => overlapX(o, area) > tolerance && overlapY(o, area) > tolerance);

/** A run at an angle, a watermark, has a box over the lines it crosses. */
const isAngled = (el: Element) => {
  const angle = parseFloat((el as HTMLElement).style.getPropertyValue('--rotate')) || 0;
  // A quarter turn can be a hair off in the file
  return Math.round(angle) % 90 !== 0;
};

const sliceBoxes = (slice: PdfSlice, turn: number): Box[] => {
  const { run, from, to } = slice;
  const text = run.el.textContent!;
  const start = from + (text.slice(from, to).length - text.slice(from, to).trimStart().length);
  const end = from + text.slice(from, to).trimEnd().length;
  if (start >= end) return [];
  if (!text.slice(0, start).trim() && !text.slice(end).trim()) return [run.box];
  return [...getSliceRange({ run, from: start, to: end }).getClientRects()]
    .map((rect) => toUpright(rect, turn))
    .filter((box) => widthOf(box))
    .map(({ left, right, top, bottom }) => ({
      left,
      right,
      top: Math.max(top, run.box.top),
      bottom: Math.min(bottom, run.box.bottom),
    }));
};

/** The boxes of the page's text, selected or not, as wide as they go in a line. */
const getParts = (slices: PdfSlice[], page: PdfPage) => {
  const selected: Region[] = [];
  const others: Box[] = [];
  const byRun = new Map(slices.map((slice) => [slice.run, slice]));
  const isWatermark = slices.length > 1 ? isAngled : () => false;
  for (const line of page.lines) {
    const parts = line.runs
      .filter(({ el }) => !isWatermark(el))
      .flatMap((run) => {
        const slice = byRun.get(run) ?? { run, from: 0, to: 0 };
        const length = run.el.textContent!.length;
        const rest = [
          { run, from: 0, to: slice.from },
          { run, from: slice.to, to: length },
        ];
        return [
          ...sliceBoxes(slice, page.turn).map((box) => ({ box, isSelected: true })),
          ...rest
            .flatMap((part) => sliceBoxes(part, page.turn))
            .map((box) => ({ box, isSelected: false })),
        ];
      })
      .sort((a, b) => a.box.left - b.box.left);
    let last: (typeof parts)[number] | undefined;
    const joined: typeof parts = [];
    for (const part of parts) {
      if (last && last.isSelected === part.isSelected) last.box = union(last.box, part.box);
      else joined.push((last = part));
    }
    for (const { box, isSelected } of joined) {
      if (!isSelected) others.push(box);
      else
        selected.push({
          ...box,
          column: page.getTextColumn(line),
          isCell: heightOf(page.getColumn(line)) > heightOf(line) + 0.5 * page.em,
        });
    }
  }
  return { selected, others };
};

/** Joins what is side by side: the cells of a matrix with the brackets around it. */
const joinRegions = (regions: Region[], others: Box[], em: number): Region[] => {
  const joined: Region[] = [];
  for (let region of regions.sort((a, b) => a.top - b.top)) {
    for (let i = 0; i < joined.length; ) {
      const other = joined[i]!;
      const [low, high] = [heightOf(region), heightOf(other)].sort((a, b) => a - b);
      // The lines of a paragraph can overlap by a little, but not the parts of a formula
      const height = low! > 1.5 * em ? em : Math.min(low!, high!);
      const gap = region.isCell && other.isCell && high! < 1.5 * em ? MAX_CELL_GAP : MAX_GAP;
      const isBeside =
        overlapY(region, other) > 0.25 * height &&
        overlapX(region, other) >= -gap * em &&
        (!region.column || !other.column || isInColumn(region.column, other.column));
      const both = isBeside && union(region, other);
      if (both && isClear(both, others, 0.08 * em)) {
        region = { ...both, column: region.column ?? other.column };
        joined.splice(i, 1);
        i = 0;
      } else i++;
    }
    joined.push(region);
  }
  return joined.sort((a, b) => a.top - b.top);
};

/** Pads a region, but not into the text around it. */
const pad = (region: Region, others: Box[], em: number): Region => {
  const room = { left: Infinity, right: Infinity, top: Infinity, bottom: Infinity };
  for (const other of others) {
    if (overlapY(other, region) > 0.08 * em) {
      if (other.right <= region.left + 1)
        room.left = Math.min(room.left, region.left - other.right);
      if (other.left >= region.right - 1)
        room.right = Math.min(room.right, other.left - region.right);
    } else if (overlapX(other, region) > 0) {
      if (other.top < region.top) room.top = Math.min(room.top, region.top - other.bottom);
      else room.bottom = Math.min(room.bottom, other.top - region.bottom);
    }
  }
  // Half of the space to unselected text is that text's
  const by = (padding: number, space: number) =>
    Math.max(0, Math.min(Math.max(2, padding * em), space / 2));
  return {
    ...region,
    left: region.left - by(PADDING_X, room.left),
    right: region.right + by(PADDING_X, room.right),
    top: region.top - by(PADDING_Y, room.top),
    bottom: region.bottom + by(PADDING_Y, room.bottom),
  };
};

const snapEdges = (regions: Region[], others: Box[], em: number) => {
  for (const [side, sign] of [
    ['left', -1],
    ['right', 1],
  ] as const) {
    let edge = Infinity;
    for (const region of [...regions].sort((a, b) => sign * (b[side] - a[side]))) {
      if (Math.abs(edge - region[side]) > SNAP * em) edge = region[side];
      else if (isClear({ ...region, [side]: edge }, others, 0)) region[side] = edge;
    }
  }
};

const fixed = (n: number) => +n.toFixed(2);

// The paths are drawn on the page as it is turned
const boxPath = (box: Box, radius: number, turn: number) => {
  const { left, top, right, bottom } = toUpright(box, 360 - turn);
  const r = Math.min(radius, (right - left) / 2, (bottom - top) / 2);
  const [l, t, w, h] = [left + r, top, right - left - 2 * r, bottom - top - 2 * r].map(fixed);
  const q = fixed(r);
  return `M${l} ${t}h${w}q${q} 0 ${q} ${q}v${h}q0 ${q} ${-q} ${q}h${-w!}q${-q} 0 ${-q} ${-q}v${-h!}q0 ${-q} ${q} ${-q}z`;
};

/** Rounds the inner corner at a point, open to `dx` and `dy`. */
const cornerPath = (x: number, y: number, dx: number, dy: number, turn: number) => {
  const corner = pointToUpright(x, y, 360 - turn);
  const open = pointToUpright(dx, dy, 360 - turn);
  const start = `M${fixed(corner.x)} ${fixed(corner.y)}`;
  const [w, h] = [fixed(open.x), fixed(open.y)];
  // Clockwise like the boxes, as the shape is filled by the nonzero rule
  return open.x * open.y > 0
    ? `${start}h${w}q${-w} 0 ${-w} ${h}z`
    : `${start}v${h}q0 ${-h} ${w} ${-h}z`;
};

/** Fills the space between a line and the next, and rounds the corners it makes. */
const joinLines = (lines: Region[], others: Box[], page: PdfPage, radius: number) => {
  const { em, turn } = page;
  let path = '';
  lines.forEach((a, i) => {
    let firstRow = Infinity;
    for (const b of lines.slice(i + 1)) {
      const gap = b.top - a.bottom;
      if (gap > MAX_LINE_GAP * em || b.top >= firstRow) break;
      const width = overlapX(a, b);
      if (width <= 0 || b.bottom <= a.bottom + em / 2) continue;
      firstRow = Math.min(firstRow, (b.top + b.bottom) / 2);
      const left = Math.max(a.left, b.left);
      const right = Math.min(a.right, b.right);
      if (gap > LINE_GAP * em && width < Math.max(3.5 * em, 2.2 * gap)) continue;
      if (gap > 0 && !isClear({ left, right, top: a.bottom, bottom: b.top }, others, 0.06 * em))
        continue;
      const top = Math.max(a.top, Math.min(a.bottom, b.top) - radius);
      const bottom = Math.min(b.bottom, Math.max(a.bottom, b.top) + radius);
      path += boxPath({ left, right, top, bottom }, 0, turn);
      for (const [x, side, step] of [
        [left, -1, a.left - b.left],
        [right, 1, b.right - a.right],
      ] as const) {
        const r = Math.min(radius, Math.abs(step)) / 2;
        // A step out to `b` leaves the corner above it, a step in the one below `a`
        if (r > 0.25)
          path += cornerPath(x, step > 0 ? b.top : a.bottom, side * r, step > 0 ? -r : r, turn);
      }
    }
  });
  return path;
};

/** The shape of the selected text as an SVG path, from the point `origin`. */
export const getPdfSelectionPath = (
  layer: Element,
  range: Range,
  origin: { left: number; top: number },
): string => {
  const page = measurePdfPage(layer);
  const { selected, others } = getParts(getPdfSlices(range, page), page);
  const { em, turn } = page;
  const radius = Math.max(3, Math.min(6, CORNER * em));
  const regions = joinRegions(selected, others, em).map((region) => pad(region, others, em));
  snapEdges(regions, others, em);
  const { x, y } = pointToUpright(origin.left, origin.top, turn);
  const move = <T extends Box>(box: T): T => ({
    ...box,
    left: box.left - x,
    right: box.right - x,
    top: box.top - y,
    bottom: box.bottom - y,
  });
  return (
    regions.map((region) => boxPath(move(region), radius, turn)).join('') +
    joinLines(regions.map(move), others.map(move), page, radius)
  );
};

const painted = new WeakMap<Document, unknown[]>();

/** Draws the page's selection again if it changed. */
export const paintPdfSelection = (doc: Document) => {
  const shape = doc.querySelector<HTMLElement>('.pdf-selection');
  const layer = doc.querySelector('.textLayer');
  if (!shape || !layer) return;
  const selection = doc.getSelection();
  const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
  const { left, top, width, height } = layer.getBoundingClientRect();
  const { startContainer, startOffset, endContainer, endOffset } = range ?? {};
  const key = [startContainer, startOffset, endContainer, endOffset];
  if (range) key.push(left, top, width, height);
  const last = painted.get(doc);
  if (last?.length === key.length && key.every((value, i) => value === last[i])) return;
  painted.set(doc, key);

  shape.hidden = !range;
  if (!range) return;
  // From the shape's own corner: the layer can start to the left of it
  const path = getPdfSelectionPath(layer, range, shape.getBoundingClientRect());
  // An empty path would clip nothing, as when only a space is selected
  shape.hidden = !path;
  shape.style.clipPath = `path("${path}")`;
};

/**
 * Has a PDF page show its selection as one shape. The page's styles hide the
 * browser's boxes, but not on iOS and iPadOS, which draw their own whatever the
 * page says, so those are left to it.
 */
export const attachPdfSelection = (doc: Document) => {
  const os = getOSPlatform();
  const layer = doc.querySelector('.textLayer');
  if (!layer || os === 'ios' || (os === 'macos' && navigator.maxTouchPoints > 1)) return;
  const shape = doc.createElement('div');
  shape.className = 'pdf-selection';
  shape.hidden = true;
  shape.setAttribute('cfi-inert', '');
  // Not last: the link to the next section goes into the page's last element
  layer.before(shape);
  doc.addEventListener('selectionchange', () => paintPdfSelection(doc));
  // The selection stays when the page is zoomed
  new ResizeObserver(() => paintPdfSelection(doc)).observe(layer);
};
