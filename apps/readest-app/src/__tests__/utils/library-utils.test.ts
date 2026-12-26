// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import {
  parseAuthors,
  createBookGroups,
  createWithinGroupSorter,
  createGroupSorter,
  getGroupSortValue,
  getBookSortValue,
  compareSortValues,
  createBookSorter,
  ensureLibrarySortByType,
  ensureLibrarySecondarySortByType,
  ensureLibraryGroupByType,
  resolveEffectivePrimarySort,
  resolveEffectiveSecondarySort,
  findGroupById,
  getGroupDisplayName,
  expandBookshelfSelection,
  selectDownloadableBooks,
  selectAbsOfflineBooks,
  canRemoveFromDeviceOnly,
  buildGroupNameUpdatedAt,
  resolveCurrentShelfBooks,
  withTimeRemainingLast,
  getCalibreGroupColumns,
} from '../../app/library/utils/libraryUtils';
import { Book, BooksGroup, ReadingStatus } from '../../types/book';
import { LibraryGroupByType, LibrarySortByType } from '../../types/settings';
import { BookMetadata, CalibreCustomColumn } from '@/libs/document';

// Helper to create mock books with minimal required fields
const createMockBook = (
  overrides: Partial<Omit<Book, 'metadata'> & { metadata?: Partial<BookMetadata> }> = {},
): Book => ({
  hash: `hash-${Math.random().toString(36).substr(2, 9)}`,
  format: 'EPUB',
  title: 'Test Book',
  author: 'Test Author',
  createdAt: Date.now(),
  updatedAt: Date.now(),
  ...overrides,
  metadata: { ...overrides.metadata } as BookMetadata,
});

describe('parseAuthors', () => {
  it('should return single author as array', () => {
    expect(parseAuthors('John Smith')).toEqual(['John Smith']);
  });

  it('should split authors by comma', () => {
    expect(parseAuthors('John Smith, Jane Doe')).toEqual(['John Smith', 'Jane Doe']);
  });

  it('should split authors by ampersand', () => {
    expect(parseAuthors('John Smith & Jane Doe')).toEqual(['John Smith', 'Jane Doe']);
  });

  it('should split authors by "and"', () => {
    expect(parseAuthors('John Smith and Jane Doe')).toEqual(['John Smith', 'Jane Doe']);
  });

  it('should handle mixed separators', () => {
    expect(parseAuthors('John Smith, Jane Doe & Bob Wilson')).toEqual([
      'John Smith',
      'Jane Doe',
      'Bob Wilson',
    ]);
  });

  it('should handle "and" with commas', () => {
    expect(parseAuthors('John Smith, Jane Doe, and Bob Wilson')).toEqual([
      'John Smith',
      'Jane Doe',
      'Bob Wilson',
    ]);
  });

  it('should trim whitespace from author names', () => {
    expect(parseAuthors('  John Smith  ,  Jane Doe  ')).toEqual(['John Smith', 'Jane Doe']);
  });

  it('should return empty array for empty string', () => {
    expect(parseAuthors('')).toEqual([]);
  });

  it('should return empty array for whitespace only', () => {
    expect(parseAuthors('   ')).toEqual([]);
  });

  it('should handle single author with extra spaces', () => {
    expect(parseAuthors('  John Smith  ')).toEqual(['John Smith']);
  });

  // #7863: stores and calibre often fill dc:creator as "Last, First".
  it('should keep one name written last name first', () => {
    expect(parseAuthors('Hale, Tessa')).toEqual(['Hale, Tessa']);
    expect(parseAuthors('Le Guin, Ursula K.')).toEqual(['Le Guin, Ursula K.']);
    expect(parseAuthors('Tolkien, J. R. R.')).toEqual(['Tolkien, J. R. R.']);
    expect(parseAuthors('Doyle, Arthur Conan')).toEqual(['Doyle, Arthur Conan']);
    expect(parseAuthors('García Márquez, Gabriel')).toEqual(['García Márquez, Gabriel']);
  });

  it('should split three one-word names in the join Readest writes', () => {
    expect(parseAuthors('Plato, Homer, and Virgil')).toEqual(['Plato', 'Homer', 'Virgil']);
  });

  it('should split names written last name first at "and" and "&"', () => {
    expect(parseAuthors('Hale, Tessa and Doe, John')).toEqual(['Hale, Tessa', 'Doe, John']);
    expect(parseAuthors('Hale, Tessa & Jane Doe')).toEqual(['Hale, Tessa', 'Jane Doe']);
  });

  it('should still split two full names at a comma', () => {
    expect(parseAuthors('J.K. Rowling, Stephen King')).toEqual(['J.K. Rowling', 'Stephen King']);
    expect(parseAuthors('Stephen King, J.K. Rowling')).toEqual(['Stephen King', 'J.K. Rowling']);
    expect(parseAuthors('村上春树, 林少华')).toEqual(['村上春树', '林少华']);
    expect(parseAuthors('Plato, Tessa Hale y Stephen King')).toEqual([
      'Plato',
      'Tessa Hale y Stephen King',
    ]);
  });
});

