// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { mergeInkNotes } from '@/services/handwriting/inkMerge';
import type { InkStroke } from '@/services/handwriting/model';
import { splitSpreadInk } from '@/services/handwriting/spreadInk';
import type { BookNote } from '@/types/book';

// Two pages side by side, the right one shorter: ink on them used to be stored
// as fractions of the box around both, under the page being read.
const pages = [
  { index: 2, rect: { left: 100, top: 50, width: 400, height: 600 } },
  { index: 3, rect: { left: 500, top: 100, width: 400, height: 500 } },
];
const cfiOf = (index: number) => `epubcfi(/6/${2 * index + 2})`;
const stroke = (id: string, points: InkStroke['points'], page?: number): InkStroke => ({
  id,
  color: '#000',
  width: 0.01,
  points,
  ...(page !== undefined && { page }),
});
const note = (ink: InkStroke[], change: Partial<BookNote> = {}): BookNote => ({
  id: 'ink-1',
  type: 'ink',
  cfi: cfiOf(2),
  page: 3,
  text: '',
  note: '',
  ink,
  createdAt: 1,
  updatedAt: 10,
  ...change,
});
const onScreen = ({ page, points }: InkStroke) => {
  const { rect } = pages.find(({ index }) => index === page)!;
  return points.map(([x, y]) => [rect.left + x * rect.width, rect.top + y * rect.height]);
};

describe('ink drawn across two pages', () => {
  it('goes to the page it is over, where it shows now', () => {
    const left = stroke(
      'l',
      [
        [0.1, 0.5],
        [0.2, 0.5],
      ],
      2,
    );
    const right = stroke(
      'r',
      [
        [0.6, 0.5],
        [0.7, 0.6],
      ],
      2,
    );
    const [converted] = splitSpreadInk([note([left, right])], 2, pages, cfiOf, 100);
    const [l, r] = converted!.ink!;

    expect([l, r]).toMatchObject([
      { id: 'l', page: 2, space: 'page', width: 0.02 },
      { id: 'r', page: 3, space: 'page', width: 0.02 },
    ]);
    // The box around both pages is 800 x 600 at (100, 50).
    expect(onScreen(l!)).toEqual([
      [180, 350],
      [260, 350],
    ]);
    expect(onScreen(r!)).toEqual([
      [580, 350],
      [660, 410],
    ]);
    // Merged by stroke from now on, and newer than what is synced.
    expect(converted).toMatchObject({ inkMeta: {}, updatedAt: 100, page: 3, cfi: cfiOf(2) });
  });

  it('names the page of its first stroke', () => {
    const right = stroke('r', [
      [0.6, 0.5],
      [0.7, 0.6],
    ]);
    const [converted] = splitSpreadInk([note([right])], 2, pages, cfiOf, 100);
    expect(converted).toMatchObject({ page: 4, cfi: cfiOf(3) });
  });

  it('keeps ink of the page not being read on that page, as it shows alone', () => {
    const own = stroke(
      'o',
      [
        [0.1, 0.5],
        [0.9, 0.5],
      ],
      3,
    );
    const [converted] = splitSpreadInk([note([own])], 2, pages, cfiOf, 100);
    expect(converted!.ink).toEqual([{ ...own, space: 'page' }]);
  });

  it('happens once, and only to ink on these pages', () => {
    const notes = [
      note([stroke('l', [[0.1, 0.5]], 2)]),
      note([stroke('x', [[0.1, 0.5]], 7)], { id: 'ink-2', cfi: cfiOf(7) }),
      note([stroke('d', [[0.1, 0.5]], 2)], { id: 'ink-3', deletedAt: 5 }),
      note([], { id: 'hl', type: 'annotation' }),
    ];
    const once = splitSpreadInk(notes, 2, pages, cfiOf, 100);
    expect(once.slice(1).every((n, i) => n === notes[i + 1])).toBe(true);
    expect(splitSpreadInk(once, 2, pages, cfiOf, 200)).toBe(once);
    expect(splitSpreadInk(once, 3, pages, cfiOf, 200)).toBe(once);
  });

  // Since v0.12.20 a pen's width is stored smaller once what it draws on is over
  // 600 px wide. One of the sizes it offers, as it is, was drawn on a phone's page.
  describe('or on a narrow page on its own (#10085)', () => {
    const drawn = (change: Partial<InkStroke>, createdAt = Date.UTC(2026, 11, 30)) => {
      const pen = stroke('p', [[0.6, 0.4]], 2);
      const marker = { ...stroke('m', [[0.8, 0.5]], 2), tool: 'marker' as const, width: 0.03 };
      return note([{ ...pen, ...change }, marker], { createdAt });
    };
    const pagesOf = (old: BookNote) =>
      splitSpreadInk([old], 2, pages, cfiOf, 100)[0]!.ink!.map(({ page }) => page);

    it('stays where it was drawn on that page, a marker used with the pen too', () => {
      const old = drawn({ width: 0.006 });
      const [converted] = splitSpreadInk([old], 2, pages, cfiOf, 100);
      expect(converted!.ink).toEqual(old.ink!.map((s) => ({ ...s, space: 'page' })));
    });

    it('is told from ink across two pages, whose pen is stored finer', () => {
      expect(pagesOf(drawn({ width: (0.006 * 600) / 1360 }))).toEqual([3, 3]);
    });

    it('is not told from it in ink from v0.12.16, which stored every width as it is', () => {
      expect(pagesOf(drawn({ width: 0.006 }, Date.UTC(2026, 9, 20)))).toEqual([3, 3]);
    });
  });

  // A second device opens the book, and converts its copy, before it pulls what
  // was done on the first one.
  describe('on a second device, later', () => {
    const old = note([stroke('a', [[0.1, 0.5]], 2), stroke('b', [[0.6, 0.5]], 2)]);
    const convert = (now: number) => splitSpreadInk([old], 2, pages, cfiOf, now)[0]!;
    const first = convert(40);
    const second = convert(100);
    const both = (a: BookNote, b: BookNote) => [mergeInkNotes(a, b), mergeInkNotes(b, a)];

    it('keeps erased ink gone', () => {
      const erased = { ...first, ink: [first.ink![0]!], inkMeta: { erased: { b: 50 } } };
      for (const merged of both({ ...erased, updatedAt: 50 }, second)) {
        expect(merged.ink!.map(({ id }) => id)).toEqual(['a']);
      }
    });

    it('keeps ink where it was moved to', () => {
      const moved = { ...first.ink![0]!, points: [[0.9, 0.9]] as InkStroke['points'], t: 50 };
      const edited = { ...first, ink: [moved, first.ink![1]!], updatedAt: 50 };
      for (const merged of both(edited, second)) expect(merged.ink![0]).toEqual(moved);
    });

    it('takes the place of the copy that was not converted', () => {
      for (const merged of both(old, second)) expect(merged.ink).toEqual(second.ink);
      for (const merged of both({ ...old, inkMeta: {} }, second)) {
        expect(merged.ink).toEqual(second.ink);
      }
    });
  });
});
