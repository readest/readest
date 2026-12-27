import type { InkPoint, InkStroke } from './model';

export interface AnchorBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * How a pinned stroke morphs when its content is laid out again, chosen from
 * the stroke's shape when it is drawn:
 *
 * - `flow`: a mark on words of one line: an underline, a strike-through, a
 *   circle. Each point keeps its position along the marked text and its offset
 *   from its line, so the mark follows the words across a re-wrap, split into
 *   one piece per line; a circle opens at the end of one and closes on the next.
 * - `box`: a circle, box or scribble over several lines, and over words from
 *   before those were `flow`. Fitted to the covered content's new box, keeping
 *   its shape and topology.
 * - `spanL` / `spanR`: a bracket or bar beside a paragraph. Stretched
 *   vertically to the lines beside it, kept at its distance from the text's
 *   left or right edge. Where they go on over the page it is cut in two, open
 *   at the end of one and closed on the next.
 * - `noteL` / `noteR`: a margin note left or right of the text. Its strokes
 *   share one character and are laid out together from the text's edge, wrapped
 *   when the margin is narrower than they were written (see inkNotes.ts). An
 *   app that doesn't know the shape places them as below.
 * - `link`: a line or arrow from text to other text, a margin note or the
 *   margin, and the arrow's head. Its ends stay on what they were drawn to
 *   (see InkStroke.to); an app that doesn't know the shape places it as below.
 * - none: ink beside text or on a part of a word, and margin notes from before
 *   the shape above. Moves rigidly with the nearest character and scales with
 *   the font.
 */
export type InkShape = 'flow' | 'box' | 'spanL' | 'spanR' | 'noteL' | 'noteR' | 'link';

export const isNoteShape = (shape: InkShape | undefined): shape is 'noteL' | 'noteR' =>
  shape === 'noteL' || shape === 'noteR';

const withPressure = (point: InkPoint, p: number | undefined): InkPoint =>
  p === undefined ? point : [point[0], point[1], p];

export const boundsOf = (points: InkPoint[]): AnchorBox => {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  return { left, top, width: right - left, height: bottom - top };
};

const union = (a: AnchorBox, b: AnchorBox): AnchorBox => {
  const left = Math.min(a.left, b.left);
  const top = Math.min(a.top, b.top);
  return {
    left,
    top,
    width: Math.max(a.left + a.width, b.left + b.width) - left,
    height: Math.max(a.top + a.height, b.top + b.height) - top,
  };
};

/**
 * A range's line boxes, in reading order, up to its first column break. A
 * range that wraps onto the next page continues at the top of another column;
 * stopping there keeps ink to the lines shown together, so it can't be
 * stretched across two pages. With `all`, the lines in the columns after it too.
 */
export const columnLines = (rects: AnchorBox[], all = false): AnchorBox[] => {
  const lines: AnchorBox[] = [];
  for (const r of rects) {
    if (!r.width && !r.height) continue;
    const last = lines[lines.length - 1];
    const breaks = last && r.top < last.top - r.height / 2;
    // A tall image on the line starts above it too, but doesn't end there.
    if (breaks && !(all && r.top + r.height <= last.top)) break;
    const sameLine =
      last &&
      Math.abs(r.top + r.height / 2 - (last.top + last.height / 2)) <
        Math.max(r.height, last.height) / 2;
    if (sameLine) lines[lines.length - 1] = union(last, r);
    else lines.push({ ...r });
  }
  return lines;
};

export const columnBox = (rects: AnchorBox[]): AnchorBox | null => {
  const lines = columnLines(rects);
  return lines.length ? lines.reduce(union) : null;
};