describe('createBookGroups', () => {
  describe('groupBy: none', () => {
    it('should return all books as flat list', () => {
      const books = [
        createMockBook({ hash: '1', title: 'Book 1' }),
        createMockBook({ hash: '2', title: 'Book 2' }),
      ];

      const result = createBookGroups(books, LibraryGroupByType.None);

      expect(result).toHaveLength(2);
      expect(result.every((item) => 'format' in item)).toBe(true);
    });

    it('should filter out deleted books', () => {
      const books = [
        createMockBook({ hash: '1', title: 'Book 1' }),
        createMockBook({ hash: '2', title: 'Book 2', deletedAt: Date.now() }),
      ];

      const result = createBookGroups(books, LibraryGroupByType.None);

      expect(result).toHaveLength(1);
    });
  });

  describe('groupBy: series', () => {
    it('should group books by series name', () => {
      const books = [
        createMockBook({ hash: '1', title: 'Book 1', metadata: { series: 'Series A' } }),
        createMockBook({ hash: '2', title: 'Book 2', metadata: { series: 'Series A' } }),
        createMockBook({ hash: '3', title: 'Book 3', metadata: { series: 'Series B' } }),
      ];

      const result = createBookGroups(books, LibraryGroupByType.Series);

      const groups = result.filter((item): item is BooksGroup => 'books' in item);
      expect(groups).toHaveLength(2);

      const seriesA = groups.find((g) => g.name === 'Series A');
      expect(seriesA?.books).toHaveLength(2);

      const seriesB = groups.find((g) => g.name === 'Series B');
      expect(seriesB?.books).toHaveLength(1);
    });

    it('should leave books without series as ungrouped items', () => {
      const books = [
        createMockBook({ hash: '1', title: 'Book 1', metadata: { series: 'Series A' } }),
        createMockBook({ hash: '2', title: 'Book 2' }), // No series
        createMockBook({ hash: '3', title: 'Book 3', metadata: {} }), // Empty metadata
      ];

      const result = createBookGroups(books, LibraryGroupByType.Series);

      const groups = result.filter((item): item is BooksGroup => 'books' in item);
      const ungrouped = result.filter((item): item is Book => 'format' in item);

      expect(groups).toHaveLength(1);
      expect(ungrouped).toHaveLength(2);
    });

    it('should handle empty series string as ungrouped', () => {
      const books = [
        createMockBook({ hash: '1', title: 'Book 1', metadata: { series: '' } }),
        createMockBook({ hash: '2', title: 'Book 2', metadata: { series: '  ' } }),
      ];

      const result = createBookGroups(books, LibraryGroupByType.Series);

      const groups = result.filter((item): item is BooksGroup => 'books' in item);
      const ungrouped = result.filter((item): item is Book => 'format' in item);

      expect(groups).toHaveLength(0);
      expect(ungrouped).toHaveLength(2);
    });

    it('should set group updatedAt to most recent book', () => {
      const books = [
        createMockBook({
          hash: '1',
          title: 'Book 1',
          metadata: { series: 'Series A' },
          updatedAt: 1000,
        }),
        createMockBook({
          hash: '2',
          title: 'Book 2',
          metadata: { series: 'Series A' },
          updatedAt: 2000,
        }),
      ];

      const result = createBookGroups(books, LibraryGroupByType.Series);
      const group = result.find((item): item is BooksGroup => 'books' in item);

      expect(group?.updatedAt).toBe(2000);
    });
  });

  describe('groupBy: author', () => {
    it('should group books by author', () => {
      const books = [
        createMockBook({ hash: '1', title: 'Book 1', author: 'Author A' }),
        createMockBook({ hash: '2', title: 'Book 2', author: 'Author A' }),
        createMockBook({ hash: '3', title: 'Book 3', author: 'Author B' }),
      ];

      const result = createBookGroups(books, LibraryGroupByType.Author);

      const groups = result.filter((item): item is BooksGroup => 'books' in item);
      expect(groups).toHaveLength(2);

      const authorA = groups.find((g) => g.name === 'Author A');
      expect(authorA?.books).toHaveLength(2);
    });

    it('should place book in multiple groups for multiple authors', () => {
      const books = [
        createMockBook({ hash: '1', title: 'Book 1', author: 'John Smith, Jane Doe' }),
      ];

      const result = createBookGroups(books, LibraryGroupByType.Author);

      const groups = result.filter((item): item is BooksGroup => 'books' in item);
      expect(groups).toHaveLength(2);

      const john = groups.find((g) => g.name === 'John Smith');
      const jane = groups.find((g) => g.name === 'Jane Doe');

      expect(john?.books).toHaveLength(1);
      expect(jane?.books).toHaveLength(1);
      expect(john?.books[0]?.hash).toBe(jane?.books[0]?.hash);
    });

    it('should group a "Last, First" author as one author (#7863)', () => {
      const books = [createMockBook({ hash: '1', title: 'Book 1', author: 'Hale, Tessa' })];

      const result = createBookGroups(books, LibraryGroupByType.Author);

      const groups = result.filter((item): item is BooksGroup => 'books' in item);
      expect(groups.map((g) => g.name)).toEqual(['Hale, Tessa']);
    });

    it('should split two authors joined by a bare comma in a Malayalam book (#7863)', () => {
      const books = [createMockBook({ hash: '1', author: 'ബഷീർ, തകഴി', primaryLanguage: 'ml' })];

      const result = createBookGroups(books, LibraryGroupByType.Author);

      const groups = result.filter((item): item is BooksGroup => 'books' in item);
      expect(groups.map((g) => g.name)).toEqual(['ബഷീർ', 'തകഴി']);
    });

    // foliate-js gives several dc:creators as an array, which BookMetadata's type leaves out.
    const asCreators = (names: string[]) =>
      names.map((name) => ({ name })) as unknown as BookMetadata['author'];

    // The stored author joins separate creators in the book's language.
    it.each([
      ['de', 'Tessa Hale und Stephen King', ['Tessa Hale', 'Stephen King']],
      ['es', 'Tessa Hale y Stephen King', ['Tessa Hale', 'Stephen King']],
      ['es', 'Tessa Hale e Isabel Allende', ['Tessa Hale', 'Isabel Allende']],
      ['de', 'Hale, Tessa und King, Stephen', ['Hale, Tessa', 'King, Stephen']],
      ['es', 'José Ortega y Gasset y Julián Marías', ['José Ortega y Gasset', 'Julián Marías']],
    ])('should split a %s book stored as "%s" into its creators', (lang, author, creators) => {
      const books = [
        createMockBook({
          hash: '1',
          author,
          primaryLanguage: lang,
          metadata: { author: asCreators(creators) },
        }),
      ];

      const result = createBookGroups(books, LibraryGroupByType.Author);

      const groups = result.filter((item): item is BooksGroup => 'books' in item);
      expect(groups.map((g) => g.name)).toEqual(creators);
    });

    it('should keep one creator whose name holds the conjunction', () => {
      const books = [
        createMockBook({
          hash: '1',
          author: 'José Ortega y Gasset',
          primaryLanguage: 'es',
          metadata: { author: 'José Ortega y Gasset' },
        }),
      ];

      const result = createBookGroups(books, LibraryGroupByType.Author);

      const groups = result.filter((item): item is BooksGroup => 'books' in item);
      expect(groups.map((g) => g.name)).toEqual(['José Ortega y Gasset']);
    });

    it("should group by the user's author edit over the file's creators", () => {
      const books = [
        createMockBook({
          hash: '1',
          author: 'Tessa Hale',
          primaryLanguage: 'de',
          metadata: { author: asCreators(['Tessa Hale', 'Stephen King']) },
        }),
      ];

      const result = createBookGroups(books, LibraryGroupByType.Author);

      const groups = result.filter((item): item is BooksGroup => 'books' in item);
      expect(groups.map((g) => g.name)).toEqual(['Tessa Hale']);
    });

    // #8237: calibre writes each author as "Last, First" in its own dc:creator.
    it.each([
      [
        'en',
        'Lindgren, Astrid and Le Guin, Ursula Kroeber',
        ['Lindgren, Astrid', 'Le Guin, Ursula Kroeber'],
      ],
      ['sv', 'Lindgren, Astrid och Wikland, Ilon', ['Lindgren, Astrid', 'Wikland, Ilon']],
      ['ja', 'Murakami, Haruki、Rubin, Jay', ['Murakami, Haruki', 'Rubin, Jay']],
    ])('should keep each "Last, First" creator of a %s book as one author', (lang, author, creators) => {
      const books = [
        createMockBook({
          hash: '1',
          author,
          primaryLanguage: lang,
          metadata: { author: asCreators(creators) },
        }),
      ];

      const result = createBookGroups(books, LibraryGroupByType.Author);

      const groups = result.filter((item): item is BooksGroup => 'books' in item);
      expect(groups.map((g) => g.name)).toEqual(creators);
    });

    // An EPUB's lone dc:creator, or the name an OPDS feed gives, is one person.
    it.each([
      ['sv', 'Lindgren, Astrid'],
      ['en', 'Le Guin, Ursula Kroeber'],
      ['ja', 'Murakami, Haruki'],
    ])('should keep a %s EPUB\'s one creator "%s" as one author', (lang, name) => {
      const asObject = { name } as unknown as BookMetadata['author'];
      for (const creator of [name, asObject]) {
        const books = [
          createMockBook({
            hash: '1',
            author: name,
            primaryLanguage: lang,
            metadata: { author: creator },
          }),
        ];

        const result = createBookGroups(books, LibraryGroupByType.Author);

        const groups = result.filter((item): item is BooksGroup => 'books' in item);
        expect(groups.map((g) => g.name)).toEqual([name]);
      }
    });

    it('should keep a MOBI creator record "Lindgren, Astrid" as one author', () => {
      const books = [
        createMockBook({
          hash: '1',
          format: 'MOBI',
          author: 'Lindgren, Astrid',
          primaryLanguage: 'sv',
          metadata: { author: asCreators(['Lindgren, Astrid']) },
        }),
      ];

      const result = createBookGroups(books, LibraryGroupByType.Author);

      const groups = result.filter((item): item is BooksGroup => 'books' in item);
      expect(groups.map((g) => g.name)).toEqual(['Lindgren, Astrid']);
    });

    // A PDF's Author (or its one XMP entry), a comic's Writer and an Audiobookshelf
    // author are free text that often lists several people.
    it.each([
      ['PDF', 'John Smith, Jane Doe'],
      ['PDF', asCreators(['John Smith, Jane Doe'])],
      ['CBZ', 'John Smith, Jane Doe'],
      ['ABS', 'John Smith, Jane Doe'],
    ] as const)('should still split a %s author "John Smith, Jane Doe"', (format, creator) => {
      const books = [
        createMockBook({
          hash: '1',
          format,
          author: 'John Smith, Jane Doe',
          metadata: { author: creator as BookMetadata['author'] },
        }),
      ];

      const result = createBookGroups(books, LibraryGroupByType.Author);

      const groups = result.filter((item): item is BooksGroup => 'books' in item);
      expect(groups.map((g) => g.name)).toEqual(['John Smith', 'Jane Doe']);
    });

    it('should still split an EPUB creator holding CJK names at the comma', () => {
      const books = [
        createMockBook({
          hash: '1',
          author: '村上春树, 林少华',
          primaryLanguage: 'zh',
          metadata: { author: '村上春树, 林少华' },
        }),
      ];

      const result = createBookGroups(books, LibraryGroupByType.Author);

      const groups = result.filter((item): item is BooksGroup => 'books' in item);
      expect(groups.map((g) => g.name)).toEqual(['村上春树', '林少华']);
    });

    it('should leave books without author as ungrouped', () => {
      const books = [
        createMockBook({ hash: '1', title: 'Book 1', author: 'Author A' }),
        createMockBook({ hash: '2', title: 'Book 2', author: '' }),
        createMockBook({ hash: '3', title: 'Book 3', author: '   ' }),
      ];

      const result = createBookGroups(books, LibraryGroupByType.Author);

      const groups = result.filter((item): item is BooksGroup => 'books' in item);
      const ungrouped = result.filter((item): item is Book => 'format' in item);

      expect(groups).toHaveLength(1);
      expect(ungrouped).toHaveLength(2);
    });
  });

  describe('groupBy: group', () => {
    it('should return books as-is (group mode handled elsewhere)', () => {
      const books = [
        createMockBook({ hash: '1', title: 'Book 1' }),
        createMockBook({ hash: '2', title: 'Book 2' }),
      ];

      const result = createBookGroups(books, LibraryGroupByType.Group);

      // Group mode just returns filtered books - actual grouping is in generateBookshelfItems
      expect(result).toHaveLength(2);
    });
  });

  describe('groupBy: tag and subject', () => {
    it('groups normalized tags and every supported subject metadata shape', () => {
      const tagged = createMockBook({ hash: 'tagged', tags: [' Fiction ', 'Favorite', 'Fiction'] });
      const untagged = createMockBook({ hash: 'untagged', tags: ['  '] });

      const tagResult = createBookGroups([tagged, untagged], LibraryGroupByType.Tag);
      const tagGroups = tagResult.filter((item): item is BooksGroup => 'books' in item);
      const standalone = tagResult.filter((item): item is Book => 'format' in item);

      expect(tagGroups.map(({ name }) => name)).toEqual(['Fiction', 'Favorite']);
      expect(
        tagGroups.every(({ books }) => books.map(({ hash }) => hash).join() === 'tagged'),
      ).toBe(true);
      expect(standalone.map(({ hash }) => hash)).toEqual(['untagged']);

      const scalar = createMockBook({ hash: 'scalar', metadata: { subject: 'History' } });
      const array = createMockBook({
        hash: 'array',
        metadata: { subject: ['History', 'Science'] },
      });
      const contributors = createMockBook({
        hash: 'contributors',
        metadata: {
          subject: [{ name: { en: 'Science' } }, { name: { en: 'Biography' } }],
        },
      });

      const subjectGroups = createBookGroups(
        [scalar, array, contributors],
        LibraryGroupByType.Subject,
      ).filter((item): item is BooksGroup => 'books' in item);

      expect(subjectGroups.find(({ name }) => name === 'History')?.books).toHaveLength(2);
      expect(subjectGroups.find(({ name }) => name === 'Science')?.books).toHaveLength(2);
      expect(subjectGroups.find(({ name }) => name === 'Biography')?.books).toHaveLength(1);
    });

    it('groups explicitly assigned reading statuses', () => {
      const unread = createMockBook({ hash: 'unread', readingStatus: 'unread' });
      const finished = createMockBook({ hash: 'finished', readingStatus: 'finished' });
      const onHold = createMockBook({ hash: 'on-hold', readingStatus: 'abandoned' });

      const result = createBookGroups([unread, finished, onHold], LibraryGroupByType.Status);
      const groups = result.filter((item): item is BooksGroup => 'books' in item);

      expect(groups.map(({ name }) => name)).toEqual(['unread', 'finished', 'abandoned']);
      expect(groups.map(({ displayName }) => displayName)).toEqual([
        'Unread',
        'Finished',
        'On hold',
      ]);
      expect(groups.every(({ books }) => books.length > 0)).toBe(true);
    });

    // Reading status is an optional annotation, not a lifecycle field: nothing
    // stamps it at import, and opening a book *clears* 'unread' back to
    // undefined. Keying the grouping off it alone dropped every never-opened
    // book out of the shelf entirely (55% of a real 750-book library) and left
    // "Unread" holding only books someone had manually re-marked (1 of 750).
    // Status grouping must partition the shelf: every book lands in exactly one
    // bucket, and nothing is left standalone.
    it('partitions every book into exactly one status group', () => {
      const books = [
        createMockBook({ hash: 'never-opened' }),
        createMockBook({ hash: 'marked-unread', readingStatus: 'unread' }),
        createMockBook({ hash: 'in-progress', progress: [10, 100] }),
        createMockBook({ hash: 'marked-reading', readingStatus: 'reading' }),
        createMockBook({ hash: 'done', readingStatus: 'finished', progress: [100, 100] }),
        createMockBook({ hash: 'parked', readingStatus: 'abandoned', progress: [30, 100] }),
      ];

      const result = createBookGroups(books, LibraryGroupByType.Status);
      const groups = result.filter((item): item is BooksGroup => 'books' in item);
      const standalone = result.filter((item): item is Book => 'format' in item);

      expect(standalone).toEqual([]);
      expect(groups.flatMap(({ books: b }) => b).length).toBe(books.length);
      expect(
        Object.fromEntries(
          groups.map(({ name, books: b }) => [name, b.map(({ hash }) => hash).sort()]),
        ),
      ).toEqual({
        // A never-opened book reads as unread to a user, and the app already
        // treats 'unread' as "not started" by clearing it on first open.
        unread: ['marked-unread', 'never-opened'],
        reading: ['in-progress', 'marked-reading'],
        finished: ['done'],
        abandoned: ['parked'],
      });
    });

    it('labels every reading status with its shipped translation key', () => {
      const books = (['unread', 'reading', 'finished', 'abandoned'] as ReadingStatus[]).map(
        (readingStatus) => createMockBook({ hash: readingStatus, readingStatus }),
      );

      const groups = createBookGroups(books, LibraryGroupByType.Status).filter(
        (item): item is BooksGroup => 'books' in item,
      );

      // Keys that already exist in every public/locales/<lang>/translation.json.
      expect(groups.map(({ displayName }) => displayName)).toEqual([
        'Unread',
        'Reading',
        'Finished',
        'On hold',
      ]);
    });

    it('flags status groups as localized so the UI translates them', () => {
      const statusGroups = createBookGroups(
        [createMockBook({ readingStatus: 'abandoned' })],
        LibraryGroupByType.Status,
      ).filter((item): item is BooksGroup => 'books' in item);

      expect(statusGroups.map(({ localized }) => localized)).toEqual([true]);
    });

    // Opening an 'unread' book clears its status to `undefined` (readerStore),
    // so the books a user is actually reading carry no explicit status. Without
    // deriving the bucket they'd all fall out of the grouping as loose items,
    // which is exactly the shelf #1010 asks for.
    it('derives the reading group from progress when no status is set', () => {
      const inProgress = createMockBook({ hash: 'in-progress', progress: [10, 100] });
      const neverOpened = createMockBook({ hash: 'never-opened' });

      const result = createBookGroups([inProgress, neverOpened], LibraryGroupByType.Status);
      const groups = result.filter((item): item is BooksGroup => 'books' in item);

      expect(groups.map(({ name, displayName }) => [name, displayName])).toEqual([
        ['reading', 'Reading'],
        // Never opened: no progress to derive from, so it falls to Unread.
        ['unread', 'Unread'],
      ]);
      expect(groups[0]!.books.map(({ hash }) => hash)).toEqual(['in-progress']);
      expect(groups[1]!.books.map(({ hash }) => hash)).toEqual(['never-opened']);
    });

    it('lets an explicit status win over derived reading progress', () => {
      const books = [
        createMockBook({ hash: 'finished', readingStatus: 'finished', progress: [100, 100] }),
        createMockBook({ hash: 'on-hold', readingStatus: 'abandoned', progress: [30, 100] }),
        createMockBook({ hash: 'unread', readingStatus: 'unread', progress: [1, 100] }),
        // Explicit 'reading' with no progress yet still groups as reading.
        createMockBook({ hash: 'marked-reading', readingStatus: 'reading' }),
      ];

      const groups = createBookGroups(books, LibraryGroupByType.Status).filter(
        (item): item is BooksGroup => 'books' in item,
      );

      expect(
        groups.map(({ name, books: grouped }) => [name, grouped.map(({ hash }) => hash)]),
      ).toEqual([
        ['finished', ['finished']],
        ['abandoned', ['on-hold']],
        ['unread', ['unread']],
        ['reading', ['marked-reading']],
      ]);
    });

    it('leaves user-authored group names unlocalized', () => {
      const tagGroups = createBookGroups(
        [createMockBook({ tags: ['Unread'] })],
        LibraryGroupByType.Tag,
      ).filter((item): item is BooksGroup => 'books' in item);

      // A tag that collides with a UI string must never be translated.
      expect(tagGroups.map(({ displayName, localized }) => [displayName, localized])).toEqual([
        ['Unread', undefined],
      ]);
    });
  });

  describe('groupBy: a Calibre custom column (#8706)', () => {
    const column = (label: string, value: CalibreCustomColumn['value'], datatype = 'text') => ({
      label,
      name: label.toUpperCase(),
      datatype,
      value,
    });

    it('groups by each value of the column and leaves books without one ungrouped', () => {
      const books = [
        createMockBook({
          hash: 'single',
          tags: ['Fantasy'],
          metadata: { calibreColumns: [column('shelf', ' Fantasy ', 'enumeration')] },
        }),
        createMockBook({
          hash: 'multi',
          metadata: { calibreColumns: [column('shelf', ['Fantasy', 'Classics', 'Fantasy'])] },
        }),
        createMockBook({
          hash: 'other-column',
          metadata: { calibreColumns: [column('genre', 'Fantasy')] },
        }),
        createMockBook({ hash: 'none' }),
      ];

      const result = createBookGroups(books, 'calibre:shelf');
      const groups = result.filter((item): item is BooksGroup => 'books' in item);
      const standalone = result.filter((item): item is Book => 'format' in item);

      expect(groups.map(({ name, books }) => [name, books.map(({ hash }) => hash)])).toEqual([
        ['Fantasy', ['single', 'multi']],
        ['Classics', ['multi']],
      ]);
      expect(standalone.map(({ hash }) => hash)).toEqual(['other-column', 'none']);
      // A tag of the same name is a different group.
      const tagGroup = createBookGroups(books, LibraryGroupByType.Tag).find(
        (item): item is BooksGroup => 'books' in item,
      )!;
      expect(groups[0]!.id).not.toBe(tagGroup.id);
      expect(
        resolveCurrentShelfBooks(books, 'calibre:shelf', groups[1]!.id).map(({ hash }) => hash),
      ).toEqual(['multi']);
    });

    it('never makes groups from long-text, numeric, date or yes/no columns', () => {
      for (const [datatype, value] of [
        ['comments', '<p>Notes</p>'],
        ['rating', 8],
        ['int', 3],
        ['datetime', '2024-01-01T00:00:00+00:00'],
        ['bool', true],
      ] as const) {
        const book = createMockBook({
          metadata: { calibreColumns: [column('x', value, datatype)] },
        });
        expect(createBookGroups([book], 'calibre:x')).toEqual([book]);
      }
    });
  });
});

