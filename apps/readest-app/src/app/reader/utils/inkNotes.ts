import { boundsOf } from '@/services/handwriting/anchor';
import type { PageRect } from '@/services/handwriting/coords';
import { wrapInk } from '@/services/handwriting/inkWords';
import type { InkPoint, InkStroke } from '@/services/handwriting/model';

/** Where a margin note goes: beside its line, from the text's edge out. In viewport CSS px. */
export interface NoteFrame {
  side: 'L' | 'R';
  /** Which column of the section's text it is beside. */
  column: number;
  /** The text's edge on the note's side, and where the margin ends. */
  edge: number;
  limit: number;
  /** The top of the line it is beside, and that line's height, a note's unit. */
  top: number;
  unit: number;
  /** Where the page starts and ends; none in a scrolled view. */
  pageTop?: number;
  bottom?: number;
}

export interface MarginNote {
  /** The drawing it is. */
  id: string;
  strokes: InkStroke[];
  frame: NoteFrame;
  /** The width the reader set, in units. */
  wrap?: number;
}

/** A margin note where it shows now. */
export interface PlacedNote extends MarginNote {
  /** In viewport coordinates; a folded note's is its mark. */
  rect: PageRect;
  scale: number;
  folded: boolean;
  /** Each stroke's points in viewport coordinates; none when folded. */
  points: InkPoint[][];
}

/** How a note is laid out in the margin it has. */
interface Layout {
  key: string;
  strokes: InkStroke[];
  /** How far each stroke is moved, before scaling. */
  moves: Map<string, [number, number]>;
  scale: number;
  /** What the moved, scaled strokes are shifted by, from the frame's edge and top. */
  x: number;
  y: number;
  /** How far it is pushed off a note above it or up onto the page. */
  down: number;
  folded: boolean;
  /** Whether the notes above it leave no room for it on the page; it is folded then too. */
  crowded: boolean;
  /** Whether it shows other than as written. */
  relaid: boolean;
  /** Whether strokes joined it since it was laid out. */
  drawnOn: boolean;
}

/** Space (CSS px) kept between a note that was laid out again and the text, the edge and other notes. */
const GAP = 10;
/** A margin with less room than this folds a note that doesn't fit it. */
const MIN_ROOM = 90;
/** The mark of a folded note. */
const MARK_SIZE = 18;
/** How near (CSS px) a stroke is to the note it belongs to; more for a large hand. */
const REACH = { x: 60, y: 34 };

const at = (x: number, y: number, p: number | undefined): InkPoint =>
  p === undefined ? [x, y] : [x, y, p];

/** A note's stroke from the text's edge and the top of its line, in CSS px. */
const asWritten = ({ points, edge = 0 }: InkStroke, unit: number) =>
  points.map(([x, y, p]) => at((x - edge) * unit, y * unit, p));

const apart = (a: number, aSize: number, b: number, bSize: number) =>
  Math.max(a - b - bSize, b - a - aSize, 0);

/** The margin a note has, in CSS px. */
export const roomOf = ({ edge, limit }: NoteFrame) => Math.abs(limit - edge) - 2 * GAP;

/**
 * The margin notes of one section. A note shows as written while the margin
 * has the room, and is wrapped by words, or folded to a mark, when it doesn't.
 * While drawing, a note keeps the layout it has: a word being written must not
 * jump to the next line.
 */
export class InkNotes {
  private layouts = new Map<string, Layout>();
  private placed: PlacedNote[] = [];
  /** How the words that the last stroke joined were moved. */
  private joined: { id: string; move: [number, number] } | null = null;

