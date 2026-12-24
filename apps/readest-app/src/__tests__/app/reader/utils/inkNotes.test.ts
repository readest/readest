// @vitest-environment node
import { describe, expect, it } from 'vitest';

import samples from '@/__tests__/fixtures/data/handwriting.json';
import { InkNotes, type MarginNote, type NoteFrame } from '@/app/reader/utils/inkNotes';
import { boundsOf } from '@/services/handwriting/anchor';
import type { InkPoint, InkStroke } from '@/services/handwriting/model';

const UNIT = 20;
const written = samples[1]!.strokes.map((flat) =>
  flat.flatMap((x, i): InkPoint[] => (i % 2 ? [] : [[x, flat[i + 1]!]])),
);

/** The sample beside a line: `out` px from the text's edge and `down` px from the line's top. */
const strokesAt = (out: number, down: number, name = 'a'): InkStroke[] =>
  written.map((points, i) => ({
    id: `${name}${i}`,
    color: '#000',
    width: 0.002,
    shape: 'noteR',
    // The line's anchor is 5 units before the text's edge.
    edge: 5,
    points: points.map(([x, y]): InkPoint => [(x + out) / UNIT + 5, (y + down) / UNIT]),
  }));

const frame = (room: number, change: Partial<NoteFrame> = {}): NoteFrame => ({
  side: 'R',
  column: 0,
  edge: 700,
  limit: 700 + room,
  top: 100,
  unit: UNIT,
  bottom: 1000,
  ...change,
});
const note = (room: number, change: Partial<MarginNote> = {}): MarginNote => ({
  id: 'ink-a',
  strokes: strokesAt(20, 30),
  frame: frame(room),
  ...change,
});
const drawnAt = (dx: number, dy: number) =>
  written.map((points) => points.map(([x, y]) => [x + dx, y + dy]));
/** How many values each point has, so a missing stroke, point or pressure shows. */
const shape = (drawn: number[][][]) =>
  JSON.stringify(drawn.map((ink) => ink.map((point) => point.length)));
/** Whether `a` holds the points of `b`, all of them, give or take a rounding. */
const close = (a: number[][][], b: number[][][]) =>
  shape(a) === shape(b) &&
  a.every((ink, i) =>
    ink.every(([x, y], j) => Math.hypot(x! - b[i]![j]![0]!, y! - b[i]![j]![1]!) < 0.01),
  );