describe('getCalibreGroupColumns', () => {
  it('lists each column whose values can name groups once, by name', () => {
    const books = [
      createMockBook({
        metadata: {
          calibreColumns: [
            { label: 'shelf', name: 'Shelves', datatype: 'text', value: ['A'] },
            { label: 'notes', name: 'Notes', datatype: 'comments', value: '<p>x</p>' },
            { label: 'mood', name: 'Mood', datatype: 'enumeration', value: 'Calm' },
          ],
        },
      }),
      createMockBook({
        metadata: {
          calibreColumns: [
            { label: 'shelf', name: 'Shelves', datatype: 'text', value: ['B'] },
            { label: 'rating', name: 'My rating', datatype: 'rating', value: 6 },
            { label: 'arc', name: 'Arc', datatype: 'series', value: 'Saga', extra: 2 },
          ],
        },
      }),
      createMockBook({
        deletedAt: 1,
        metadata: {
          calibreColumns: [{ label: 'gone', name: 'Gone', datatype: 'text', value: 'x' }],
        },
      }),
    ];

    expect(getCalibreGroupColumns(books)).toEqual([
      { value: 'calibre:arc', label: 'Arc' },
      { value: 'calibre:mood', label: 'Mood' },
      { value: 'calibre:shelf', label: 'Shelves' },
    ]);
  });
});

describe('resolveCurrentShelfBooks', () => {
  const books = [
    createMockBook({ hash: 'one', groupName: 'Fiction', tags: ['Favorite'] }),
    createMockBook({ hash: 'two', groupName: 'Fiction/Classics', tags: ['Favorite', 'Classic'] }),
    createMockBook({ hash: 'three', groupName: 'Fictional', metadata: { subject: ['History'] } }),
    createMockBook({ hash: 'deleted', deletedAt: 1, tags: ['Favorite'] }),
  ];

  it('scopes root, virtual, manual, and invalid shelves without duplicates', () => {
    expect(resolveCurrentShelfBooks(books, LibraryGroupByType.Tag).map(({ hash }) => hash)).toEqual(
      ['one', 'two', 'three'],
    );
    const favorite = createBookGroups(books, LibraryGroupByType.Tag).find(
      (item): item is BooksGroup => 'books' in item && item.name === 'Favorite',
    )!;
    const history = createBookGroups(books, LibraryGroupByType.Subject).find(
      (item): item is BooksGroup => 'books' in item && item.name === 'History',
    )!;

    expect(
      resolveCurrentShelfBooks(books, LibraryGroupByType.Tag, favorite.id).map(({ hash }) => hash),
    ).toEqual(['one', 'two']);
    expect(
      resolveCurrentShelfBooks(books, LibraryGroupByType.Subject, history.id).map(
        ({ hash }) => hash,
      ),
    ).toEqual(['three']);
    expect(
      resolveCurrentShelfBooks(books, LibraryGroupByType.Group, 'group-id', 'Fiction').map(
        ({ hash }) => hash,
      ),
    ).toEqual(['one', 'two']);
    expect(resolveCurrentShelfBooks(books, LibraryGroupByType.Tag, 'missing')).toEqual([]);
    expect(resolveCurrentShelfBooks(books, LibraryGroupByType.None, 'stray')).toEqual([]);
  });
});

describe('createWithinGroupSorter', () => {
  describe('series grouping', () => {
    it('should sort by seriesIndex ascending', () => {
      const books = [
        createMockBook({
          hash: '1',
          title: 'Book 3',
          metadata: { seriesIndex: 3 },
        }),
        createMockBook({
          hash: '2',
          title: 'Book 1',
          metadata: { seriesIndex: 1 },
        }),
        createMockBook({
          hash: '3',
          title: 'Book 2',
          metadata: { seriesIndex: 2 },
        }),
      ];

      const sorter = createWithinGroupSorter(
        LibraryGroupByType.Series,
        LibrarySortByType.Title,
        'en',
      );
      const sorted = [...books].sort(sorter);

      expect(sorted[0]!.metadata?.seriesIndex).toBe(1);
      expect(sorted[1]!.metadata?.seriesIndex).toBe(2);
      expect(sorted[2]!.metadata?.seriesIndex).toBe(3);
    });

    it('should place books without seriesIndex after those with index', () => {
      const books = [
        createMockBook({ hash: '1', title: 'Book A', metadata: {} }),
        createMockBook({ hash: '2', title: 'Book B', metadata: { seriesIndex: 1 } }),
      ];

      const sorter = createWithinGroupSorter(
        LibraryGroupByType.Series,
        LibrarySortByType.Title,
        'en',
      );
      const sorted = [...books].sort(sorter);

      expect(sorted[0]!.hash).toBe('2'); // Has index
      expect(sorted[1]!.hash).toBe('1'); // No index
    });

    it('should sort books without seriesIndex by global sort criteria', () => {
      const books = [
        createMockBook({ hash: '1', title: 'Zebra', metadata: {} }),
        createMockBook({ hash: '2', title: 'Apple', metadata: {} }),
      ];

      const sorter = createWithinGroupSorter(
        LibraryGroupByType.Series,
        LibrarySortByType.Title,
        'en',
      );
      const sorted = [...books].sort(sorter);

      expect(sorted[0]!.title).toBe('Apple');
      expect(sorted[1]!.title).toBe('Zebra');
    });

    it('should handle decimal seriesIndex values', () => {
      const books = [
        createMockBook({ hash: '1', title: 'Book 2', metadata: { seriesIndex: 2 } }),
        createMockBook({ hash: '2', title: 'Book 1.5', metadata: { seriesIndex: 1.5 } }),
        createMockBook({ hash: '3', title: 'Book 1', metadata: { seriesIndex: 1 } }),
      ];

      const sorter = createWithinGroupSorter(
        LibraryGroupByType.Series,
        LibrarySortByType.Title,
        'en',
      );
      const sorted = [...books].sort(sorter);

      expect(sorted[0]!.metadata?.seriesIndex).toBe(1);
      expect(sorted[1]!.metadata?.seriesIndex).toBe(1.5);
      expect(sorted[2]!.metadata?.seriesIndex).toBe(2);
    });
  });

  describe('series grouping with sort direction', () => {
    it('should always sort by seriesIndex ascending even when sortAscending is false', () => {
      const books = [
        createMockBook({
          hash: '1',
          title: 'Book 3',
          metadata: { seriesIndex: 3 },
        }),
        createMockBook({
          hash: '2',
          title: 'Book 1',
          metadata: { seriesIndex: 1 },
        }),
        createMockBook({
          hash: '3',
          title: 'Book 2',
          metadata: { seriesIndex: 2 },
        }),
      ];

      const sorter = createWithinGroupSorter(
        LibraryGroupByType.Series,
        LibrarySortByType.Title,
        'en',
        false, // descending
      );
      const sorted = [...books].sort(sorter);

      // Series index should always be ascending (1, 2, 3) regardless of sort direction
      expect(sorted[0]!.metadata?.seriesIndex).toBe(1);
      expect(sorted[1]!.metadata?.seriesIndex).toBe(2);
      expect(sorted[2]!.metadata?.seriesIndex).toBe(3);
    });

    it('should apply sort direction to fallback sort for books without seriesIndex', () => {
      const books = [
        createMockBook({ hash: '1', title: 'Apple', metadata: {} }),
        createMockBook({ hash: '2', title: 'Zebra', metadata: {} }),
      ];

      const sorterDesc = createWithinGroupSorter(
        LibraryGroupByType.Series,
        LibrarySortByType.Title,
        'en',
        false, // descending
      );
      const sortedDesc = [...books].sort(sorterDesc);

      expect(sortedDesc[0]!.title).toBe('Zebra');
      expect(sortedDesc[1]!.title).toBe('Apple');
    });

    it('should place books with seriesIndex before those without regardless of sort direction', () => {
      const books = [
        createMockBook({ hash: '1', title: 'Apple', metadata: {} }),
        createMockBook({ hash: '2', title: 'Book 1', metadata: { seriesIndex: 1 } }),
      ];

      const sorter = createWithinGroupSorter(
        LibraryGroupByType.Series,
        LibrarySortByType.Title,
        'en',
        false, // descending
      );
      const sorted = [...books].sort(sorter);

      expect(sorted[0]!.hash).toBe('2'); // Has index, comes first
      expect(sorted[1]!.hash).toBe('1'); // No index
    });
  });

  describe('author grouping', () => {
    it('should sort by global sort criteria (title)', () => {
      const books = [
        createMockBook({ hash: '1', title: 'Zebra' }),
        createMockBook({ hash: '2', title: 'Apple' }),
      ];

      const sorter = createWithinGroupSorter(
        LibraryGroupByType.Author,
        LibrarySortByType.Title,
        'en',
      );
      const sorted = [...books].sort(sorter);

      expect(sorted[0]!.title).toBe('Apple');
      expect(sorted[1]!.title).toBe('Zebra');
    });

    it('should sort by global sort criteria (updated)', () => {
      const books = [
        createMockBook({ hash: '1', title: 'Book 1', updatedAt: 2000 }),
        createMockBook({ hash: '2', title: 'Book 2', updatedAt: 1000 }),
      ];

      const sorter = createWithinGroupSorter(
        LibraryGroupByType.Author,
        LibrarySortByType.Updated,
        'en',
      );
      const sorted = [...books].sort(sorter);

      expect(sorted[0]!.updatedAt).toBe(1000);
      expect(sorted[1]!.updatedAt).toBe(2000);
    });
  });
});

