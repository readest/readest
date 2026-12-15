import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bookshelfStreamKeys, createBookFilter } from '@/app/library/utils/libraryUtils';
import { buildBookshelfRows, type ShelfSection } from '@/app/library/components/BookshelfStream';
import { shouldSortOPDSSection } from '@/app/library/components/Bookshelf';
import { useLibraryStore } from '@/store/libraryStore';
import { LibrarySortByType } from '@/types/settings';
import type { EnvConfigType } from '@/services/environment';
import {
  buildOPDSVirtualBooksByCatalog,
  dedupeOPDSPinnedCatalogs,
  filterSelectableBookHashes,
  shouldShowLibraryEmptyState,
} from '@/app/library/utils/opdsBookshelfUtils';
import type { Book } from '@/types/book';
import type { OPDSCatalog } from '@/types/opds';
import type { OPDSVirtualFeedCache } from '@/services/opds/virtualFeed';

describe('bookshelfStreamKeys', () => {
  it('treats the transient empty group as All', () => {
    expect(bookshelfStreamKeys('group=')).toEqual(bookshelfStreamKeys(''));
    expect(bookshelfStreamKeys('group=&sort=title')).toEqual(bookshelfStreamKeys('sort=title'));
  });

  it('changes the navigation key only when the group, shelf or grouping changes', () => {
    const all = bookshelfStreamKeys('').navigationKey;
    const group = bookshelfStreamKeys('group=abc1234&shelf=reading').navigationKey;
    expect(group).not.toBe(all);
    expect(bookshelfStreamKeys('group=abc1234').navigationKey).not.toBe(group);
    expect(bookshelfStreamKeys('groupBy=author').navigationKey).not.toBe(all);
  });

  it('keeps the navigation key across sort, view, search and dialog params', () => {
    const base = bookshelfStreamKeys('group=abc1234').navigationKey;
    for (const search of [
      'group=abc1234&sort=title&order=desc&thenSort=author&thenOrder=asc',
      'group=abc1234&view=list',
      'group=abc1234&q=dune&search=title&mode=fuzzy&matchCase=true&matchDiacritics=true&nearby=1',
      'group=abc1234&editBookshelf=reading&t=1764460800000',
    ]) {
      expect(bookshelfStreamKeys(search).navigationKey, search).toBe(base);
    }
  });

  it('keeps every param but the empty group in the scroll key', () => {
    expect(bookshelfStreamKeys('group=&q=dune&sort=title').scrollKey).toBe('q=dune&sort=title');
    expect(bookshelfStreamKeys('q=dune').scrollKey).not.toBe(
      bookshelfStreamKeys('q=dun').scrollKey,
    );
  });
});

describe('buildBookshelfRows', () => {
  const sampleBook = (hash: string): Book => ({
    hash,
    format: 'EPUB',
    title: `Book ${hash}`,
    author: 'Author',
    createdAt: 1000,
    updatedAt: 1000,
  });

  it('emits an empty row carrying emptyContent and a footer row when footerAction is provided', () => {
    const emptySection: ShelfSection = {
      definition: {
        id: 'opds-1',
        name: 'Calibre',
        layout: 'grid',
        kind: 'custom',
        rule: { kind: 'all' },
      } as unknown as ShelfSection['definition'],
      items: [],
      emptyContent: 'Loading catalog...',
      footerAction: 'Load more',
    };

    const rows = buildBookshelfRows([emptySection], 4);
    expect(rows.map((r) => r.type)).toEqual(['heading', 'empty', 'footer']);
    expect(rows[1]?.section.emptyContent).toBe('Loading catalog...');
    expect(rows[2]?.section.footerAction).toBe('Load more');
  });

  it('emits footer row after item rows when section has items and footerAction', () => {
    const populatedSection: ShelfSection = {
      definition: {
        id: 'opds-2',
        name: 'Calibre',
        layout: 'grid',
        kind: 'custom',
        rule: { kind: 'all' },
      } as unknown as ShelfSection['definition'],
      items: [sampleBook('b1'), sampleBook('b2')],
      footerAction: 'Load more',
    };

    const rows = buildBookshelfRows([populatedSection], 4);
    expect(rows.map((r) => r.type)).toEqual(['heading', 'items', 'footer']);
    expect(rows[2]?.key).toBe('opds-2:footer');
  });
});

