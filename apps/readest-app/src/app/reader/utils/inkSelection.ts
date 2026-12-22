import { boundsOf } from '@/services/handwriting/anchor';
import type { PageRect } from '@/services/handwriting/coords';
import { touches, type Seg } from '@/services/handwriting/editor';
import type { InkPoint } from '@/services/handwriting/model';
import { isOnScreen, overlaps, type InkLayer, type PlacedStroke } from './inkSheets';

/** How close (CSS px) a tap must land to a stroke to select it. */
const TAP_SLOP = 12;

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

/**
 * Ids of the strokes shown that a box holds or crosses, on whichever pages
 * they are. A box too small to be a drag is a tap, on the stroke there.
 */
export const inkInBox = (layers: InkLayer[], box: PageRect): string[] => {
  const { left, top } = box;
  const [right, bottom] = [left + box.width, top + box.height];
  const reach = Math.max(box.width, box.height) < TAP_SLOP ? TAP_SLOP : 0;
  const edges: Seg[] = [
    [left, top, right, top],
    [right, top, right, bottom],
    [right, bottom, left, bottom],
    [left, bottom, left, top],
  ];
  const holds = ([x, y]: InkPoint) => x >= left && x <= right && y >= top && y <= bottom;
  return shownStrokes(layers)
    .filter((stroke) => stroke.points.some(holds) || touches(stroke, [stroke.points], edges, reach))
    .map(({ id }) => id);
};

/** Selected ink, where it shows now. */
export interface InkSelection {
  /** The strokes that show; a selected one can have moved to another screen. */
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
  const strokes = shownStrokes(layers).filter(({ id }) => ids.includes(id));
  if (!strokes.length) return null;
  const boxes = strokes.map(({ points, width }) => {
    const { left, top, ...size } = boundsOf(points);
    return [
      left - width / 2,
      top - width / 2,
      left + size.width + width / 2,
      top + size.height + width / 2,
    ];
  });
  const left = Math.min(...boxes.map((b) => b[0]!));
  const top = Math.min(...boxes.map((b) => b[1]!));
  const rect = {
    left,
    top,
    width: Math.max(...boxes.map((b) => b[2]!)) - left,
    height: Math.max(...boxes.map((b) => b[3]!)) - top,
  };
  if (!overlaps(rect, cell)) return null;
  const { color } = strokes[0]!;
  return {
    ids: strokes.map(({ id }) => id),
    rect,
    ...(strokes.every((stroke) => stroke.color === color) && { color }),
    marker: strokes.every(({ tool }) => tool === 'marker'),
  };
};
