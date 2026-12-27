// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { Book } from '@/types/book';
import { createBookshelf, defaultBookshelves } from '@/services/bookshelves/definitions';
import { evaluateBookshelves } from '@/services/bookshelves/evaluate';
import { presentBookshelf } from '@/services/bookshelves/presentation';
const books: Book[] = Array.from({ length: 30 }, (_, index) => ({
  hash: `${index}`,
  title: `Title ${index}`,
  author: 'Writer',
  groupName: index < 20 ? 'Fiction/Fantasy' : 'Other',
  format: 'EPUB',
  createdAt: index,
  updatedAt: index,
}));
describe('bookshelf presentation parity', () => {
  it.each([
    false,
    true,
  ])('falls back to recent reading for a manual order without a metadata sort (recursive %s)', (recursive) => {
    const definition = {
      ...createBookshelf('', 'default'),
      sort: {
        by: 'custom' as const,
        ascending: true,
        thenBy: 'none' as const,
        thenAscending: true,
      },
      ...(recursive && {
        customSortFallback: {
          by: 'custom' as const,
          ascending: true,
          thenBy: 'none' as const,
          thenAscending: true,
        },
      }),
      manualOrder: { 'none:': ['b:0'] },
    };
    const input = books.slice(0, 3).map((book) => ({ ...book, groupName: undefined }));
    expect(
      presentBookshelf(
        { definition, books: input, matching: 3, excluded: 0 },
        { libraryGroupBy: 'none' },
        'en',
      ).map((item) => ('hash' in item ? item.hash : item.id)),
    ).toEqual(['0', '2', '1']);
  });

  it.each([
    true,
    false,
  ])('naturally interleaves numbered groups and titles (ascending: %s)', (ascending) => {
    const numberedBooks: Book[] = [12, 1, 22, 3].map((index) => ({
      ...books[0]!,
      hash: `${index}`,
      title: `Volume ${index}`,
      groupName: index === 3 || index === 12 ? `Volume ${index}` : undefined,
    }));
    const expected = ['Volume 1', 'Volume 3', 'Volume 12', 'Volume 22'];
    for (const layout of ['grid', 'list', 'carousel'] as const) {
      const definition = {
        ...createBookshelf('', 'default'),
        layout,
        sort: { by: 'title' as const, ascending, thenBy: 'none' as const, thenAscending: true },
      };
      const result = evaluateBookshelves(numberedBooks, [definition], 'en')[0]!;
      const presented = presentBookshelf(result, { libraryGroupBy: 'group' }, 'en');

      expect(presented.map((item) => ('books' in item ? item.name : item.title))).toEqual(
        ascending ? expected : [...expected].reverse(),
      );
    }
  });

  it.each([
    true,
    false,
  ])('sorts subgroups by their own name among the books of a parent group (ascending: %s)', (ascending) => {
    const languageBooks: Book[] = (
      [
        ['Writing Systems', 'Languages'],
        ['Introduction to Linguistics', 'Languages'],
        ['Etymology', 'Languages'],
        ['Mandarin Basics', 'Languages/Chinese'],
        ['French Grammar', 'Languages/French'],
      ] as const
    ).map(([title, groupName], index) => ({ ...books[0]!, hash: `${index}`, title, groupName }));
    const expected = [
      'Chinese',
      'Etymology',
      'French',
      'Introduction to Linguistics',
      'Writing Systems',
    ];
    const definition = {
      ...createBookshelf('', 'default'),
      sort: { by: 'title' as const, ascending, thenBy: 'none' as const, thenAscending: true },
    };
    const result = evaluateBookshelves(languageBooks, [definition], 'en')[0]!;
    const presented = presentBookshelf(
      result,
      { libraryGroupBy: 'group' },
      'en',
      undefined,
      'languages',
      'Languages',
    );

    expect(presented.map((item) => ('books' in item ? item.displayName : item.title))).toEqual(
      ascending ? expected : [...expected].reverse(),
    );
  });

  it('applies global grouping to every shelf and layout while retaining all books', () => {
    for (const layout of ['grid', 'list', 'carousel'] as const) {
      const definition = { ...createBookshelf('', 'default'), layout };
      const result = evaluateBookshelves(books, [definition])[0]!;
      const presented = presentBookshelf(result, { libraryGroupBy: 'group' }, 'en');
      expect(presented).toHaveLength(2);
      expect(presented.flatMap((i) => ('books' in i ? i.books : [i]))).toHaveLength(30);
      const custom = {
        ...result,
        definition: { ...definition, id: crypto.randomUUID(), name: 'Custom' },
      };
      expect(presentBookshelf(custom, { libraryGroupBy: 'group' }, 'en')).toEqual(presented);
    }
  });
  it('uses independent grouping and drills into only that shelf’s filtered results', () => {
    const definition = {
      ...createBookshelf('Authors'),
      useGlobalGrouping: false,
      groupBy: 'author' as const,
    };
    const result = evaluateBookshelves(books.slice(0, 5), [definition])[0]!;
    const presented = presentBookshelf(result, { libraryGroupBy: 'none' }, 'en');
    expect(presented).toHaveLength(1);
    const group = presented[0]!;
    expect('books' in group && group.books).toHaveLength(5);
    expect(
      presentBookshelf(
        result,
        { libraryGroupBy: 'none' },
        'en',
        undefined,
        'id' in group ? group.id : '',
      ),
    ).toHaveLength(5);
    expect(
      presentBookshelf(
        { ...result, definition: { ...definition, groupBy: 'none' } },
        { libraryGroupBy: 'author' },
        'en',
      ),
    ).toEqual(result.books);
  });
  it('honors an explicit Default sort independently of legacy auto sort', () => {
    const definition = {
      ...createBookshelf('', 'default'),
      layout: 'list' as const,
      sort: {
        by: 'title' as const,
        ascending: true,
        thenBy: 'none' as const,
        thenAscending: false,
      },
    };
    const result = evaluateBookshelves(books, [definition], 'en')[0]!;
    expect(
      presentBookshelf(result, { libraryGroupBy: 'none', librarySortByAuto: true }, 'en'),
    ).toEqual(result.books);
    expect(
      defaultBookshelves({ libraryGroupBy: 'series', librarySortByAuto: true }).find(
        (s) => s.id === 'default',
      )!.sort.by,
    ).toBe('series');
    expect(
      defaultBookshelves({ libraryGroupBy: 'author' }).find((s) => s.id === 'default')!.sort.thenBy,
    ).toBe('series');
  });
  it('leaves all books represented when Default is disabled and another list shelf is enabled', () => {
    const defs = defaultBookshelves({}).map((s) => ({ ...s, enabled: false }));
    const results = evaluateBookshelves(books, [
      { ...createBookshelf('Custom'), layout: 'list' },
      ...defs,
    ]);
    expect(results).toHaveLength(1);
    expect(results[0]!.books).toHaveLength(30);
  });
  // #9685: parsing the dates again in every comparison made large libraries slow.
  it('reads the publication date of a grouped book once per sort', () => {
    let reads = 0;
    const dated = books.map((book, index) => ({
      ...book,
      author: `Writer ${index}`,
      metadata: {
        title: book.title,
        author: `Writer ${index}`,
        language: 'en',
        get published() {
          reads++;
          return `${1900 + ((index * 7) % 30)}-01-01`;
        },
      },
    }));
    const definition = {
      ...createBookshelf('', 'default'),
      sort: {
        by: 'published' as const,
        ascending: true,
        thenBy: 'none' as const,
        thenAscending: true,
      },
    };
    const result = evaluateBookshelves(dated, [definition], 'en')[0]!;
    // Out of order, so that the groups need many comparisons.
    result.books = [...dated];
    reads = 0;
    const groups = presentBookshelf(result, { libraryGroupBy: 'author' }, 'en');
    expect(groups.map((group) => 'books' in group && group.books[0]!.hash)).toEqual(
      [...books.keys()].sort((a, b) => ((a * 7) % 30) - ((b * 7) % 30)).map(String),
    );
    expect(reads).toBe(books.length);
  });
});