describe('opdsBookshelfUtils virtual OPDS dedup, search merge, selection, and empty state', () => {
  const catalog: OPDSCatalog = {
    id: 'legacy-cat-1',
    contentId: 'content-cat-1',
    name: 'Calibre',
    url: 'https://books.example.com/opds',
    showInBookshelf: true,
  };

  const feed: OPDSVirtualFeedCache = {
    catalogId: 'content-cat-1',
    feedUrl: 'https://books.example.com/opds',
    fetchedAt: 1000,
    entries: [
      {
        catalogId: 'content-cat-1',
        entryId: 'e-entry-mapped',
        title: 'Mapped By Entry',
        author: 'Author A',
        acquisitionUrl: 'https://books.example.com/a.epub',
        mimeType: 'application/epub+zip',
        position: 0,
      },
      {
        catalogId: 'content-cat-1',
        entryId: 'e-source-mapped',
        title: 'Mapped By Source',
        author: 'Author B',
        acquisitionUrl: 'https://books.example.com/b.epub',
        mimeType: 'application/epub+zip',
        position: 1,
      },
      {
        catalogId: 'content-cat-1',
        entryId: 'e-local-opds',
        title: 'Local OPDS Book',
        author: 'Author C',
        acquisitionUrl: 'https://books.example.com/c.epub',
        mimeType: 'application/epub+zip',
        position: 2,
      },
      {
        catalogId: 'content-cat-1',
        entryId: 'e-virtual-only',
        title: 'Dune Messiah',
        author: 'Frank Herbert',
        acquisitionUrl: 'https://books.example.com/dune.epub',
        mimeType: 'application/epub+zip',
        position: 3,
      },
    ],
  };

  const makeLocalBook = (hash: string, overrides: Partial<Book> = {}): Book => ({
    hash,
    format: 'EPUB',
    title: `Local ${hash}`,
    author: 'Local Author',
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  });

  it('deduplicates virtual entries via entryMappings, sourceMappings, and localOpdsKeys', () => {
    const visibleBooks: Book[] = [
      makeLocalBook('hash-entry'),
      makeLocalBook('hash-source'),
      makeLocalBook('hash-local-opds', {
        opdsSource: {
          catalogId: 'legacy-cat-1',
          catalogName: 'Calibre',
          entryId: 'e-local-opds',
          acquisitionUrl: 'https://books.example.com/c.epub',
          mimeType: 'application/epub+zip',
          virtual: false,
        },
      }),
    ];

    const byCatalog = buildOPDSVirtualBooksByCatalog({
      pinnedCatalogs: dedupeOPDSPinnedCatalogs([catalog, { ...catalog }]),
      feedsByCatalog: { 'content-cat-1': feed },
      entryMappings: { 'content-cat-1': { 'e-entry-mapped': 'hash-entry' } },
      sourceMappings: {
        'legacy-cat-1': { 'https://books.example.com/b.epub': 'hash-source' },
      },
      visibleBooks,
    });

    const projected = byCatalog.get('content-cat-1') ?? [];
    expect(projected.map((b) => b.opdsSource?.entryId)).toEqual(['e-virtual-only']);
  });

  it('reappears a virtual entry when its local copy is soft-deleted (omitted from visibleBooks)', () => {
    // Soft-deleted local books are excluded from visibleBooks before projection
    const byCatalog = buildOPDSVirtualBooksByCatalog({
      pinnedCatalogs: [catalog],
      feedsByCatalog: { 'content-cat-1': feed },
      entryMappings: { 'content-cat-1': { 'e-entry-mapped': 'deleted-hash' } },
      sourceMappings: {},
      visibleBooks: [],
    });

    const projected = byCatalog.get('content-cat-1') ?? [];
    expect(projected.map((b) => b.opdsSource?.entryId)).toContain('e-entry-mapped');
  });

  it('merges deduplicated virtual books into search results without duplicating local copies', () => {
    const localDune = makeLocalBook('hash-local-dune', {
      title: 'Dune',
      author: 'Frank Herbert',
      opdsSource: {
        catalogId: 'content-cat-1',
        catalogName: 'Calibre',
        entryId: 'e-local-opds',
        acquisitionUrl: 'https://books.example.com/c.epub',
        mimeType: 'application/epub+zip',
        virtual: false,
      },
    });
    const byCatalog = buildOPDSVirtualBooksByCatalog({
      pinnedCatalogs: [catalog],
      feedsByCatalog: { 'content-cat-1': feed },
      entryMappings: {},
      sourceMappings: {},
      visibleBooks: [localDune],
    });
    const virtualBooks = Array.from(byCatalog.values()).flat();
    const filter = createBookFilter('dune');
    const results = [...[localDune], ...virtualBooks].filter((book) => filter(book));

    expect(results.map((b) => b.title)).toEqual(['Dune', 'Dune Messiah']);
    // Virtual books are excluded from selection hashes
    expect(filterSelectableBookHashes(results)).toEqual(['hash-local-dune']);
  });

  it('suppresses LibraryEmptyState when at least one OPDS catalog is pinned', () => {
    expect(shouldShowLibraryEmptyState(0, 1)).toBe(false);
    expect(shouldShowLibraryEmptyState(0, 0)).toBe(true);
    expect(shouldShowLibraryEmptyState(2, 0)).toBe(false);
  });
});