describe('getGroupSortValue', () => {
  const createMockGroup = (overrides: Partial<BooksGroup> = {}): BooksGroup => ({
    id: 'test-group',
    name: 'Test Group',
    displayName: 'Test Group',
    books: [],
    updatedAt: Date.now(),
    ...overrides,
  });

  it('should return group name for title sort', () => {
    const group = createMockGroup({ name: 'My Series' });
    expect(getGroupSortValue(group, LibrarySortByType.Title)).toBe('My Series');
  });

  it('should return last-name-first for author group sorted by author', () => {
    const group = createMockGroup({
      name: 'Terry Pratchett',
      books: [createMockBook({ author: 'Terry Pratchett' })],
    });
    expect(getGroupSortValue(group, LibrarySortByType.Author, LibraryGroupByType.Author)).toBe(
      'Pratchett, Terry',
    );
  });

  // #8237: an author group names one person, so its comma is already last name first.
  it('should keep an author group written last name first as it is', () => {
    const group = createMockGroup({
      name: 'Le Guin, Ursula Kroeber',
      books: [createMockBook({ author: 'Le Guin, Ursula Kroeber' })],
    });
    expect(getGroupSortValue(group, LibrarySortByType.Author, LibraryGroupByType.Author)).toBe(
      'Le Guin, Ursula Kroeber',
    );
  });

  it('should return book author for series group sorted by author', () => {
    const group = createMockGroup({
      name: 'Discworld',
      books: [
        createMockBook({ author: 'Terry Pratchett', primaryLanguage: 'en' }),
        createMockBook({ author: 'Terry Pratchett', primaryLanguage: 'en' }),
      ],
    });
    expect(getGroupSortValue(group, LibrarySortByType.Author, LibraryGroupByType.Series)).toBe(
      'Pratchett, Terry',
    );
  });

  it('should fallback to group name for author sort without groupBy', () => {
    const group = createMockGroup({ name: 'John Smith' });
    expect(getGroupSortValue(group, LibrarySortByType.Author)).toBe('John Smith');
  });

  it('should return group name for format sort', () => {
    const group = createMockGroup({ name: 'Test Group' });
    expect(getGroupSortValue(group, LibrarySortByType.Format)).toBe('Test Group');
  });

  it('should return max updatedAt for date read sort', () => {
    const group = createMockGroup({
      books: [
        createMockBook({ updatedAt: 1000 }),
        createMockBook({ updatedAt: 3000 }),
        createMockBook({ updatedAt: 2000 }),
      ],
    });

    expect(getGroupSortValue(group, LibrarySortByType.Updated)).toBe(3000);
  });

  it('should return max createdAt for date added sort', () => {
    const group = createMockGroup({
      books: [
        createMockBook({ createdAt: 1000 }),
        createMockBook({ createdAt: 3000 }),
        createMockBook({ createdAt: 2000 }),
      ],
    });

    expect(getGroupSortValue(group, LibrarySortByType.Created)).toBe(3000);
  });

  it('should return max published date for published sort', () => {
    const group = createMockGroup({
      books: [
        createMockBook({ metadata: { published: '2020-01-01' } }),
        createMockBook({ metadata: { published: '2023-06-15' } }),
        createMockBook({ metadata: { published: '2021-12-31' } }),
      ],
    });

    const result = getGroupSortValue(group, LibrarySortByType.Published);
    expect(result).toBe(new Date('2023-06-15').getTime());
  });

  it('should handle missing published dates', () => {
    const group = createMockGroup({
      books: [createMockBook({ metadata: {} }), createMockBook({})],
    });

    // As an undated book sorts against other books: year 1, before any real date.
    expect(getGroupSortValue(group, LibrarySortByType.Published)).toBe(
      new Date('0001-01-01').getTime(),
    );
  });

  it('should return group name for series sort', () => {
    const group = createMockGroup({ name: 'My Series' });
    expect(getGroupSortValue(group, LibrarySortByType.Series)).toBe('My Series');
  });

  it('should return max read ratio for progress sort', () => {
    const group = createMockGroup({
      books: [
        createMockBook({ progress: [10, 100] }),
        createMockBook({ progress: [80, 100] }),
        createMockBook({}),
      ],
    });

    expect(getGroupSortValue(group, LibrarySortByType.Progress)).toBe(0.8);
  });

  it('should return least time remaining for time remaining sort', () => {
    const group = createMockGroup({
      books: [createMockBook({ progress: [10, 100] }), createMockBook({ progress: [80, 100] })],
    });

    expect(getGroupSortValue(group, LibrarySortByType.TimeRemaining)).toBe(19);
  });

  it('should handle empty groups gracefully', () => {
    const group = createMockGroup({ books: [] });

    // Text-based sorts return group name
    expect(getGroupSortValue(group, LibrarySortByType.Title)).toBe('Test Group');
    // Numeric sorts return 0 for empty groups
    expect(getGroupSortValue(group, LibrarySortByType.Updated)).toBe(0);
  });
});

describe('compareSortValues', () => {
  it('preserves locale defaults when sorting by keys other than title', () => {
    for (const sortBy of [undefined, LibrarySortByType.Author, LibrarySortByType.Series]) {
      expect(compareSortValues('Volume 3', 'Volume 12', 'en', sortBy)).toBeGreaterThan(0);
      expect(compareSortValues('Volume 3', 'Volume 12', 'en-u-kn-true', sortBy)).toBeLessThan(0);
    }
  });
});

describe('createGroupSorter', () => {
  const createMockGroup = (overrides: Partial<BooksGroup> = {}): BooksGroup => ({
    id: 'test-group',
    name: 'Test Group',
    displayName: 'Test Group',
    books: [],
    updatedAt: Date.now(),
    ...overrides,
  });

  it('should sort groups alphabetically by name for title sort', () => {
    const groups = [
      createMockGroup({ name: 'Zebra Series' }),
      createMockGroup({ name: 'Apple Series' }),
      createMockGroup({ name: 'Mango Series' }),
    ];

    const sorter = createGroupSorter(LibrarySortByType.Title, 'en');
    const sorted = [...groups].sort(sorter);

    expect(sorted[0]!.name).toBe('Apple Series');
    expect(sorted[1]!.name).toBe('Mango Series');
    expect(sorted[2]!.name).toBe('Zebra Series');
  });

  it('should sort groups by most recent updatedAt for date read sort', () => {
    const groups = [
      createMockGroup({
        name: 'Group A',
        books: [createMockBook({ updatedAt: 1000 })],
      }),
      createMockGroup({
        name: 'Group B',
        books: [createMockBook({ updatedAt: 3000 })],
      }),
      createMockGroup({
        name: 'Group C',
        books: [createMockBook({ updatedAt: 2000 })],
      }),
    ];

    const sorter = createGroupSorter(LibrarySortByType.Updated, 'en');
    const sorted = [...groups].sort(sorter);

    expect(sorted[0]!.name).toBe('Group A');
    expect(sorted[1]!.name).toBe('Group C');
    expect(sorted[2]!.name).toBe('Group B');
  });

  it('should sort groups by most recent createdAt for date added sort', () => {
    const groups = [
      createMockGroup({
        name: 'Group A',
        books: [createMockBook({ createdAt: 3000 })],
      }),
      createMockGroup({
        name: 'Group B',
        books: [createMockBook({ createdAt: 1000 })],
      }),
    ];

    const sorter = createGroupSorter(LibrarySortByType.Created, 'en');
    const sorted = [...groups].sort(sorter);

    expect(sorted[0]!.name).toBe('Group B');
    expect(sorted[1]!.name).toBe('Group A');
  });

  it('should sort groups by most least time remaining for time remaining sort', () => {
    const groups = [
      createMockGroup({
        name: 'Group A',
        books: [createMockBook({ progress: [20, 100] })],
      }),
      createMockGroup({
        name: 'Group B',
        books: [createMockBook({ progress: [90, 100] })],
      }),
    ];

    const sorter = createGroupSorter(LibrarySortByType.TimeRemaining, 'en');
    const sorted = [...groups].sort(sorter);

    expect(sorted[0]!.name).toBe('Group B');
    expect(sorted[1]!.name).toBe('Group A');
  });

  it('should handle groups with single book', () => {
    const groups = [
      createMockGroup({
        name: 'Group A',
        books: [createMockBook({ updatedAt: 1000 })],
      }),
      createMockGroup({
        name: 'Group B',
        books: [createMockBook({ updatedAt: 2000 })],
      }),
    ];

    const sorter = createGroupSorter(LibrarySortByType.Updated, 'en');
    const sorted = [...groups].sort(sorter);

    expect(sorted[0]!.name).toBe('Group A');
    expect(sorted[1]!.name).toBe('Group B');
  });

  it('should sort series groups by book author when sorting by author', () => {
    const groups = [
      createMockGroup({
        name: 'Discworld',
        books: [createMockBook({ author: 'Terry Pratchett', primaryLanguage: 'en' })],
      }),
      createMockGroup({
        name: 'Foundation',
        books: [createMockBook({ author: 'Isaac Asimov', primaryLanguage: 'en' })],
      }),
    ];

    const sorter = createGroupSorter(LibrarySortByType.Author, 'en', LibraryGroupByType.Series);
    const sorted = [...groups].sort(sorter);

    // Asimov < Pratchett (by last name)
    expect(sorted[0]!.name).toBe('Foundation');
    expect(sorted[1]!.name).toBe('Discworld');
  });

  it('should sort author groups by last name when sorting by author', () => {
    const groups = [
      createMockGroup({
        name: 'Terry Pratchett',
        books: [createMockBook({ author: 'Terry Pratchett' })],
      }),
      createMockGroup({
        name: 'Umberto Eco',
        books: [createMockBook({ author: 'Umberto Eco' })],
      }),
      createMockGroup({
        name: 'Isaac Asimov',
        books: [createMockBook({ author: 'Isaac Asimov' })],
      }),
    ];

    const sorter = createGroupSorter(LibrarySortByType.Author, 'en', LibraryGroupByType.Author);
    const sorted = [...groups].sort(sorter);

    // Last names: Asimov, Eco, Pratchett
    expect(sorted[0]!.name).toBe('Isaac Asimov');
    expect(sorted[1]!.name).toBe('Umberto Eco');
    expect(sorted[2]!.name).toBe('Terry Pratchett');
  });

  it('should sort a "Last, First" author group by its last name (#7863)', () => {
    const groups = [
      createMockGroup({ name: 'Terry Pratchett', books: [createMockBook()] }),
      createMockGroup({ name: 'Hale, Tessa', books: [createMockBook()] }),
      createMockGroup({ name: 'Isaac Asimov', books: [createMockBook()] }),
    ];

    const sorter = createGroupSorter(LibrarySortByType.Author, 'en', LibraryGroupByType.Author);
    const sorted = [...groups].sort(sorter);

    expect(sorted.map((g) => g.name)).toEqual(['Isaac Asimov', 'Hale, Tessa', 'Terry Pratchett']);
  });
});