/** Even-odd test against the stroke's path, closed from its end back to its start. */
const insidePath = (x: number, y: number, path: InkPoint[]) => {
  let inside = false;
  for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
    const [xi, yi] = path[i]!;
    const [xj, yj] = path[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

/**
 * Points inside the area a stroke encloses, on a grid of at least 7 by 7 and no
 * more than `step` apart: what a circle or box marks.
 */
export const interiorSamples = (path: InkPoint[], step = Infinity): InkPoint[] => {
  const { left, top, width, height } = boundsOf(path);
  if (!width || !height) return [];
  const [columns, rows] = [width, height].map((size) => Math.max(7, Math.ceil(size / step)));
  const samples: InkPoint[] = [];
  for (let i = 1; i < columns!; i++) {
    for (let j = 1; j < rows!; j++) {
      const x = left + (width * i) / columns!;
      const y = top + (height * j) / rows!;
      if (insidePath(x, y, path)) samples.push([x, y]);
    }
  }
  return samples;
};

/** The morph for a new stroke, from its bounds, the line height and what it covers. */
export const classifyShape = (
  stroke: AnchorBox,
  lineHeight: number,
  covers: boolean,
): 'flow' | 'box' | 'span' | undefined => {
  if (covers) {
    return stroke.height <= lineHeight * 0.9 && stroke.width >= lineHeight * 1.5 ? 'flow' : 'box';
  }
  return stroke.height >= lineHeight * 2 && stroke.width <= stroke.height * 0.5
    ? 'span'
    : undefined;
};

/**
 * The morph to place a stroke with. Strokes carry their shape; without one,
 * a stroke bound to a single character is a rigid note and one bound to a
 * wider range is fitted to its box (how ink was pinned before shapes).
 */
export const effectiveShape = (
  shape: InkShape | undefined,
  singleCharacter: boolean,
): InkShape | undefined => shape ?? (singleCharacter ? undefined : 'box');

/** Rigid: offsets from a character's box in units of its height. */
export const toAnchorBox = (points: InkPoint[], box: AnchorBox): InkPoint[] =>
  points.map(([x, y, p]) =>
    withPressure([(x - box.left) / box.height, (y - box.top) / box.height], p),
  );

export const fromAnchorBox = (points: InkPoint[], box: AnchorBox): InkPoint[] =>
  points.map(([x, y, p]) => withPressure([box.left + x * box.height, box.top + y * box.height], p));

/** Box: normalized to the covered content's box. */
export const fitToBox = (points: InkPoint[], box: AnchorBox): InkPoint[] =>
  points.map(([x, y, p]) =>
    withPressure([(x - box.left) / box.width, (y - box.top) / box.height], p),
  );

export const fitFromBox = (points: InkPoint[], box: AnchorBox): InkPoint[] =>
  points.map(([u, v, p]) => withPressure([box.left + u * box.width, box.top + v * box.height], p));

const lineStarts = (lines: AnchorBox[]) => {
  const starts: number[] = [];
  let total = 0;
  for (const line of lines) {
    starts.push(total);
    total += line.width;
  }
  return { starts, total };
};

/**
 * Flow: [position along the text (0..1), offset from its line in line heights].
 * A flow mark is flat, so all of it belongs to the line it is nearest to.
 */
export const toFlow = (points: InkPoint[], lines: AnchorBox[]): InkPoint[] => {
  const { starts, total } = lineStarts(lines);
  const middle = points.reduce((sum, [, y]) => sum + y, 0) / points.length;
  const distance = (l: AnchorBox) => Math.abs(middle - (l.top + l.height / 2));
  let i = 0;
  for (let j = 1; j < lines.length; j++) if (distance(lines[j]!) < distance(lines[i]!)) i = j;
  const line = lines[i]!;
  return points.map(([x, y, p]) =>
    withPressure([(starts[i]! + x - line.left) / total, (y - line.top) / line.height], p),
  );
};

/**
 * Flow back onto the current lines; one polyline per line the mark now spans.
 * Where the mark breaks across lines, each piece runs to its line's edge.
 */
export const fromFlow = (points: InkPoint[], lines: AnchorBox[]): InkPoint[][] => {
  const { starts, total } = lineStarts(lines);
  const polylines: InkPoint[][] = [];
  let current = -1;
  let lastV = 0;
  for (const [t, v, p] of points) {
    const at = t * total;
    let i = 0;
    while (i + 1 < lines.length && at >= starts[i + 1]!) i++;
    const line = lines[i]!;
    if (i !== current) {
      const prev = lines[current];
      const forward = i > current;
      if (prev) {
        const edge = forward ? prev.left + prev.width : prev.left;
        polylines[polylines.length - 1]!.push([edge, prev.top + lastV * prev.height]);
      }
      polylines.push(
        prev ? [[forward ? line.left : line.left + line.width, line.top + v * line.height]] : [],
      );
      current = i;
    }
    polylines[polylines.length - 1]!.push(
      withPressure([line.left + at - starts[i]!, line.top + v * line.height], p),
    );
    lastV = v;
  }
  return polylines;
};

const distance = (a: InkPoint, b: InkPoint) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** How far a stroke's ends are apart. */
export const chordOf = (ink: InkPoint[]) => distance(ink[0]!, ink[ink.length - 1]!);

/** How near a stroke's points come to `to`. */
export const reachOf = (ink: InkPoint[], to: InkPoint) =>
  Math.min(...ink.map((point) => distance(point, to)));

/** How long a stroke is, all the way along it. */
export const lengthOf = (ink: InkPoint[]) =>
  ink.reduce((sum, point, i) => (i ? sum + distance(ink[i - 1]!, point) : 0), 0);

/** Whether a stroke leads from one place to another, rather than around or over one. */
export const isLine = (ink: InkPoint[]) => chordOf(ink) >= lengthOf(ink) * 0.55;

/**
 * The path that strokes make when, from the first, each goes on within `reach`
 * of where another ended and the last ends where the first began: a box in four
 * strokes. With the strokes it takes; null when it doesn't close, or is open
 * for much of its way, as two uprights of a letter are.
 */
export const closedPath = (strokes: InkPoint[][], reach: number) => {
  const [first, ...rest] = strokes;
  const path = [...first!];
  const used: InkPoint[][] = [];
  while (rest.length) {
    const end = path[path.length - 1]!;
    const gapOf = (ink: InkPoint[]) => reachOf([ink[0]!, ink[ink.length - 1]!], end);
    const next = rest.reduce((a, b) => (gapOf(b) < gapOf(a) ? b : a));
    if (gapOf(next) > reach) break;
    rest.splice(rest.indexOf(next), 1);
    used.push(next);
    path.push(...(distance(next[0]!, end) <= gapOf(next) ? next : [...next].reverse()));
    if (chordOf(path) <= reach) {
      const drawn = [first!, ...used].reduce((sum, ink) => sum + lengthOf(ink), 0);
      return lengthOf(path) + chordOf(path) < drawn * 1.25 ? { path, used } : null;
    }
  }
  return null;
};

/**
 * A link whose far end is now at `target`: turned and stretched between its
 * ends. It bows no further than it was drawn. What doesn't go from one end to
 * the other, a side of an arrow's head, turns with its end and keeps its size.
 * `slant` is the angle its line came to that end at, which gets smaller as a
 * bowed line gets longer.
 */
export const moveEnd = (
  ink: InkPoint[],
  [from, to]: [InkPoint, InkPoint],
  target: InkPoint,
  slant = 0,
): InkPoint[] => {
  const [was, now] = [distance(from, to), distance(from, target)];
  if (!was || !now) return ink;
  const [fromGap, toGap] = [reachOf(ink, from), reachOf(ink, to)];
  const isWhole = Math.max(fromGap, toGap) < was / 10;
  const [base, moved] = !isWhole && toGap < fromGap ? [to, target] : [from, from];
  const longer = now / was;
  const flatter = Math.min(longer, 1);
  const [along, across] = isWhole ? [longer, flatter] : [1, 1];
  const turned = isWhole
    ? 0
    : Math.atan2(Math.sin(slant) * flatter, Math.cos(slant) * longer) - slant;
  const way = Math.atan2(target[1] - from[1], target[0] - from[0]) + turned;
  const [ux, uy] = [(to[0] - from[0]) / was, (to[1] - from[1]) / was];
  const [vx, vy] = [Math.cos(way), Math.sin(way)];
  return ink.map(([x, y, p]) => {
    const [dx, dy] = [x - base[0], y - base[1]];
    const [a, b] = [(dx * ux + dy * uy) * along, (dy * ux - dx * uy) * across];
    return withPressure([moved[0] + a * vx - b * vy, moved[1] + a * vy + b * vx], p);
  });
};

/** Points every `step` along the path, so a flow mark can follow re-wrapped text. */
export const densify = (points: InkPoint[], step: number): InkPoint[] => {
  if (points.length < 2 || step <= 0) return points;
  const out: InkPoint[] = [points[0]!];
  for (let i = 1; i < points.length; i++) {
    const [x0, y0, p0] = points[i - 1]!;
    const [x1, y1, p1] = points[i]!;
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step));
    for (let k = 1; k <= n; k++) {
      const f = k / n;
      const point: InkPoint = [x0 + (x1 - x0) * f, y0 + (y1 - y0) * f];
      out.push(
        p0 === undefined || p1 === undefined ? point : [point[0], point[1], p0 + (p1 - p0) * f],
      );
    }
  }
  return out;
};

