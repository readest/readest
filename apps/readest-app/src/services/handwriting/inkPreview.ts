import type { BookNote } from '@/types/book';
import { boundsOf, isNoteShape } from './anchor';
import type { InkStroke } from './model';

/** A drawing by itself, off its page. */
export interface InkPreview {
  viewBox: string;
  /** Its size on a page, in CSS px. */
  width: number;
  height: number;
  strokes: { d: string; color: string; width: number; marker: boolean }[];
}

// What a page's width and a line of text come to, in CSS px. A note's strokes
// are in line heights, and the page their pen width is a part of is unknown.
const PAGE_WIDTH = 600;
const LINE = 20;
const NOTE_PEN = 1.8;
/** Height over width of a page that didn't say (A4). */
const PAGE_RATIO = Math.SQRT2;

/**
 * What a drawing looks like: the ink on its first page, or a margin note as it
 * was written. Null for marks on text, which say nothing without the text.
 */
export const inkPreviewOf = ({
  ink = [],
  inkMeta,
}: Pick<BookNote, 'ink' | 'inkMeta'>): InkPreview | null => {
  const first = ink[0];
  if (!first || (first.anchor ? !isNoteShape(first.shape) : first.page === undefined)) return null;
  const strokes = ink.filter(({ page, anchor }) => page === first.page && anchor === first.anchor);
  const isNote = !!first.anchor;
  const [x, y] = isNote ? [LINE, LINE] : [PAGE_WIDTH, PAGE_WIDTH * (inkMeta?.ratio ?? PAGE_RATIO)];
  const widthOf = ({ width, tool }: InkStroke) =>
    isNote && tool !== 'marker' ? NOTE_PEN : width * PAGE_WIDTH;

  const drawn = strokes.map((stroke) => ({
    ...stroke,
    points: stroke.points.map(([u, v]): [number, number] => [u * x, v * y]),
    width: widthOf(stroke),
  }));
  const box = boundsOf(drawn.flatMap(({ points }) => points));
  const pad = Math.max(...drawn.map(({ width }) => width)) / 2 + 1;
  const [width, height] = [box.width + 2 * pad, box.height + 2 * pad];
  const round = (n: number) => Math.round(n * 10) / 10;
  return {
    viewBox: [box.left - pad, box.top - pad, width, height].map(round).join(' '),
    width: round(width),
    height: round(height),
    strokes: drawn.map(({ points, color, width, tool }) => ({
      // A dot is a line with no length, which the round cap makes one.
      d: `M${[...points, ...(points.length > 1 ? [] : points)].map((p) => p.map(round).join(' ')).join('L')}`,
      color,
      width: round(width),
      marker: tool === 'marker',
    })),
  };
};

/**
 * The preview as an SVG image on white paper, in a data URL, so an exported
 * notes file shows the drawing without a file of its own. Null when the
 * drawing has no preview.
 */
export const inkPreviewDataUrl = (drawing: Pick<BookNote, 'ink' | 'inkMeta'>): string | null => {
  const preview = inkPreviewOf(drawing);
  if (!preview) return null;
  const { viewBox, width, height, strokes } = preview;
  const [x, y] = viewBox.split(' ');
  const paths = strokes.map(
    ({ d, color, width: strokeWidth, marker }) =>
      `<path d="${d}" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="${marker ? 'butt' : 'round'}"${marker ? ' opacity="0.45"' : ''}/>`,
  );
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${width}" height="${height}" fill="none" stroke-linejoin="round">` +
    `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="#fff"/>${paths.join('')}</svg>`;
  let binary = '';
  for (const byte of new TextEncoder().encode(svg)) binary += String.fromCharCode(byte);
  return `data:image/svg+xml;base64,${btoa(binary)}`;
};
