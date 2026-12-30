import type { BookNote } from '@/types/book';
import { nextBooknoteStamp } from '@/utils/booknoteStamp';
import { boundsOf } from './anchor';
import type { PageRect } from './coords';
import { HANDWRITING_WIDTHS, roundPoints, type InkPoint, type InkStroke } from './model';
import { sectionOf } from './persistence';

export interface ShownPage {
  /** Its section index. */
  index: number;
  rect: PageRect;
}

/** Around pages shown side by side. */
export const boxAround = (rects: PageRect[]): PageRect => {
  const left = Math.min(...rects.map((r) => r.left));
  const top = Math.min(...rects.map((r) => r.top));
  return {
    left,
    top,
    width: Math.max(...rects.map((r) => r.left + r.width)) - left,
    height: Math.max(...rects.map((r) => r.top + r.height)) - top,
  };
};

/** Since v0.12.20 a pen's width is stored smaller on what is over PEN_MAX_SCALING_WIDTH wide. */
const PEN_WIDTHS_CAPPED_AT = Date.UTC(2026, 10, 5);

/**
 * Whether a drawing without `space` was made on a narrow page on its own, as on
 * a phone: its pen has one of the sizes offered, as it is. Two pages side by side
 * are wider than that. So is a large page on its own, which can't be told from two.
 */
const isFromNarrowPage = ({ ink, createdAt }: BookNote) =>
  createdAt >= PEN_WIDTHS_CAPPED_AT &&
  !!ink?.some(
    ({ tool, space, width }) =>
      !tool && !space && HANDWRITING_WIDTHS.some((offered) => offered === width),
  );

/**
 * Ink from before strokes named their own page (`space`), in the two pages
 * shown. What is stored for the page being read, `current`, used to be drawn
 * over both pages as one: each stroke goes to the page it is over, where it
 * shows now, unless it was drawn on a narrow page on its own.
 * What is stored for the other page didn't show here: it stays as it shows
 * there. No stroke gets a new time: another device may have erased or moved it
 * since. The same list comes back when there is nothing to convert.
 */
export const splitSpreadInk = (
  notes: BookNote[],
  current: number,
  pages: ShownPage[],
  cfiOf: (sectionIndex: number) => string,
  now = Date.now(),
): BookNote[] => {
  const both = boxAround(pages.map(({ rect }) => rect));
  const convert = (stroke: InkStroke, index: number, isPlaced: boolean): InkStroke => {
    const changed = { ...stroke, space: 'page' as const };
    if (isPlaced || index !== current) return changed;
    const x = (u: number) => both.left + u * both.width;
    const y = (v: number) => both.top + v * both.height;
    const { left, width } = boundsOf(stroke.points);
    const off = ({ rect }: ShownPage) =>
      Math.abs(x(left + width / 2) - rect.left - rect.width / 2) - rect.width / 2;
    const { rect, index: page } = pages.reduce((a, b) => (off(b) < off(a) ? b : a));
    return {
      ...changed,
      page,
      width: (stroke.width * both.width) / rect.width,
      points: roundPoints(
        stroke.points.map(([u, v, p]): InkPoint => {
          const at: InkPoint = [(x(u) - rect.left) / rect.width, (y(v) - rect.top) / rect.height];
          return p === undefined ? at : [at[0], at[1], p];
        }),
      ),
    };
  };

  let found = false;
  const converted = notes.map((note) => {
    if (note.type !== 'ink' || note.deletedAt || !note.ink?.length) return note;
    const pageOf = (stroke: InkStroke) => stroke.page ?? sectionOf(note.cfi);
    const isOld = (stroke: InkStroke) =>
      !stroke.space && pages.some(({ index }) => index === pageOf(stroke));
    if (!note.ink.some(isOld)) return note;
    found = true;
    const isPlaced = isFromNarrowPage(note);
    const ink = note.ink.map((stroke) =>
      isOld(stroke) ? convert(stroke, pageOf(stroke)!, isPlaced) : stroke,
    );
    const first = pageOf(ink[0]!)!;
    return {
      ...note,
      ink,
      inkMeta: { ...note.inkMeta },
      page: first + 1,
      cfi: cfiOf(first),
      updatedAt: nextBooknoteStamp(note, now),
    };
  });
  return found ? converted : notes;
};
