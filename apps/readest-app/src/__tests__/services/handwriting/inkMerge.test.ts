// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { mergeInkNotes } from '@/services/handwriting/inkMerge';
import type { InkMeta, InkStroke } from '@/services/handwriting/model';
import type { BookNote } from '@/types/book';

const stroke = (id: string, t?: number, color = '#000'): InkStroke => ({
  id,
  color,
  width: 0.004,
  points: [[0.1, 0.2]],
  ...(t === undefined ? {} : { t }),
});

const drawing = (ink: InkStroke[], updatedAt: number, rest: Partial<BookNote> = {}): BookNote => ({
  id: 'ink-1',
  type: 'ink',
  cfi: 'epubcfi(/6/8!/4/2)',
  note: '',
  ink,
  inkMeta: {},
  createdAt: 1,
  updatedAt,
  ...rest,
});

const ids = (note: BookNote) => note.ink!.map((s) => s.id);

describe('mergeInkNotes', () => {
  it('keeps the strokes two devices drew on one drawing', () => {
    const a = drawing([stroke('s1', 5), stroke('s2', 10)], 10);
    const b = drawing([stroke('s1', 5), stroke('s3', 12)], 12);
    const merged = mergeInkNotes(a, b);
    expect(ids(merged)).toEqual(['s1', 's2', 's3']);
    expect(merged.updatedAt, 'a stamp newer than both, so it is pushed').toBeGreaterThan(12);
  });

  it('takes the later change of a stroke both changed', () => {
    const a = drawing([stroke('s1', 20, '#f00')], 20);
    const b = drawing([stroke('s1', 10, '#0f0')], 30);
    expect(mergeInkNotes(a, b).ink![0]!.color).toBe('#f00');
    expect(mergeInkNotes(b, a).ink![0]!.color).toBe('#f00');
  });

  it('keeps a stroke erased on the other device gone, and one restored since', () => {
    const erased = drawing([], 20, { inkMeta: { erased: { s1: 20, s2: 20 } } });
    const other = drawing([stroke('s1', 5), stroke('s2', 25)], 25);
    expect(ids(mergeInkNotes(erased, other))).toEqual(['s2']);
  });

  it('keeps only what was drawn after the whole drawing was deleted', () => {
    // Deleted from the sidebar: the strokes stay in the tombstone.
    const deleted = drawing([stroke('s1', 5)], 5, { deletedAt: 20 });
    const later = drawing([stroke('s1', 5), stroke('s2', 25)], 25);
    const merged = mergeInkNotes(deleted, later);
    expect(ids(merged)).toEqual(['s2']);
    expect(merged.deletedAt).toBeNull();
    // A third device with a stroke from before the deletion loses it too.
    const third = drawing([stroke('s0', 3)], 3);
    expect(ids(mergeInkNotes(merged, third))).toEqual(['s2']);

    const earlier = drawing([stroke('s1', 5), stroke('s3', 15)], 15);
    expect(mergeInkNotes(earlier, deleted).deletedAt).toBe(20);
  });

  it('deletes a drawing whose strokes were erased half on each device', () => {
    const a = drawing([stroke('s2', 1)], 20, { inkMeta: { erased: { s1: 20 } } });
    const b = drawing([stroke('s1', 1)], 22, { inkMeta: { erased: { s2: 22 } } });
    const merged = mergeInkNotes(a, b);
    expect(merged.ink).toEqual([]);
    expect(merged.deletedAt).toBeTruthy();
  });

  it('returns the winner with its own stamp when it already has everything', () => {
    const a = drawing([stroke('s1', 5)], 10);
    const b = drawing([stroke('s2', 12), stroke('s1', 5)], 12);
    expect(mergeInkNotes(a, b).updatedAt).toBe(12);
    // A sidebar deletion too, though its tombstone still holds the strokes.
    const deleted = { ...b, deletedAt: 30 };
    expect(mergeInkNotes(b, deleted)).toMatchObject({ updatedAt: 12, deletedAt: 30 });
  });

  // Both set right after a stamp ahead of their clocks, so one past it is the same.
  it('gives one width of two set at the same time', () => {
    const a = drawing([stroke('s1', 5)], 10, { inkMeta: { wrap: { width: 4, t: 10 } } });
    const b = drawing([stroke('s1', 5)], 10, { inkMeta: { wrap: { width: 8, t: 10 } } });
    expect(mergeInkNotes(a, b).inkMeta!.wrap).toEqual(mergeInkNotes(b, a).inkMeta!.wrap);
  });

  describe('with an app that saves a drawing whole', () => {
    const { inkMeta: _none, ...plain } = drawing([], 0);

    it('goes by the newer copy when neither side has stroke edits', () => {
      const a: BookNote = { ...plain, ink: [stroke('s1')], updatedAt: 10 };
      const b: BookNote = { ...plain, ink: [stroke('s2')], updatedAt: 12 };
      const merged = mergeInkNotes(a, b);
      expect(ids(merged)).toEqual(['s2']);
      expect(merged.updatedAt).toBe(12);
      expect(merged.inkMeta).toBeUndefined();
    });

    it('records what its newer copy erased and changed, so no device brings it back', () => {
      const ours = drawing([stroke('s1', 5), stroke('s2', 6)], 10, {
        inkMeta: { erased: { s0: 3 } },
      });
      const theirs: BookNote = { ...plain, ink: [stroke('s1', 5, '#f00')], updatedAt: 20 };
      const merged = mergeInkNotes(ours, theirs);
      expect(merged.ink).toEqual([stroke('s1', 20, '#f00')]);
      expect(merged.inkMeta!.erased).toEqual({ s0: 3, s2: 20 });
      const third = drawing([stroke('s1', 5), stroke('s2', 6), stroke('s3', 21)], 21);
      expect(ids(mergeInkNotes(third, merged))).toEqual(['s1', 's3']);
    });

    it('stamps the strokes it adds, so an older deletion leaves them', () => {
      const ours = drawing([stroke('s1', 5)], 10);
      const theirs: BookNote = { ...plain, ink: [stroke('s2')], updatedAt: 30 };
      const deleted = drawing([stroke('s1', 5)], 10, { deletedAt: 20 });
      expect(ids(mergeInkNotes(mergeInkNotes(ours, theirs), deleted))).toEqual(['s2']);
      expect(ids(mergeInkNotes(mergeInkNotes(ours, deleted), theirs))).toEqual(['s2']);
    });

    it('takes from its older copy only strokes nobody erased', () => {
      const ours = drawing([stroke('s1', 5)], 20, { inkMeta: { erased: { s2: 15 } } });
      const theirs: BookNote = { ...plain, ink: [stroke('s2'), stroke('s3')], updatedAt: 10 };
      expect(ids(mergeInkNotes(ours, theirs))).toEqual(['s1', 's3']);
    });
  });

  it('gives one result whatever the order copies meet in', () => {
    let seed = 7;
    const random = (n: number) =>
      Math.floor(((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x80000000) * n);
    const copy = (): BookNote => {
      const ink: InkStroke[] = [];
      const inkMeta: InkMeta = {};
      for (let i = 0; i < 6; i++) {
        if (random(3)) ink.push(stroke(`s${i}`, 1 + random(6), `#${random(3)}`));
        if (!random(4)) (inkMeta.erased ??= {})[`s${i}`] = 1 + random(6);
      }
      if (!random(4)) inkMeta.cleared = 1 + random(4);
      const deletedAt = random(4) ? null : 1 + random(6);
      return drawing(ink, 10 + random(4), { inkMeta, deletedAt });
    };
    const state = ({ ink, inkMeta, deletedAt }: BookNote) => ({
      ink,
      erased: inkMeta!.erased ?? {},
      cleared: inkMeta!.cleared,
      deleted: !!deletedAt,
    });
    // Merged with itself by way of another stamp, for the state a copy stands for.
    const settled = (note: BookNote) => mergeInkNotes(note, copy());
    for (let i = 0; i < 2000; i++) {
      const [a, b, c] = [settled(copy()), settled(copy()), settled(copy())];
      expect(state(mergeInkNotes(a, b))).toEqual(state(mergeInkNotes(b, a)));
      expect(state(mergeInkNotes(mergeInkNotes(a, b), c))).toEqual(
        state(mergeInkNotes(a, mergeInkNotes(b, c))),
      );
      const ab = mergeInkNotes(a, b);
      expect(mergeInkNotes(ab, b).updatedAt, 'nothing left to push').toBe(ab.updatedAt);
    }
  });
});