describe('margin notes', () => {
  it('shows a note where it was written while the margin has the room', () => {
    const [placed] = new InkNotes().place([note(400)], false, true);
    expect(placed!.scale).toBe(1);
    expect(close(placed!.points, drawnAt(720, 130))).toBe(true);
  });

  it('wraps it into a narrower margin, clear of the text and the edge', () => {
    const [placed] = new InkNotes().place([note(200)], false, true);
    const { left, width, height } = placed!.rect;
    expect(placed!.scale).toBe(1);
    expect(left).toBeGreaterThanOrEqual(709.9);
    expect(left + width).toBeLessThanOrEqual(890.1);
    expect(height).toBeGreaterThan(boundsOf(written.flat()).height * 1.5);
  });

  it('mirrors on the left', () => {
    const strokes = strokesAt(-500, 30).map((stroke) => ({ ...stroke, edge: 5 }));
    const left = note(200, { strokes, frame: frame(200, { side: 'L', edge: 300, limit: 100 }) });
    const { rect } = new InkNotes().place([left], false, true)[0]!;
    expect(rect.left).toBeGreaterThanOrEqual(109.9);
    expect(rect.left + rect.width).toBeLessThanOrEqual(290.1);
  });

  it('folds it to a mark beside its line when there is no room', () => {
    const [placed] = new InkNotes().place([note(40)], false, true);
    expect(placed).toMatchObject({ folded: true, points: [] });
    expect(placed!.rect).toEqual({ left: 704, top: 101, width: 18, height: 18 });
  });

  it('keeps a small tick in a narrow margin it fits', () => {
    const tick: InkStroke = {
      ...strokesAt(0, 0)[0]!,
      points: [
        [5.2, 0],
        [5.6, 0.6],
        [6.4, -0.4],
      ],
    };
    const [placed] = new InkNotes().place([note(40, { strokes: [tick] })], false, true);
    expect(placed!.folded).toBe(false);
  });

  it('keeps notes that were wrapped off each other and on the page', () => {
    const below = note(200, { id: 'ink-b', strokes: strokesAt(20, 60, 'b') });
    const low = frame(200, { top: 950 });
    const [a, b] = new InkNotes().place([below, note(200)], false, true);
    expect([a!.id, b!.id]).toEqual(['ink-a', 'ink-b']);
    expect(b!.rect.top).toBeGreaterThanOrEqual(a!.rect.top + a!.rect.height);
    expect(boundsOf(b!.points.flat()).top).toBeCloseTo(b!.rect.top, 5);

    const last = note(200, { id: 'ink-c', strokes: strokesAt(20, 0, 'c'), frame: low });
    const [alone] = new InkNotes().place([last], false, true);
    expect(alone!.rect.top + alone!.rect.height).toBeLessThanOrEqual(990.1);
    // With no room left on the page it folds rather than run off it.
    const all = new InkNotes().place([below, note(200), last], false, true);
    expect(all.map(({ folded }) => folded)).toEqual([false, false, true]);
  });

  it('folds a note taller than the page once it is wrapped, not cut off at its top', () => {
    const [tall] = new InkNotes().place([note(200)], false, true);
    const short = frame(200, { pageTop: 90, bottom: 90 + tall!.rect.height - 5 });
    const [placed] = new InkNotes().place([note(200, { frame: short })], false, true);
    expect(placed).toMatchObject({ folded: true, points: [] });
    // One that fits still moves up to stay on the page.
    const room = frame(200, { pageTop: 90, bottom: 90 + tall!.rect.height + 15 });
    const [moved] = new InkNotes().place([note(200, { frame: room })], false, true);
    expect(moved!.folded).toBe(false);
    expect(moved!.rect.top).toBeGreaterThanOrEqual(90);
  });

  it('moves a wrapped note that began over the first line down onto the page', () => {
    const at = frame(200, { pageTop: 100 });
    const high = note(200, { strokes: strokesAt(20, -60), frame: at });
    const [placed] = new InkNotes().place([high], false, true);
    expect(placed!.folded).toBe(false);
    expect(placed!.rect.top).toBeGreaterThanOrEqual(100);
    expect(boundsOf(placed!.points.flat()).top).toBeCloseTo(placed!.rect.top, 5);
    // One with the room it was written in stays where it was put.
    const [written] = new InkNotes().place([{ ...high, frame: frame(400) }], false, true);
    expect(written!.rect.top).toBeLessThan(100);
  });

  it('folds a note as it was written that one above it pushes off the page', () => {
    const [above] = new InkNotes().place([note(400, { wrap: 8 })], false, true);
    const end = above!.rect.top + above!.rect.height;
    const at = frame(400, { bottom: end + 20 });
    const wrapped = note(400, { wrap: 8, frame: at });
    const tick = strokesAt(20, 0, 'b').slice(0, 1);
    const below = note(400, {
      id: 'ink-b',
      strokes: tick,
      frame: { ...at, top: end + 20 - boundsOf(written[0]!).height - written[0]![0]![1] },
    });
    const [alone] = new InkNotes().place([below], false, true);
    expect(alone!.folded, 'it fits by itself').toBe(false);
    const placed = new InkNotes().place([wrapped, below], false, true);
    for (const { folded, rect } of placed) {
      expect(folded || rect.top + rect.height <= at.bottom! + 0.1).toBe(true);
    }
    expect(placed.map(({ folded }) => folded)).toEqual([false, true]);
  });

  it('leaves two notes as they were written, even where they touch', () => {
    const over = note(400, { id: 'ink-b', strokes: strokesAt(20, 40, 'b') });
    const [, b] = new InkNotes().place([note(400), over], false, true);
    expect(close(b!.points, drawnAt(720, 140))).toBe(true);
  });

  it('takes the width the reader set, in line heights', () => {
    const notes = new InkNotes();
    const [placed] = notes.place([note(400, { wrap: 8 })], false, true);
    expect(placed!.rect.width).toBeLessThanOrEqual(160.1);
  });

  describe('while drawing', () => {
    const word = boundsOf(written[0]!);
    const dash = (left: number, top: number): InkPoint[] => [
      [left, top],
      [left + 12, top],
    ];

    it('finds the note a stroke belongs to, by its side', () => {
      const notes = new InkNotes();
      const [placed] = notes.place([note(200)], true, true);
      const { left, top, width, height } = placed!.rect;
      const near = (x: number, y: number) => notes.near(boundsOf(dash(x, y)))?.id;
      expect(near(left + width + 20, top + 20)).toBe('ink-a');
      expect(near(left + 10, top + height + 20)).toBe('ink-a');
      expect(near(left + 10, top + height + 80)).toBeUndefined();
      expect(notes.near(boundsOf(dash(left + 10, top + height + 20)), true)).toBeNull();
    });

    it('stores a stroke drawn on a wrapped note so that it shows where it was drawn', () => {
      const notes = new InkNotes();
      const before = note(200);
      const [placed] = notes.place([before], true, true);
      const { left, top, height } = placed!.rect;
      const drawn = dash(left + word.width, top + height + 6);
      const points = notes.toNote(placed!, drawn);
      const added = { ...before.strokes[0]!, id: 'z', points };

      const after = { ...before, strokes: [...before.strokes, added] };
      const [again] = notes.place([after], true, true);
      expect(close([again!.points.at(-1)!], [drawn])).toBe(true);
      // The words written before stay where they are.
      expect(close(again!.points.slice(0, -1), placed!.points)).toBe(true);
    });

    it('lays the note out again once the pen is put away', () => {
      const notes = new InkNotes();
      const before = note(200);
      const [placed] = notes.place([before], true, true);
      const { left, width, top } = placed!.rect;
      const points = notes.toNote(placed!, dash(left + width + 40, top + 10));
      const after = {
        ...before,
        strokes: [...before.strokes, { ...before.strokes[0]!, id: 'z', points }],
      };
      const right = (drawing: boolean) => {
        const { rect } = notes.place([after], drawing, true)[0]!;
        return rect.left + rect.width;
      };
      expect(right(true)).toBeGreaterThan(890.1);
      expect(right(false)).toBeLessThanOrEqual(890.1);
    });
  });
});