  place(notes: MarginNote[], drawing: boolean, byWords: boolean): PlacedNote[] {
    const above = new Map<string, { bottom: number; relaid: boolean }>();
    this.placed = notes
      .map((note) => {
        const layout = this.layoutOf(note, drawing, byWords);
        const points = toViewport(note, layout);
        return { note, layout, points, box: boundsOf(points.flat()) };
      })
      .sort((a, b) => a.box.top - b.box.top)
      .map(({ note, layout, points, box }): PlacedNote => {
        const { side, column, pageTop = -Infinity, bottom: end = Infinity } = note.frame;
        const last = above.get(`${column}${side}`) ?? { bottom: -Infinity, relaid: false };
        if (!drawing) {
          // Two notes as they were written never move each other.
          let top = box.top;
          if (layout.relaid || last.relaid) top = Math.max(top, last.bottom + GAP);
          // One laid out again stays on the page, moving up from its end if it must.
          if (layout.relaid) {
            top = Math.max(last.bottom, pageTop, Math.min(top, end - box.height - GAP));
          }
          layout.down = top - box.top;
          layout.crowded = top + box.height > end && (layout.relaid || top > box.top);
        }
        if (layout.folded || layout.crowded) {
          return { ...note, rect: markOf(note), scale: 1, folded: true, points: [] };
        }
        const { down, scale } = layout;
        above.set(`${column}${side}`, {
          bottom: Math.max(last.bottom, box.top + down + box.height),
          relaid: layout.relaid || !!down,
        });
        return {
          ...note,
          rect: { ...box, top: box.top + down },
          scale,
          folded: false,
          points: down ? points.map((ink) => ink.map(([x, y, p]) => at(x, y + down, p))) : points,
        };
      });
    const ids = new Set(notes.map(({ id }) => id));
    for (const id of this.layouts.keys()) if (!ids.has(id)) this.layouts.delete(id);
    return this.placed;
  }

  /** The note that a stroke drawn at `ink` belongs to; only one it is inside of when `inside`. */
  near(ink: PageRect, inside = false): PlacedNote | null {
    const [x, y] = [ink.left + ink.width / 2, ink.top + ink.height / 2];
    let best: PlacedNote | null = null;
    let nearest = 1;
    for (const note of this.placed) {
      if (note.folded) continue;
      const { left, top, width, height } = note.rect;
      const [dx, dy] = [apart(x, 0, left, width), apart(y, 0, top, height)];
      const distance = inside
        ? Math.max(dx, dy)
        : Math.max(
            dx / Math.max(REACH.x, 2 * ink.height),
            dy / Math.max(REACH.y, 1.5 * ink.height),
          );
      if (distance < nearest) [nearest, best] = [distance, note];
    }
    return best;
  }

  /**
   * Points drawn on a note as the note stores them. They join it through its
   * nearest stroke, so the strokes it has never change for a new one.
   */
  toNote(note: PlacedNote, points: InkPoint[]): InkPoint[] {
    const layout = this.layouts.get(note.id)!;
    const ink = boundsOf(points);
    let move: [number, number] = [0, 0];
    let nearest = Infinity;
    note.points.forEach((stroke, i) => {
      const box = boundsOf(stroke);
      // A word is nearer along its line than from the line above.
      const distance = Math.hypot(
        apart(ink.left, ink.width, box.left, box.width),
        2 * apart(ink.top, ink.height, box.top, box.height),
      );
      if (distance > nearest) return;
      nearest = distance;
      move = layout.moves.get(note.strokes[i]!.id)!;
    });
    this.joined = { id: note.id, move };
    const { edge, top, unit } = note.frame;
    const { x: dx, y: dy, down, scale } = layout;
    return points.map(([x, y, p]) =>
      at(
        ((x - edge - dx) / scale - move[0]) / unit + (note.strokes[0]!.edge ?? 0),
        ((y - top - dy - down) / scale - move[1]) / unit,
        p,
      ),
    );
  }

  /**
   * Where the end of a line that leads to a note is now. It is stored as that
   * note stores its own points, and goes with the stroke nearest to it as
   * written, or with the mark of a folded note. Null when there is no such note.
   */
  pointOn({ anchor, edge, at: [x, y] }: Omit<NonNullable<InkStroke['to']>, 'ends'>) {
    const gapTo = ({ points }: InkStroke) => {
      const box = boundsOf(points);
      return Math.hypot(apart(x, 0, box.left, box.width), apart(y, 0, box.top, box.height));
    };
    // More than one note can be bound to the same character, also on both its sides.
    const [nearest] = this.placed
      .filter(({ strokes: [first] }) => first!.anchor === anchor && first!.edge === edge)
      .flatMap((note) => note.strokes.map((stroke) => ({ note, stroke, gap: gapTo(stroke) })))
      .sort((a, b) => a.gap - b.gap);
    if (!nearest) return null;
    const { note, stroke } = nearest;
    const { side, edge: textEdge, top, unit } = note.frame;
    if (note.folded) {
      const { left, width, height, top: markTop } = note.rect;
      return [side === 'R' ? left : left + width, markTop + height / 2] satisfies InkPoint;
    }
    const { x: dx, y: dy, down, scale, moves } = this.layouts.get(note.id)!;
    const move = moves.get(stroke.id)!;
    return [
      textEdge + dx + ((x - (edge ?? 0)) * unit + move[0]) * scale,
      top + dy + down + (y * unit + move[1]) * scale,
    ] satisfies InkPoint;
  }