describe('createBookSorter', () => {
  it('sorts by page count, using the import-time count for unopened books (#6662)', () => {
    const books = [
      createMockBook({ title: 'opened', progress: [10, 300] }),
      createMockBook({ title: 'unknown' }),
      createMockBook({ title: 'unopened', pageCount: 120 }),
    ];
    const titles = (ascending: boolean) =>
      books
        .sort(createBookSorter(LibrarySortByType.Pages, 'en', 'none', ascending))
        .map((book) => book.title);

    expect(titles(true)).toEqual(['unknown', 'unopened', 'opened']);
    expect(titles(false)).toEqual(['opened', 'unopened', 'unknown']);
  });

  it('orders groups by their total page count (#6662)', () => {
    const group = (name: string, pages: number[]) => ({
      id: name,
      name,
      displayName: name,
      books: pages.map((pageCount) => createMockBook({ pageCount })),
      updatedAt: 0,
    });
    const groups = [group('long', [400, 300]), group('short', [100, 50])];

    groups.sort(createGroupSorter(LibrarySortByType.Pages, 'en'));
    expect(groups.map((g) => g.name)).toEqual(['short', 'long']);
  });

  it.each([true, false])('sorts numbered titles naturally (ascending: %s)', (ascending) => {
    const books = [22, 1, 12, 3].map((index) => createMockBook({ title: `Volume ${index}` }));
    const expected = ['Volume 1', 'Volume 3', 'Volume 12', 'Volume 22'];
    const sorter = createBookSorter(LibrarySortByType.Title, 'en', 'none', ascending);

    expect(books.sort(sorter).map((book) => book.title)).toEqual(
      ascending ? expected : expected.reverse(),
    );
  });

  it.each([
    true,
    false,
  ])('sorts a secondary title naturally in its own direction (%s)', (ascending) => {
    const books = [12, 3, 22, 1].map((index) => createMockBook({ title: `Volume ${index}` }));
    const expected = ['Volume 1', 'Volume 3', 'Volume 12', 'Volume 22'];
    const sorter = createBookSorter(
      LibrarySortByType.Author,
      'en',
      LibrarySortByType.Title,
      !ascending,
      ascending,
    );

    expect(books.sort(sorter).map((book) => book.title)).toEqual(
      ascending ? expected : expected.reverse(),
    );
  });

  it('sorts titles with a cached collator rather than per-comparison localeCompare', () => {
    // localeCompare with an options object builds a fresh collator on every call,
    // which made large-library title sorts ~20x slower in V8.
    const localeCompare = vi.spyOn(String.prototype, 'localeCompare');
    const books = [22, 1, 12, 3].map((index) => createMockBook({ title: `Volume ${index}` }));
    const groups = [12, 3].map((index) => ({
      id: `${index}`,
      name: `Volume ${index}`,
      displayName: `Volume ${index}`,
      books: [books[0]!],
      updatedAt: 0,
    }));

    books.sort(createBookSorter(LibrarySortByType.Title, 'en'));
    groups.sort(createGroupSorter(LibrarySortByType.Title, 'en'));

    expect(localeCompare).not.toHaveBeenCalled();
    expect(groups.map((group) => group.name)).toEqual(['Volume 3', 'Volume 12']);
    localeCompare.mockRestore();
  });

  it('retains locale-specific alphabetic order alongside numeric title sorting', () => {
    const books = ['Öga 1', 'Äventyr 1', 'År 12', 'År 3', 'Zebra 1'].map((title) =>
      createMockBook({ title }),
    );

    expect(
      books.sort(createBookSorter(LibrarySortByType.Title, 'sv')).map((book) => book.title),
    ).toEqual(['Zebra 1', 'År 3', 'År 12', 'Äventyr 1', 'Öga 1']);
  });

  it('should sort by title alphabetically', () => {
    const books = [
      createMockBook({ title: 'Zebra' }),
      createMockBook({ title: 'Apple' }),
      createMockBook({ title: 'Mango' }),
    ];

    const sorter = createBookSorter(LibrarySortByType.Title, 'en');
    const sorted = [...books].sort(sorter);

    expect(sorted[0]!.title).toBe('Apple');
    expect(sorted[1]!.title).toBe('Mango');
    expect(sorted[2]!.title).toBe('Zebra');
  });

  it('should sort by updatedAt for date read', () => {
    const books = [
      createMockBook({ title: 'Book A', updatedAt: 2000 }),
      createMockBook({ title: 'Book B', updatedAt: 1000 }),
      createMockBook({ title: 'Book C', updatedAt: 3000 }),
    ];

    const sorter = createBookSorter(LibrarySortByType.Updated, 'en');
    const sorted = [...books].sort(sorter);

    expect(sorted[0]!.title).toBe('Book B');
    expect(sorted[1]!.title).toBe('Book A');
    expect(sorted[2]!.title).toBe('Book C');
  });

  it('should sort by least time remaining for time remaining', () => {
    const books = [
      createMockBook({ title: 'Book A', progress: [10, 100] }),
      createMockBook({ title: 'Book B', progress: [50, 100] }),
      createMockBook({ title: 'Book C', progress: [90, 100] }),
    ];

    const sorter = createBookSorter(LibrarySortByType.TimeRemaining, 'en');
    const sorted = [...books].sort(sorter);

    expect(sorted[0]!.title).toBe('Book C');
    expect(sorted[1]!.title).toBe('Book B');
    expect(sorted[2]!.title).toBe('Book A');
  });
});

// Issue #5119: the primary and the secondary ("Then by") key each carry their
// own sort order, so "authors Z->A, then titles A->Z" is expressible.
describe('createBookSorter - independent sort orders', () => {
  const books = [
    createMockBook({ hash: '1', author: 'Beta Author', title: 'Zebra' }),
    createMockBook({ hash: '2', author: 'Beta Author', title: 'Apple' }),
    createMockBook({ hash: '3', author: 'Alpha Author', title: 'Mango' }),
  ];

  it('should keep the secondary ascending when the primary is descending', () => {
    const sorter = createBookSorter(
      LibrarySortByType.Author,
      'en',
      LibrarySortByType.Title,
      false, // primary descending
      true, // secondary ascending
    );
    const sorted = [...books].sort(sorter);

    expect(sorted.map((book) => book.title)).toEqual(['Apple', 'Zebra', 'Mango']);
  });

  it('should apply a descending secondary while the primary stays ascending', () => {
    const sorter = createBookSorter(
      LibrarySortByType.Author,
      'en',
      LibrarySortByType.Title,
      true, // primary ascending
      false, // secondary descending
    );
    const sorted = [...books].sort(sorter);

    expect(sorted.map((book) => book.title)).toEqual(['Mango', 'Zebra', 'Apple']);
  });

  it('should default both orders to ascending', () => {
    const sorter = createBookSorter(LibrarySortByType.Author, 'en', LibrarySortByType.Title);
    const sorted = [...books].sort(sorter);

    expect(sorted.map((book) => book.title)).toEqual(['Mango', 'Apple', 'Zebra']);
  });

  it('should sort a "Last, First" author by the last name (#7863)', () => {
    const authors = [
      createMockBook({ title: 'Discworld', author: 'Terry Pratchett', primaryLanguage: 'en' }),
      createMockBook({ title: 'Hale Book', author: 'Hale, Tessa', primaryLanguage: 'en' }),
      createMockBook({ title: 'Foundation', author: 'Isaac Asimov', primaryLanguage: 'en' }),
    ];
    const sorter = createBookSorter(LibrarySortByType.Author, 'en');
    const sorted = [...authors].sort(sorter);

    expect(sorted.map((book) => book.title)).toEqual(['Foundation', 'Hale Book', 'Discworld']);
  });
});

// #8585: a book with several authors sorts under its first author's last name,
// not the last word of the joined author string.
describe('author sort - first author', () => {
  const creators = (...names: string[]) =>
    names.map((name) => ({ name })) as unknown as BookMetadata['author'];

  it('should sort a co-authored book under its first author', () => {
    const books = [
      createMockBook({ title: 'Good Omens', author: 'Terry Pratchett and Neil Gaiman' }),
      createMockBook({ title: 'Dune', author: 'Frank Herbert' }),
      createMockBook({ title: 'Coraline', author: 'Neil Gaiman' }),
    ];
    const sorted = [...books].sort(createBookSorter(LibrarySortByType.Author, 'en'));

    expect(sorted.map((book) => book.title)).toEqual(['Coraline', 'Dune', 'Good Omens']);
  });

  it("should read the first author from the book's creators", () => {
    const german = createMockBook({
      author: 'Terry Pratchett und Neil Gaiman',
      primaryLanguage: 'de',
      metadata: { author: creators('Terry Pratchett', 'Neil Gaiman') },
    });
    const lastNameFirst = createMockBook({
      author: 'Pratchett, Terry and Gaiman, Neil',
      primaryLanguage: 'en',
      metadata: { author: creators('Pratchett, Terry', 'Gaiman, Neil') },
    });

    expect(getBookSortValue(german, LibrarySortByType.Author)).toBe('Pratchett, Terry');
    expect(getBookSortValue(lastNameFirst, LibrarySortByType.Author)).toBe('Pratchett, Terry');
  });

  it('should follow an author edited in place', () => {
    const book = createMockBook({ author: 'Terry Pratchett and Neil Gaiman' });
    expect(getBookSortValue(book, LibrarySortByType.Author)).toBe('Pratchett, Terry');

    book.author = 'Neil Gaiman and Terry Pratchett';
    expect(getBookSortValue(book, LibrarySortByType.Author)).toBe('Gaiman, Neil');
  });

  // #9657: both were done for every comparison of a sort.
  describe('in a large library', () => {
    const books = Array.from({ length: 200 }, (_, i) => {
      const name = `Author${(i * 7) % 200} Name${(i * 13) % 200}`;
      return createMockBook({ author: name, metadata: { author: creators(name) } });
    });

    it('should not look up the UI language for names without a translation', () => {
      books.sort(createBookSorter(LibrarySortByType.Author, 'en'));
      const getItem = vi.spyOn(localStorage, 'getItem');
      try {
        books.sort(createBookSorter(LibrarySortByType.Author, 'en', 'none', false));
        expect(getItem).not.toHaveBeenCalled();
      } finally {
        getItem.mockRestore();
      }
    });

    it('should compare names with one collator', () => {
      const localeCompare = vi.spyOn(String.prototype, 'localeCompare');
      try {
        books.sort(createBookSorter(LibrarySortByType.Author, 'en'));
        expect(localeCompare).not.toHaveBeenCalled();
      } finally {
        localeCompare.mockRestore();
      }
    });
  });

  // Names in several scripts are read in the UI language; the join was stored in English.
  it('should follow a UI language change', () => {
    const book = createMockBook({
      author: 'Thomas Mann und Hermann Hesse',
      primaryLanguage: 'de',
      metadata: {
        author: [
          { name: { en: 'Thomas Mann', ja: 'トーマス・マン' } },
          { name: { en: 'Hermann Hesse', ja: 'ヘルマン・ヘッセ' } },
        ] as unknown as BookMetadata['author'],
      },
    });
    try {
      localStorage.setItem('i18nextLng', 'ja');
      getBookSortValue(book, LibrarySortByType.Author);
      localStorage.setItem('i18nextLng', 'en');
      expect(getBookSortValue(book, LibrarySortByType.Author)).toBe('Mann, Thomas');
    } finally {
      localStorage.removeItem('i18nextLng');
    }
  });

  it("should sort a series group under its first book's first author", () => {
    const group: BooksGroup = {
      id: 'long-earth',
      name: 'The Long Earth',
      displayName: 'The Long Earth',
      updatedAt: Date.now(),
      books: [
        createMockBook({ author: 'Terry Pratchett and Stephen Baxter', primaryLanguage: 'en' }),
      ],
    };

    expect(getGroupSortValue(group, LibrarySortByType.Author, LibraryGroupByType.Series)).toBe(
      'Pratchett, Terry',
    );
  });
});