/** Span: [offset from the text edge in line heights, position down the lines (0..1)]. */
export const toSpan = (
  points: InkPoint[],
  box: AnchorBox,
  lineHeight: number,
  side: 'spanL' | 'spanR',
): InkPoint[] => {
  const edge = side === 'spanL' ? box.left : box.left + box.width;
  return points.map(([x, y, p]) =>
    withPressure([(x - edge) / lineHeight, (y - box.top) / box.height], p),
  );
};

/**
 * Span back beside the current lines, given the text's edge and the lines' top
 * and height in each column they are in; one polyline per column.
 */
export const fromSpan = (
  points: InkPoint[],
  columns: { edge: number; top: number; height: number }[],
  lineHeight: number,
): InkPoint[][] => {
  const starts = columns.map((_, i) => columns.slice(0, i).reduce((sum, c) => sum + c.height, 0));
  const total = columns.reduce((sum, { height }) => sum + height, 0);
  // Cut where one column ends and the next begins.
  const path = points.flatMap((point, i): InkPoint[] => {
    const last = points[i - 1];
    if (!last) return [point];
    const [v0, v1] = [last[1], point[1]];
    const cuts = starts
      .slice(1)
      .map((start) => (start / total - v0) / (v1 - v0))
      .filter((f) => f > 0 && f < 1)
      .sort((a, b) => a - b);
    return [
      ...cuts.map((f) =>
        withPressure(
          [last[0] + (point[0] - last[0]) * f, v0 + (v1 - v0) * f],
          point[2] === undefined || last[2] === undefined
            ? undefined
            : last[2] + (point[2] - last[2]) * f,
        ),
      ),
      point,
    ];
  });
  const pieces: InkPoint[][] = [];
  let current = -1;
  for (let k = 1; k < path.length; k++) {
    const middle = ((path[k - 1]![1] + path[k]![1]) / 2) * total;
    const i = Math.max(
      0,
      starts.findLastIndex((start) => middle >= start),
    );
    const { edge, top } = columns[i]!;
    const toColumn = ([u, v, p]: InkPoint) =>
      withPressure([edge + u * lineHeight, top + v * total - starts[i]!], p);
    if (i !== current) pieces.push([toColumn(path[k - 1]!)]);
    pieces.at(-1)!.push(toColumn(path[k]!));
    current = i;
  }
  return pieces;
};

/** A stroke bound to the content it marks. */
export interface PinnedInk {
  anchor: string;
  shape?: InkShape;
  edge?: number;
  to?: InkStroke['to'];
  points: InkPoint[];
  /** The drawing it joins, and how much smaller that shows than it was drawn. */
  joins?: { drawing: string; scale: number };
  /** Strokes drawn before that mean something else with this one, bound again. */
  changes?: InkStroke[];
}

/** Binds strokes to the content they mark. */
export interface InkAnchoring {
  /**
   * Pin page-normalized points to the content they mark, given the strokes
   * `near` them, oldest first, and which of those were drawn right before.
   */
  pin(
    points: InkPoint[],
    near?: readonly InkStroke[],
    burst?: ReadonlySet<string>,
  ): PinnedInk | null;
}