describe('useLibraryStore virtual OPDS book persistence guards', () => {
  const makeBook = (hash: string, overrides: Partial<Book> = {}): Book => ({
    hash,
    format: 'EPUB',
    title: `Book ${hash}`,
    author: 'Author',
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  });

  const virtualBook = makeBook('opds:abc123/entry-1', {
    opdsSource: {
      catalogId: 'cat-1',
      catalogName: 'Calibre',
      entryId: 'entry-1',
      acquisitionUrl: 'https://books.example.com/1.epub',
      mimeType: 'application/epub+zip',
      virtual: true,
    },
  });

  const downloadedOpdsBook = makeBook('real-hash-1', {
    downloadedAt: 2000,
    opdsSource: {
      catalogId: 'cat-1',
      catalogName: 'Calibre',
      entryId: 'entry-1',
      acquisitionUrl: 'https://books.example.com/1.epub',
      mimeType: 'application/epub+zip',
      virtual: false,
    },
  });

  beforeEach(() => {
    useLibraryStore.setState({
      library: [],
      libraryLoaded: true,
      hashIndex: new Map(),
      visibleLibrary: [],
      groups: {},
    });
  });

  it('filters virtual OPDS books out of setLibrary', () => {
    useLibraryStore.getState().setLibrary([virtualBook, downloadedOpdsBook]);
    expect(useLibraryStore.getState().library.map((b) => b.hash)).toEqual(['real-hash-1']);
    expect(useLibraryStore.getState().visibleLibrary.map((b) => b.hash)).toEqual(['real-hash-1']);
  });

  it('rejects virtual OPDS books in updateBooks without calling saveLibraryBooks', async () => {
    const saveLibraryBooks = vi.fn().mockResolvedValue(undefined);
    const loadLibraryBooks = vi.fn().mockResolvedValue([]);
    const envConfig = {
      getAppService: vi.fn().mockResolvedValue({ saveLibraryBooks, loadLibraryBooks }),
    } as unknown as EnvConfigType;

    await useLibraryStore.getState().updateBooks(envConfig, [virtualBook]);
    expect(useLibraryStore.getState().library).toEqual([]);
    expect(saveLibraryBooks).not.toHaveBeenCalled();

    await useLibraryStore.getState().updateBooks(envConfig, [virtualBook, downloadedOpdsBook]);
    expect(useLibraryStore.getState().library.map((b) => b.hash)).toEqual(['real-hash-1']);
    expect(saveLibraryBooks).toHaveBeenCalledTimes(1);
    expect(saveLibraryBooks).toHaveBeenCalledWith([downloadedOpdsBook]);
  });
});

describe('shouldSortOPDSSection', () => {
  it('skips sorting for Custom sort regardless of direction or secondary sort', () => {
    expect(
      shouldSortOPDSSection({
        by: LibrarySortByType.Custom,
        ascending: false,
        thenBy: 'none',
      }),
    ).toBe(false);
    expect(
      shouldSortOPDSSection({
        by: LibrarySortByType.Custom,
        ascending: true,
        thenBy: LibrarySortByType.Title,
      }),
    ).toBe(false);
  });

  it('skips sorting for default Updated descending with no secondary sort', () => {
    expect(
      shouldSortOPDSSection({
        by: LibrarySortByType.Updated,
        ascending: false,
        thenBy: 'none',
      }),
    ).toBe(false);
  });

  it('sorts when Updated is ascending, has a secondary sort, or uses another primary key', () => {
    expect(
      shouldSortOPDSSection({
        by: LibrarySortByType.Updated,
        ascending: true,
        thenBy: 'none',
      }),
    ).toBe(true);
    expect(
      shouldSortOPDSSection({
        by: LibrarySortByType.Updated,
        ascending: false,
        thenBy: LibrarySortByType.Title,
      }),
    ).toBe(true);
    expect(
      shouldSortOPDSSection({
        by: LibrarySortByType.Title,
        ascending: false,
        thenBy: 'none',
      }),
    ).toBe(true);
  });
});