describe('createWithinGroupSorter - secondary sort order', () => {
  const books = [
    createMockBook({ hash: '1', title: 'Apple', author: 'Author A', updatedAt: 1000 }),
    createMockBook({ hash: '2', title: 'Zebra', author: 'Author A', updatedAt: 2000 }),
  ];

  it('should order the within-group secondary key descending when asked', () => {
    const sorter = createWithinGroupSorter(
      LibraryGroupByType.Author,
      LibrarySortByType.Updated,
      'en',
      true,
      LibrarySortByType.Title,
      false, // secondary descending
    );
    const sorted = [...books].sort(sorter);

    expect(sorted.map((book) => book.title)).toEqual(['Zebra', 'Apple']);
  });

  it('should keep the within-group secondary ascending by default', () => {
    const sorter = createWithinGroupSorter(
      LibraryGroupByType.Author,
      LibrarySortByType.Updated,
      'en',
      true,
      LibrarySortByType.Title,
    );
    const sorted = [...books].sort(sorter);

    expect(sorted.map((book) => book.title)).toEqual(['Apple', 'Zebra']);
  });
});

describe('grouping and sorting integration', () => {
  it('should correctly group by series and sort groups by date read', () => {
    const books = [
      createMockBook({
        hash: '1',
        title: 'Old Series Book',
        metadata: { series: 'Old Series', seriesIndex: 1 },
        updatedAt: 1000,
      }),
      createMockBook({
        hash: '2',
        title: 'New Series Book 1',
        metadata: { series: 'New Series', seriesIndex: 1 },
        updatedAt: 3000,
      }),
      createMockBook({
        hash: '3',
        title: 'New Series Book 2',
        metadata: { series: 'New Series', seriesIndex: 2 },
        updatedAt: 2000,
      }),
    ];

    // Create groups
    const items = createBookGroups(books, LibraryGroupByType.Series);
    const groups = items.filter((item): item is BooksGroup => 'books' in item);

    // Sort groups by updated (descending - most recent first)
    const groupSorter = createGroupSorter(LibrarySortByType.Updated, 'en');
    groups.sort((a, b) => groupSorter(a, b) * -1); // Descending

    expect(groups[0]!.name).toBe('New Series'); // Most recent book at 3000
    expect(groups[1]!.name).toBe('Old Series'); // Most recent book at 1000

    // Sort within groups by seriesIndex
    const withinSorter = createWithinGroupSorter(
      LibraryGroupByType.Series,
      LibrarySortByType.Updated,
      'en',
    );
    groups.forEach((group) => group.books.sort(withinSorter));

    expect(groups[0]!.books[0]!.metadata?.seriesIndex).toBe(1);
    expect(groups[0]!.books[1]!.metadata?.seriesIndex).toBe(2);
  });

  it('should correctly group by author and sort within groups by title', () => {
    const books = [
      createMockBook({ hash: '1', title: 'Zebra', author: 'Author A' }),
      createMockBook({ hash: '2', title: 'Apple', author: 'Author A' }),
      createMockBook({ hash: '3', title: 'Mango', author: 'Author B' }),
    ];

    // Create groups
    const items = createBookGroups(books, LibraryGroupByType.Author);
    const groups = items.filter((item): item is BooksGroup => 'books' in item);

    // Sort groups alphabetically
    const groupSorter = createGroupSorter(LibrarySortByType.Title, 'en');
    groups.sort(groupSorter);

    expect(groups[0]!.name).toBe('Author A');
    expect(groups[1]!.name).toBe('Author B');

    // Sort within groups by title
    const withinSorter = createWithinGroupSorter(
      LibraryGroupByType.Author,
      LibrarySortByType.Title,
      'en',
    );
    groups.forEach((group) => group.books.sort(withinSorter));

    expect(groups[0]!.books[0]!.title).toBe('Apple');
    expect(groups[0]!.books[1]!.title).toBe('Zebra');
  });

  it('should handle ascending/descending sort order', () => {
    const books = [
      createMockBook({
        hash: '1',
        title: 'Series A Book',
        metadata: { series: 'Series A' },
        updatedAt: 1000,
      }),
      createMockBook({
        hash: '2',
        title: 'Series B Book',
        metadata: { series: 'Series B' },
        updatedAt: 2000,
      }),
    ];

    const items = createBookGroups(books, LibraryGroupByType.Series);
    const groups = items.filter((item): item is BooksGroup => 'books' in item);
    const groupSorter = createGroupSorter(LibrarySortByType.Updated, 'en');

    // Ascending (oldest first)
    const ascending = [...groups].sort((a, b) => groupSorter(a, b) * 1);
    expect(ascending[0]!.name).toBe('Series A');

    // Descending (newest first)
    const descending = [...groups].sort((a, b) => groupSorter(a, b) * -1);
    expect(descending[0]!.name).toBe('Series B');
  });
});

describe('ensureLibrarySortByType', () => {
  it('should return valid sort type when value is valid', () => {
    expect(ensureLibrarySortByType('title', LibrarySortByType.Updated)).toBe(
      LibrarySortByType.Title,
    );
    expect(ensureLibrarySortByType('author', LibrarySortByType.Updated)).toBe(
      LibrarySortByType.Author,
    );
    expect(ensureLibrarySortByType('updated', LibrarySortByType.Title)).toBe(
      LibrarySortByType.Updated,
    );
    expect(ensureLibrarySortByType('created', LibrarySortByType.Updated)).toBe(
      LibrarySortByType.Created,
    );
    expect(ensureLibrarySortByType('format', LibrarySortByType.Updated)).toBe(
      LibrarySortByType.Format,
    );
    expect(ensureLibrarySortByType('published', LibrarySortByType.Updated)).toBe(
      LibrarySortByType.Published,
    );
  });

  it('should return fallback when value is null', () => {
    expect(ensureLibrarySortByType(null, LibrarySortByType.Updated)).toBe(
      LibrarySortByType.Updated,
    );
  });

  it('should return fallback when value is undefined', () => {
    expect(ensureLibrarySortByType(undefined, LibrarySortByType.Title)).toBe(
      LibrarySortByType.Title,
    );
  });

  it('should return fallback when value is invalid', () => {
    expect(ensureLibrarySortByType('invalid', LibrarySortByType.Updated)).toBe(
      LibrarySortByType.Updated,
    );
    expect(ensureLibrarySortByType('random', LibrarySortByType.Title)).toBe(
      LibrarySortByType.Title,
    );
  });

  it('should return fallback when value is empty string', () => {
    expect(ensureLibrarySortByType('', LibrarySortByType.Updated)).toBe(LibrarySortByType.Updated);
  });
});

describe('ensureLibraryGroupByType', () => {
  it('should return valid group type when value is valid', () => {
    expect(ensureLibraryGroupByType('none', LibraryGroupByType.Group)).toBe(
      LibraryGroupByType.None,
    );
    expect(ensureLibraryGroupByType('group', LibraryGroupByType.None)).toBe(
      LibraryGroupByType.Group,
    );
    expect(ensureLibraryGroupByType('series', LibraryGroupByType.Group)).toBe(
      LibraryGroupByType.Series,
    );
    expect(ensureLibraryGroupByType('author', LibraryGroupByType.Group)).toBe(
      LibraryGroupByType.Author,
    );
  });

  it('should return fallback when value is null', () => {
    expect(ensureLibraryGroupByType(null, LibraryGroupByType.Group)).toBe(LibraryGroupByType.Group);
  });

  it('should return fallback when value is undefined', () => {
    expect(ensureLibraryGroupByType(undefined, LibraryGroupByType.Series)).toBe(
      LibraryGroupByType.Series,
    );
  });

  it('should return fallback when value is invalid', () => {
    expect(ensureLibraryGroupByType('invalid', LibraryGroupByType.Group)).toBe(
      LibraryGroupByType.Group,
    );
    expect(ensureLibraryGroupByType('random', LibraryGroupByType.Author)).toBe(
      LibraryGroupByType.Author,
    );
  });

  it('should return fallback when value is empty string', () => {
    expect(ensureLibraryGroupByType('', LibraryGroupByType.Group)).toBe(LibraryGroupByType.Group);
  });

  it('accepts a Calibre column, but not the bare prefix', () => {
    expect(ensureLibraryGroupByType('calibre:shelf', LibraryGroupByType.Group)).toBe(
      'calibre:shelf',
    );
    expect(ensureLibraryGroupByType('calibre:', LibraryGroupByType.Group)).toBe(
      LibraryGroupByType.Group,
    );
  });
});

describe('findGroupById', () => {
  const createMockGroup = (overrides: Partial<BooksGroup> = {}): BooksGroup => ({
    id: 'test-group',
    name: 'Test Group',
    displayName: 'Test Group',
    books: [],
    updatedAt: Date.now(),
    ...overrides,
  });

  it('should find group by id', () => {
    const items: (Book | BooksGroup)[] = [
      createMockBook({ hash: '1' }),
      createMockGroup({ id: 'group-1', name: 'Group 1' }),
      createMockGroup({ id: 'group-2', name: 'Group 2' }),
    ];

    const found = findGroupById(items, 'group-2');
    expect(found).toBeDefined();
    expect(found!.name).toBe('Group 2');
  });

  it('should return undefined when group not found', () => {
    const items: (Book | BooksGroup)[] = [
      createMockBook({ hash: '1' }),
      createMockGroup({ id: 'group-1', name: 'Group 1' }),
    ];

    const found = findGroupById(items, 'non-existent');
    expect(found).toBeUndefined();
  });

  it('should not match books', () => {
    const items: (Book | BooksGroup)[] = [
      createMockBook({ hash: 'group-1' }), // Book with hash matching a group id
      createMockGroup({ id: 'group-2', name: 'Group 2' }),
    ];

    const found = findGroupById(items, 'group-1');
    expect(found).toBeUndefined();
  });
});

