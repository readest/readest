import { boundsOf } from '@/services/handwriting/anchor';
import type { PageRect } from '@/services/handwriting/coords';
import { segments, touches, type Seg } from '@/services/handwriting/editor';
import type { InkPoint } from '@/services/handwriting/model';
import { isOnScreen, type InkLayer, type PlacedStroke } from './inkSheets';

/** How close (CSS px) a tap must land to a stroke to select it. */
const TAP_SLOP = 12;

/** Whether a dragged box is too small to be a drag. */
export const isTap = ({ width, height }: PageRect) => Math.max(width, height) < TAP_SLOP;

/** The strokes shown, in viewport coordinates. */
const shownStrokes = (layers: InkLayer[]): PlacedStroke[] =>
  layers.filter(isOnScreen).flatMap(({ strokes, rect }) =>
    strokes
      .filter(({ screen }) => screen?.shown !== false)
      .map((stroke) => ({
        ...stroke,
        width: stroke.width * rect.width,
        points: stroke.points.map(
          ([x, y]): InkPoint => [rect.left + x * rect.width, rect.top + y * rect.height],
        ),
      })),
  );

/** Whether a box holds or crosses a stroke, or comes within `reach` of it. */
const meets = (box: PageRect, stroke: PlacedStroke, reach = 0) => {
  const { left, top } = box;
  const [right, bottom] = [left + box.width, top + box.height];
  const edges: Seg[] = [
    [left, top, right, top],
    [right, top, right, bottom],
    [right, bottom, left, bottom],
    [left, bottom, left, top],
  ];
  const holds = ([x, y]: InkPoint) => x >= left && x <= right && y >= top && y <= bottom;
  return stroke.points.some(holds) || touches(stroke, edges, reach);
};

/**
 * Ids of the strokes shown that a box holds or crosses, on whichever pages
 * they are. A box too small to be a drag is a tap, on the stroke there or the mark
 * of a folded note, also where that lies on the bracket the note is about.
 */
export const inkInBox = (layers: InkLayer[], box: PageRect): string[] => {
  const tap = isTap(box);
  const met = shownStrokes(layers).filter(
    (stroke) => (tap || !stroke.folded) && meets(box, stroke, tap ? TAP_SLOP : 0),
  );
  const marks = met.filter(({ folded }) => folded);
  return (marks.length ? marks : met).map(({ id }) => id);
};

/** Ids of the strokes shown within `reach` of a path in viewport coordinates. */
export const inkOnPath = (layers: InkLayer[], path: InkPoint[], reach: number): string[] => {
  const along = segments(path);
  const around = boundsOf(path);
  return shownStrokes(layers)
    .filter((stroke) => {
      const { left, top, width, height } = boundsOf(stroke.points);
      const near = reach + stroke.width / 2;
      return (
        !stroke.folded &&
        left - near <= around.left + around.width &&
        left + width + near >= around.left &&
        top - near <= around.top + around.height &&
        top + height + near >= around.top &&
        touches(stroke, along, reach)
      );
    })
    .map(({ id }) => id);
};

/** What a stroke covers, its width included. */
const inkBounds = ({ points, width }: PlacedStroke): PageRect => {
  const box = boundsOf(points);
  return {
    left: box.left - width / 2,
    top: box.top - width / 2,
    width: box.width + width,
    height: box.height + width,
  };
};

/** Selected ink, where it shows now. */
export interface InkSelection {
  /** The strokes that show; a selected one can have moved to another screen or scrolled off. */
  ids: string[];
  /** In viewport coordinates. */
  rect: PageRect;
  /** The color all of it has, if it has one. */
  color?: string;
  /** Whether it is marker ink only. */
  marker: boolean;
}

/** The strokes of `ids` that show in the cell; null when none do. */
export const inkSelectionOf = (
  layers: InkLayer[],
  ids: readonly string[],
  cell: PageRect,
): InkSelection | null => {
  if (!ids.length) return null;
  const strokes = shownStrokes(layers).filter(
    (stroke) => ids.includes(stroke.id) && meets(cell, stroke),
  );
  if (!strokes.length) return null;
  const boxes = strokes.map(inkBounds);
  const left = Math.min(...boxes.map((b) => b.left));
  const top = Math.min(...boxes.map((b) => b.top));
  const rect = {
    left,
    top,
    width: Math.max(...boxes.map((b) => b.left + b.width)) - left,
    height: Math.max(...boxes.map((b) => b.top + b.height)) - top,
  };
  const { color } = strokes[0]!;
  return {
    ids: strokes.map(({ id }) => id),
    rect,
    ...(strokes.every((stroke) => stroke.color === color) && { color }),
    marker: strokes.every(({ tool }) => tool === 'marker'),
  };
};
