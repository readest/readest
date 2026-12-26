// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { Book } from '@/types/book';
import type { SystemSettings } from '@/types/settings';
import {
  createBookshelf,
  DEFAULT_BOOKSHELF_ID,
  resolveBookshelfLayout,
} from '@/services/bookshelves/definitions';
import { readBookshelves } from '@/services/bookshelves/state';
import { matchBookshelves } from '@/services/bookshelves/evaluate';
import { DEFAULT_SYSTEM_SETTINGS } from '@/services/constants';
import { buildBookshelfRows } from '@/app/library/components/BookshelfStream';
import { layoutMasonry } from '@/app/library/components/BookshelfMasonry';

const book: Book = {
  hash: 'a',
  title: 'A',
  author: 'Writer',
  format: 'EPUB',
  createdAt: 1,
  updatedAt: 1,
};

describe('Masonry library view (#8264)', () => {
  it('lays out grid and list shelves as masonry and keeps carousels', () => {
    for (const layout of ['grid', 'list'] as const)
      expect(resolveBookshelfLayout({ ...createBookshelf('A'), layout }, 'masonry')).toBe(
        'masonry',
      );
    expect(resolveBookshelfLayout(createBookshelf('A'), 'masonry')).toBe('carousel');
  });

  it('keeps the Default shelf stored as grid so it stays valid on every client', () => {
    const settings = { ...DEFAULT_SYSTEM_SETTINGS, libraryViewMode: 'masonry' } as SystemSettings;
    const shelf = readBookshelves(settings).find((s) => s.id === DEFAULT_BOOKSHELF_ID)!;
    expect(shelf.layout).toBe('grid');
    expect(matchBookshelves([book], [shelf]).get(DEFAULT_BOOKSHELF_ID)).toEqual([book]);
  });

  it('streams a masonry shelf as one row after its heading', () => {
    const rows = buildBookshelfRows(
      [{ definition: { ...createBookshelf('M', 'm'), layout: 'masonry' }, items: [book] }],
      3,
      true,
    );
    expect(rows.map((row) => [row.key, row.type, row.hasImport])).toEqual([
      ['m:heading', 'heading', undefined],
      ['m:masonry', 'masonry', true],
    ]);
  });
});

describe('layoutMasonry', () => {
  it('stacks each item under the shortest column, the first one on ties', () => {
    const layout = layoutMasonry(['a', 'b', 'c', 'd'], [100, 50, 80, 30], 2, new Map(), 0);
    expect(layout.items).toEqual([
      { column: 0, top: 0, height: 100 },
      { column: 1, top: 0, height: 50 },
      { column: 1, top: 50, height: 80 },
      { column: 0, top: 100, height: 30 },
    ]);
    expect(layout.height).toBe(130);
  });

  it('estimates unmeasured items from the measured ones', () => {
    const layout = layoutMasonry(['a', 'b', 'c'], [100, 300, undefined], 3, new Map(), 50);
    expect(layout.items[2]).toEqual({ column: 2, top: 0, height: 200 });
    expect(layoutMasonry(['a'], [undefined], 3, new Map(), 50).items[0]!.height).toBe(50);
  });

  it('keeps a measured item in its column when an item above it changes height', () => {
    const columns = new Map<string, number>();
    const keys = ['a', 'b', 'c', 'd'];
    layoutMasonry(keys, [100, 100, 100, undefined], 2, columns, 0);
    // A late cover makes `a` taller: `c` stays under it instead of jumping
    // to the other column; `d`, never measured, still takes the shortest one.
    const layout = layoutMasonry(keys, [300, 100, 100, undefined], 2, columns, 0);
    expect(layout.items[2]).toEqual({ column: 0, top: 300, height: 100 });
    expect(layout.items[3]).toEqual({ column: 1, top: 100, height: 500 / 3 });
  });
});