describe('getGroupDisplayName', () => {
  const createMockGroup = (overrides: Partial<BooksGroup> = {}): BooksGroup => ({
    id: 'test-group',
    name: 'Test Group',
    displayName: 'Test Display Name',
    books: [],
    updatedAt: Date.now(),
    ...overrides,
  });

  it('should return displayName when available', () => {
    const items: (Book | BooksGroup)[] = [
      createMockGroup({ id: 'group-1', name: 'Name', displayName: 'Display Name' }),
    ];

    expect(getGroupDisplayName(items, 'group-1')).toBe('Display Name');
  });

  it('should return name when displayName is empty', () => {
    const items: (Book | BooksGroup)[] = [
      createMockGroup({ id: 'group-1', name: 'Name', displayName: '' }),
    ];

    expect(getGroupDisplayName(items, 'group-1')).toBe('Name');
  });

  it('should return undefined when group not found', () => {
    const items: (Book | BooksGroup)[] = [createMockGroup({ id: 'group-1', name: 'Name' })];

    expect(getGroupDisplayName(items, 'non-existent')).toBeUndefined();
  });
});

describe('expandBookshelfSelection', () => {
  const createMockGroup = (overrides: Partial<BooksGroup> = {}): BooksGroup => ({
    id: 'test-group',
    name: 'Test Group',
    displayName: 'Test Display Name',
    books: [],
    updatedAt: Date.now(),
    ...overrides,
  });

  it('passes through standalone book hashes unchanged', () => {
    const items: (Book | BooksGroup)[] = [
      createMockBook({ hash: 'book-1' }),
      createMockBook({ hash: 'book-2' }),
    ];

    expect(expandBookshelfSelection(['book-1', 'book-2'], items)).toEqual(['book-1', 'book-2']);
  });

  it('expands a group id into every book hash in the rendered rollup', () => {
    // generateBookshelfItems rolls nested-folder books into the top-level
    // group, so the rendered BooksGroup.books already includes them. The
    // helper must rely on that rollup so deleting "MyDir" also catches
    // books whose own groupName is "MyDir/sub".
    const items: (Book | BooksGroup)[] = [
      createMockGroup({
        id: 'group-mydir',
        name: 'MyDir',
        books: [
          createMockBook({ hash: 'direct-book', groupName: 'MyDir', groupId: 'group-mydir' }),
          createMockBook({ hash: 'nested-book', groupName: 'MyDir/sub', groupId: 'group-sub' }),
        ],
      }),
    ];

    expect(expandBookshelfSelection(['group-mydir'], items).sort()).toEqual([
      'direct-book',
      'nested-book',
    ]);
  });

  it('deduplicates when a book hash and its parent group are both selected', () => {
    const items: (Book | BooksGroup)[] = [
      createMockGroup({
        id: 'group-1',
        books: [createMockBook({ hash: 'book-a' }), createMockBook({ hash: 'book-b' })],
      }),
    ];

    expect(expandBookshelfSelection(['book-a', 'group-1'], items).sort()).toEqual([
      'book-a',
      'book-b',
    ]);
  });

  it('skips soft-deleted books inside a group', () => {
    const items: (Book | BooksGroup)[] = [
      createMockGroup({
        id: 'group-1',
        books: [
          createMockBook({ hash: 'alive' }),
          createMockBook({ hash: 'gone', deletedAt: Date.now() }),
        ],
      }),
    ];

    expect(expandBookshelfSelection(['group-1'], items)).toEqual(['alive']);
  });

  it('returns an empty array when no ids are given', () => {
    expect(expandBookshelfSelection([], [])).toEqual([]);
  });

  it('preserves unknown ids so callers can surface stale selections', () => {
    // Defensive: if the rendered items no longer contain a selected id (e.g.
    // it was a hash from another view), the helper leaves it alone rather
    // than silently dropping it.
    expect(expandBookshelfSelection(['ghost-hash'], [])).toEqual(['ghost-hash']);
  });
});

describe('selectDownloadableBooks', () => {
  const createMockGroup = (overrides: Partial<BooksGroup> = {}): BooksGroup => ({
    id: 'test-group',
    name: 'Test Group',
    displayName: 'Test Display Name',
    books: [],
    updatedAt: Date.now(),
    ...overrides,
  });

  // Bulk download (#5244): a selected group stands in for every book it shows,
  // so a 300-book folder can be pulled down in one action.
  it('expands a group id into its cloud-only books', () => {
    const cloudOnly = createMockBook({ hash: 'cloud-only', uploadedAt: 100 });
    const nested = createMockBook({ hash: 'nested', groupName: 'MyDir/sub', uploadedAt: 100 });
    const items: (Book | BooksGroup)[] = [
      createMockGroup({ id: 'group-mydir', name: 'MyDir', books: [cloudOnly, nested] }),
    ];

    expect(selectDownloadableBooks(['group-mydir'], items, [cloudOnly, nested])).toEqual([
      cloudOnly,
      nested,
    ]);
  });

  it('skips books that are already on this device', () => {
    const local = createMockBook({ hash: 'local', uploadedAt: 100, downloadedAt: 200 });
    const cloudOnly = createMockBook({ hash: 'cloud-only', uploadedAt: 100 });
    const items: (Book | BooksGroup)[] = [local, cloudOnly];

    expect(selectDownloadableBooks(['local', 'cloud-only'], items, [local, cloudOnly])).toEqual([
      cloudOnly,
    ]);
  });

  it('skips books that were never uploaded', () => {
    const localOnly = createMockBook({ hash: 'local-only', downloadedAt: 200 });
    const items: (Book | BooksGroup)[] = [localOnly];

    expect(selectDownloadableBooks(['local-only'], items, [localOnly])).toEqual([]);
  });

  it('skips feed books, which have no file to fetch', () => {
    const feed = createMockBook({
      hash: 'feed',
      uploadedAt: 100,
      url: 'feed://%7B%22feedUrl%22%3A%22https%3A%2F%2Fexample.com%2Frss%22%7D',
    });
    const items: (Book | BooksGroup)[] = [feed];

    expect(selectDownloadableBooks(['feed'], items, [feed])).toEqual([]);
  });

  it('skips soft-deleted books', () => {
    const gone = createMockBook({ hash: 'gone', uploadedAt: 100, deletedAt: 300 });
    const items: (Book | BooksGroup)[] = [gone];

    expect(selectDownloadableBooks(['gone'], items, [gone])).toEqual([]);
  });

  it('deduplicates when a book and its parent group are both selected', () => {
    const bookA = createMockBook({ hash: 'book-a', uploadedAt: 100 });
    const bookB = createMockBook({ hash: 'book-b', uploadedAt: 100 });
    const items: (Book | BooksGroup)[] = [
      createMockGroup({ id: 'group-1', books: [bookA, bookB] }),
    ];

    expect(selectDownloadableBooks(['book-a', 'group-1'], items, [bookA, bookB])).toEqual([
      bookA,
      bookB,
    ]);
  });

  it('returns an empty array when nothing is selected', () => {
    expect(selectDownloadableBooks([], [], [])).toEqual([]);
  });
});

describe('selectAbsOfflineBooks', () => {
  // Bulk Download in select mode keeps Audiobookshelf audiobooks on the
  // device (#6256), the same action as the per-book "Download for Offline".
  it('picks ABS audiobooks not yet downloaded for offline', () => {
    const abs = createMockBook({ hash: 'abs', format: 'ABS' });
    const offline = createMockBook({ hash: 'offline', format: 'ABS', absDownloadedAt: 100 });
    const podcast = createMockBook({ hash: 'podcast', format: 'ABS', absMediaType: 'podcast' });
    const epub = createMockBook({ hash: 'epub', format: 'EPUB', uploadedAt: 100 });
    const gone = createMockBook({ hash: 'gone', format: 'ABS', deletedAt: 300 });
    const books = [abs, offline, podcast, epub, gone];

    expect(
      selectAbsOfflineBooks(
        books.map((b) => b.hash),
        books,
        books,
      ),
    ).toEqual([abs]);
  });

  it('expands a selected group into its ABS audiobooks', () => {
    const abs = createMockBook({ hash: 'abs', format: 'ABS', groupName: 'Audio' });
    const items: (Book | BooksGroup)[] = [
      { id: 'group-audio', name: 'Audio', displayName: 'Audio', books: [abs], updatedAt: 0 },
    ];

    expect(selectAbsOfflineBooks(['group-audio'], items, [abs])).toEqual([abs]);
  });
});

describe('buildGroupNameUpdatedAt', () => {
  it('takes the max updatedAt across books in each direct group', () => {
    const books = [
      createMockBook({ groupName: 'Fiction', updatedAt: 100 }),
      createMockBook({ groupName: 'Fiction', updatedAt: 300 }),
      createMockBook({ groupName: 'Fiction', updatedAt: 200 }),
      createMockBook({ groupName: 'History', updatedAt: 50 }),
    ];
    const map = buildGroupNameUpdatedAt(books);
    expect(map.get('Fiction')).toBe(300);
    expect(map.get('History')).toBe(50);
  });

  it('propagates a descendant book up to all ancestor groups', () => {
    const books = [
      createMockBook({ groupName: 'Literature/Fiction/Sci-Fi', updatedAt: 500 }),
      createMockBook({ groupName: 'Literature', updatedAt: 100 }),
    ];
    const map = buildGroupNameUpdatedAt(books);
    expect(map.get('Literature/Fiction/Sci-Fi')).toBe(500);
    expect(map.get('Literature/Fiction')).toBe(500);
    expect(map.get('Literature')).toBe(500);
  });

  it('ignores books without groupName or updatedAt', () => {
    const books = [
      createMockBook({ groupName: undefined, updatedAt: 999 }),
      createMockBook({ groupName: 'A', updatedAt: 0 }),
      createMockBook({ groupName: 'A', updatedAt: 42 }),
    ];
    const map = buildGroupNameUpdatedAt(books);
    expect(map.get('A')).toBe(42);
    expect(map.size).toBe(1);
  });

  it('produces a desc-sort by group freshness when used as the sort key', () => {
    const books = [
      createMockBook({ groupName: 'Old', updatedAt: 1 }),
      createMockBook({ groupName: 'Newer', updatedAt: 10 }),
      createMockBook({ groupName: 'Newest', updatedAt: 100 }),
    ];
    const map = buildGroupNameUpdatedAt(books);
    const groups = [{ name: 'Old' }, { name: 'Newest' }, { name: 'Newer' }];
    groups.sort((a, b) => (map.get(b.name) ?? 0) - (map.get(a.name) ?? 0));
    expect(groups.map((g) => g.name)).toEqual(['Newest', 'Newer', 'Old']);
  });
});

describe('secondary sort - createBookSorter tiebreaker', () => {
  it('uses secondary key as tiebreaker when primary keys are equal', () => {
    const books = [
      createMockBook({ hash: 'a', title: 'Zebra', author: 'Same Author' }),
      createMockBook({ hash: 'b', title: 'Apple', author: 'Same Author' }),
    ];
    const sorter = createBookSorter(LibrarySortByType.Author, 'en', LibrarySortByType.Title);
    const sorted = [...books].sort(sorter);
    expect(sorted[0]!.title).toBe('Apple');
    expect(sorted[1]!.title).toBe('Zebra');
  });

  it('falls back to default when primary differs (secondary not used)', () => {
    const books = [
      createMockBook({ hash: 'a', title: 'Zebra', author: 'B Author' }),
      createMockBook({ hash: 'b', title: 'Apple', author: 'A Author' }),
    ];
    const sorter = createBookSorter(LibrarySortByType.Author, 'en', LibrarySortByType.Title);
    const sorted = [...books].sort(sorter);
    expect(sorted[0]!.author).toBe('A Author');
    expect(sorted[1]!.author).toBe('B Author');
  });

  it('ignores secondary when set to none', () => {
    const books = [
      createMockBook({ hash: 'a', title: 'Zebra', author: 'Same' }),
      createMockBook({ hash: 'b', title: 'Apple', author: 'Same' }),
    ];
    const sorter = createBookSorter(LibrarySortByType.Author, 'en', 'none');
    const sorted = [...books].sort(sorter);
    // Stable: both equal, original order preserved
    expect(sorted[0]!.hash).toBe('a');
    expect(sorted[1]!.hash).toBe('b');
  });
});