  private layoutOf(note: MarginNote, drawing: boolean, byWords: boolean): Layout {
    const { id, strokes, wrap } = note;
    const { side, unit, edge, limit, bottom } = note.frame;
    const key = [side, unit.toFixed(1), Math.abs(limit - edge).toFixed(1), bottom, wrap].join();
    const kept = this.layouts.get(id);
    if (kept?.key === key) {
      const same =
        strokes.length === kept.strokes.length &&
        strokes.every((stroke, i) => stroke === kept.strokes[i]);
      if (same && (drawing || !kept.drawnOn)) return kept;
      if (drawing) {
        const move = this.joined?.id === id ? this.joined.move : ([0, 0] as [number, number]);
        for (const stroke of strokes) {
          if (!kept.moves.has(stroke.id)) kept.moves.set(stroke.id, move);
        }
        return Object.assign(kept, { strokes, drawnOn: true });
      }
    }
    const layout = layOut(note, key, byWords);
    this.layouts.set(id, layout);
    return layout;
  }
}

const layOut = (note: MarginNote, key: string, byWords: boolean): Layout => {
  const { strokes, frame, wrap } = note;
  const { side, unit } = frame;
  const ink = strokes.map((stroke) => asWritten(stroke, unit));
  const { left, width } = boundsOf(ink.flat());
  // How far out from the text it starts and ends.
  const [start, end] = side === 'R' ? [left, left + width] : [-left - width, -left];
  const layout: Layout = {
    key,
    strokes,
    moves: new Map(strokes.map(({ id }) => [id, [0, 0]])),
    scale: 1,
    x: 0,
    y: 0,
    down: 0,
    folded: false,
    crowded: false,
    relaid: false,
    drawnOn: false,
  };
  const room = roomOf(frame);
  if (!wrap && end <= room + 2 * GAP) return layout;
  if (room < MIN_ROOM && width > room) return { ...layout, folded: true };
  const wrapped = wrapInk(ink, Math.min(wrap ? wrap * unit : Infinity, room), {
    always: !!wrap,
    byWords,
  });
  const out = Math.max(GAP, Math.min(start, GAP + room - wrapped.width));
  return {
    ...layout,
    moves: new Map(strokes.map(({ id }, i) => [id, wrapped.moves[i]!])),
    scale: wrapped.scale,
    x: (side === 'R' ? out : -out - wrapped.width) - wrapped.left * wrapped.scale,
    y: wrapped.top * (1 - wrapped.scale),
    relaid: true,
  };
};

const toViewport = ({ strokes, frame }: MarginNote, { moves, scale, x: left, y: top }: Layout) =>
  strokes.map((stroke) => {
    const [dx, dy] = moves.get(stroke.id)!;
    return asWritten(stroke, frame.unit).map(([x, y, p]) =>
      at(frame.edge + left + (x + dx) * scale, frame.top + top + (y + dy) * scale, p),
    );
  });

/** The mark of a folded note, beside the line the note is beside. */
const markOf = ({ frame }: MarginNote): PageRect => {
  const { side, edge, limit, top, unit } = frame;
  const out = Math.max(0, Math.min(4, Math.abs(limit - edge) - MARK_SIZE));
  return {
    left: side === 'R' ? edge + out : edge - out - MARK_SIZE,
    top: top + (unit - MARK_SIZE) / 2,
    width: MARK_SIZE,
    height: MARK_SIZE,
  };
};

/** A folded note's mark: a scribble the size of its place, and its pen width, in viewport px. */
export const foldMark = ({ rect: { left, top, width, height } }: PlacedNote) => {
  const steps = 7;
  const points = Array.from(
    { length: steps },
    (_, i): InkPoint => [
      left + 2 + ((width - 4) * i) / (steps - 1),
      top + height * (i % 2 ? 0.28 : 0.72),
    ],
  );
  return { points, width: 2 };
};