describe('secondary sort - createWithinGroupSorter (drilled-in group)', () => {
  it('inside an author group, sorts by series index when secondary is series', () => {
    const books = [
      createMockBook({
        hash: '1',
        title: 'Zebra Book',
        metadata: { series: 'Series A', seriesIndex: 3 },
      }),
      createMockBook({
        hash: '2',
        title: 'Apple Book',
        metadata: { series: 'Series A', seriesIndex: 1 },
      }),
      createMockBook({
        hash: '3',
        title: 'Mango Book',
        metadata: { series: 'Series A', seriesIndex: 2 },
      }),
    ];
    const sorter = createWithinGroupSorter(
      LibraryGroupByType.Author,
      LibrarySortByType.Title,
      'en',
      true,
      LibrarySortByType.Series,
    );
    const sorted = [...books].sort(sorter);
    expect(sorted.map((b) => b.metadata?.seriesIndex)).toEqual([1, 2, 3]);
  });

  it('keeps each series together (in series order) when an author has multiple series', () => {
    const books = [
      createMockBook({
        hash: 'b1',
        title: 'B One',
        metadata: { series: 'Series B', seriesIndex: 1 },
      }),
      createMockBook({
        hash: 'a2',
        title: 'A Two',
        metadata: { series: 'Series A', seriesIndex: 2 },
      }),
      createMockBook({
        hash: 'a1',
        title: 'A One',
        metadata: { series: 'Series A', seriesIndex: 1 },
      }),
      createMockBook({
        hash: 'b2',
        title: 'B Two',
        metadata: { series: 'Series B', seriesIndex: 2 },
      }),
    ];
    const sorter = createWithinGroupSorter(
      LibraryGroupByType.Author,
      LibrarySortByType.Title,
      'en',
      true,
      LibrarySortByType.Series,
    );
    const sorted = [...books].sort(sorter);
    // All of Series A consecutively in index order, then all of Series B —
    // not interleaved by index across series (#1s together, #2s together).
    expect(sorted.map((b) => `${b.metadata?.series} #${b.metadata?.seriesIndex}`)).toEqual([
      'Series A #1',
      'Series A #2',
      'Series B #1',
      'Series B #2',
    ]);
  });

  it('falls back to primary when secondary ties (same series index)', () => {
    const books = [
      createMockBook({
        hash: '1',
        title: 'Zebra',
        metadata: { seriesIndex: 1 },
      }),
      createMockBook({
        hash: '2',
        title: 'Apple',
        metadata: { seriesIndex: 1 },
      }),
    ];
    const sorter = createWithinGroupSorter(
      LibraryGroupByType.Author,
      LibrarySortByType.Title,
      'en',
      true,
      LibrarySortByType.Series,
    );
    const sorted = [...books].sort(sorter);
    expect(sorted[0]!.title).toBe('Apple');
    expect(sorted[1]!.title).toBe('Zebra');
  });

  it('without secondary, keeps existing primary behavior in author group', () => {
    const books = [
      createMockBook({ hash: '1', title: 'Zebra' }),
      createMockBook({ hash: '2', title: 'Apple' }),
    ];
    const sorter = createWithinGroupSorter(
      LibraryGroupByType.Author,
      LibrarySortByType.Title,
      'en',
      true,
      'none',
    );
    const sorted = [...books].sort(sorter);
    expect(sorted[0]!.title).toBe('Apple');
    expect(sorted[1]!.title).toBe('Zebra');
  });
});

describe('resolveEffectiveSecondarySort smart defaults', () => {
  it('returns explicit secondary when not none', () => {
    expect(resolveEffectiveSecondarySort(LibrarySortByType.Title, LibraryGroupByType.Author)).toBe(
      LibrarySortByType.Title,
    );
  });

  it('defaults to series when groupBy=Author and stored=none', () => {
    expect(resolveEffectiveSecondarySort('none', LibraryGroupByType.Author)).toBe(
      LibrarySortByType.Series,
    );
  });

  it('stays none for groupBy=Series (series-index handles ordering)', () => {
    expect(resolveEffectiveSecondarySort('none', LibraryGroupByType.Series)).toBe('none');
  });

  it('stays none for groupBy=None/Group', () => {
    expect(resolveEffectiveSecondarySort('none', LibraryGroupByType.None)).toBe('none');
    expect(resolveEffectiveSecondarySort('none', LibraryGroupByType.Group)).toBe('none');
  });
});

describe('resolveEffectivePrimarySort smart defaults', () => {
  it('returns stored when isAuto=false, regardless of groupBy', () => {
    expect(
      resolveEffectivePrimarySort(LibrarySortByType.Updated, LibraryGroupByType.Series, false),
    ).toBe(LibrarySortByType.Updated);
    expect(
      resolveEffectivePrimarySort(LibrarySortByType.Title, LibraryGroupByType.Author, false),
    ).toBe(LibrarySortByType.Title);
  });

  it('defaults to Series when isAuto=true and groupBy=Series', () => {
    expect(
      resolveEffectivePrimarySort(LibrarySortByType.Updated, LibraryGroupByType.Series, true),
    ).toBe(LibrarySortByType.Series);
  });

  it('returns stored for non-series groupBy when isAuto=true', () => {
    expect(
      resolveEffectivePrimarySort(LibrarySortByType.Updated, LibraryGroupByType.Author, true),
    ).toBe(LibrarySortByType.Updated);
    expect(
      resolveEffectivePrimarySort(LibrarySortByType.Updated, LibraryGroupByType.Group, true),
    ).toBe(LibrarySortByType.Updated);
    expect(
      resolveEffectivePrimarySort(LibrarySortByType.Updated, LibraryGroupByType.None, true),
    ).toBe(LibrarySortByType.Updated);
  });
});

describe('ensureLibrarySecondarySortByType', () => {
  it('accepts none', () => {
    expect(ensureLibrarySecondarySortByType('none', 'none')).toBe('none');
  });
  it('accepts any valid LibrarySortByType', () => {
    expect(ensureLibrarySecondarySortByType('series', 'none')).toBe(LibrarySortByType.Series);
  });
  it('falls back when invalid', () => {
    expect(ensureLibrarySecondarySortByType('bogus', LibrarySortByType.Title)).toBe(
      LibrarySortByType.Title,
    );
    expect(ensureLibrarySecondarySortByType(null, 'none')).toBe('none');
  });
});

describe('withTimeRemainingLast', () => {
  const createMockBook = (overrides: Partial<Book> = {}): Book =>
    ({
      hash: `hash-${overrides.title ?? 'x'}`,
      format: 'EPUB',
      title: 'Test Book',
      author: 'Test Author',
      createdAt: 1,
      updatedAt: 1,
      ...overrides,
    }) as Book;

  const createMockGroup = (overrides: Partial<BooksGroup> = {}): BooksGroup =>
    ({
      id: 'g',
      name: 'Group',
      displayName: 'Group',
      books: [],
      updatedAt: 1,
      ...overrides,
    }) as BooksGroup;

  // Books whose tile shows a time; `reading` is the sortable one.
  const reading = createMockBook({ title: 'Reading', progress: [10, 500] });
  const nearlyDone = createMockBook({ title: 'NearlyDone', progress: [490, 500] });
  // Books whose tile shows a status badge instead of a time — note `finished`
  // still has pages left, so it does have a remaining time; it just never shows one.
  const finished = createMockBook({
    title: 'Finished',
    progress: [200, 500],
    readingStatus: 'finished',
  });
  const unread = createMockBook({ title: 'Unread', readingStatus: 'unread' });
  const group = createMockGroup({ books: [reading] });

  const byTimeAsc = createBookSorter(LibrarySortByType.TimeRemaining, 'en');

  it('keeps no-time items last when ascending', () => {
    const sorter = withTimeRemainingLast<Book>(LibrarySortByType.TimeRemaining, byTimeAsc);
    const sorted = [finished, unread, reading, nearlyDone].sort(sorter);
    expect(sorted.map((b) => b.title)).toEqual(['NearlyDone', 'Reading', 'Finished', 'Unread']);
  });

  it('keeps no-time items last when descending too', () => {
    // Descending = the comparator is negated; the no-time bucket must not flip with it.
    const sorter = withTimeRemainingLast<Book>(
      LibrarySortByType.TimeRemaining,
      (a, b) => byTimeAsc(a, b) * -1,
    );
    const sorted = [finished, reading, unread, nearlyDone].sort(sorter);
    expect(sorted.map((b) => b.title)).toEqual(['Reading', 'NearlyDone', 'Finished', 'Unread']);
  });

  it('sinks groups, which never render a remaining time', () => {
    const sorter = withTimeRemainingLast<Book | BooksGroup>(
      LibrarySortByType.TimeRemaining,
      () => 0,
    );
    const sorted = [group, reading].sort(sorter);
    expect(sorted[0]).toBe(reading);
    expect(sorted[1]).toBe(group);
  });

  it('leaves other sorts untouched', () => {
    const sorter = withTimeRemainingLast<Book>(LibrarySortByType.Title, () => -1);
    expect(sorter(finished, reading)).toBe(-1);
  });
});

describe('time remaining uses each book’s measured pace (#6318)', () => {
  const slow = createMockBook({ hash: 'slow', title: 'Same', progress: [10, 20] });
  const fast = createMockBook({ hash: 'fast', title: 'Same', progress: [10, 30] });
  const paces = { slow: 120, fast: 15 };

  it.each([true, false])('matches the displayed minutes, ascending=%s', (ascending) => {
    const sorter = createBookSorter(
      LibrarySortByType.TimeRemaining,
      'en',
      'none',
      ascending,
      true,
      paces,
    );
    expect([slow, fast].sort(sorter).map((b) => b.hash)).toEqual(
      ascending ? ['fast', 'slow'] : ['slow', 'fast'],
    );
  });

  it('uses measured pace for secondary and within-group sorting too', () => {
    expect(
      createBookSorter(
        LibrarySortByType.Title,
        'en',
        LibrarySortByType.TimeRemaining,
        true,
        true,
        paces,
      )(slow, fast),
    ).toBeGreaterThan(0);
    expect(
      createWithinGroupSorter(
        LibraryGroupByType.Author,
        LibrarySortByType.Title,
        'en',
        true,
        LibrarySortByType.TimeRemaining,
        true,
        paces,
      )(slow, fast),
    ).toBeGreaterThan(0);
  });
});

describe('canRemoveFromDeviceOnly', () => {
  // #7318: bulk "Remove from Device Only" frees space but must keep each book
  // somewhere, so it applies only to local files that also live in the cloud
  // (or on the Audiobookshelf server, for an offline ABS download).
  it('accepts a downloaded book that has a cloud copy', () => {
    expect(canRemoveFromDeviceOnly(createMockBook({ downloadedAt: 200, uploadedAt: 100 }))).toBe(
      true,
    );
  });

  it('accepts an Audiobookshelf offline download', () => {
    expect(canRemoveFromDeviceOnly(createMockBook({ absDownloadedAt: 200 }))).toBe(true);
  });

  it('rejects a local-only book, whose file would be lost', () => {
    expect(canRemoveFromDeviceOnly(createMockBook({ downloadedAt: 200 }))).toBe(false);
  });

  it('rejects a cloud-only book, which has nothing on this device', () => {
    expect(canRemoveFromDeviceOnly(createMockBook({ uploadedAt: 100 }))).toBe(false);
  });
});
