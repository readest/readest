import { describe, expect, it } from 'vitest';
import type { Book } from '@/types/book';
import type { BookMetadata } from '@/libs/document';
import type { BookOrbitBookCard } from '@/services/bookorbit/client';
import {
  isBookOrbitSyncedBook,
  makeBookOrbitEbookSource,
  parseBookOrbitEbookSource,
  reconcileBookOrbitBooks,
} from '@/services/bookorbit/librarySync';

const makeMeta = (overrides: Partial<BookMetadata> = {}): BookMetadata => ({
  title: 'Untitled',
  author: '',
  language: '',
  ...overrides,
});

const makeCard = (overrides: Partial<BookOrbitBookCard> = {}): BookOrbitBookCard => ({
  id: 42,
  libraryId: 1,
  title: 'Sample Novel',
  authors: ['Alice Author'],
  seriesName: 'Sample Series',
  seriesIndex: 2,
  genres: ['Fiction'],
  tags: ['favorite'],
  language: 'en',
  readingProgress: 35,
  readStatus: { status: 'reading' },
  files: [{ id: 101, format: 'epub', role: 'primary', fileHash: 'abc123hash' }],
  ...overrides,
});

describe('BookOrbit bookshelf sync', () => {
  it('round-trips ebook source identifiers and ignores invalid strings', () => {
    const src = makeBookOrbitEbookSource(12, 34);
    expect(parseBookOrbitEbookSource(src)).toEqual({ bookId: 12, fileId: 34 });
    expect(parseBookOrbitEbookSource('bookorbit://12')).toBeNull();
    expect(parseBookOrbitEbookSource('bookorbit:ebook:0:1')).toBeNull();
    expect(isBookOrbitSyncedBook({ metadata: makeMeta({ bookOrbitSource: src }) })).toBe(true);
    expect(isBookOrbitSyncedBook({ metadata: makeMeta() })).toBe(false);
  });

  it('creates virtual ebook stubs with series, tags, progress, and skips audio-only cards', () => {
    const { upserts, tombstoneHashes } = reconcileBookOrbitBooks({
      cards: [
        makeCard(),
        makeCard({
          id: 99,
          title: 'Audio Only',
          files: [{ id: 202, format: 'm4b', role: 'primary' }],
        }),
      ],
      library: [],
      now: 1_700_000_000_000,
    });

    expect(tombstoneHashes).toEqual([]);
    expect(upserts).toHaveLength(1);
    const stub = upserts[0]!;
    expect(stub.hash).toBe('abc123hash');
    expect(stub.format).toBe('EPUB');
    expect(stub.title).toBe('Sample Novel');
    expect(stub.author).toBe('Alice Author');
    expect(stub.tags).toEqual(['favorite']);
    expect(stub.progress).toEqual([35, 100]);
    expect(stub.readingStatus).toBe('reading');
    expect(stub.downloadedAt).toBeUndefined();
    expect(stub.metadata?.series).toBe('Sample Series');
    expect(stub.metadata?.seriesIndex).toBe(2);
    expect(stub.metadata?.subject).toEqual(['Fiction', 'favorite']);
    expect(stub.metadata?.bookOrbitSource).toBe('bookorbit:ebook:42:101');
  });

  it('deduplicates against an existing local book by fileHash and preserves local state', () => {
    const localBook: Book = {
      hash: 'abc123hash',
      format: 'EPUB',
      title: 'Custom Local Title',
      author: 'Local Author',
      groupId: 'grp-1',
      groupName: 'Favorites',
      downloadedAt: 1_600_000_000_000,
      metadataUpdatedAt: 1_650_000_000_000,
      progress: [80, 100],
      createdAt: 1_600_000_000_000,
      updatedAt: 1_650_000_000_000,
      deletedAt: null,
    };

    const { upserts, tombstoneHashes } = reconcileBookOrbitBooks({
      cards: [makeCard()],
      library: [localBook],
      now: 1_700_000_000_000,
    });

    expect(tombstoneHashes).toEqual([]);
    expect(upserts).toHaveLength(1);
    const merged = upserts[0]!;
    expect(merged.hash).toBe('abc123hash');
    expect(merged.title).toBe('Custom Local Title');
    expect(merged.groupId).toBe('grp-1');
    expect(merged.downloadedAt).toBe(1_600_000_000_000);
    expect(merged.progress).toEqual([80, 100]);
    expect(merged.metadata?.bookOrbitSource).toBe('bookorbit:ebook:42:101');
  });

  it('tombstones removed virtual stubs while detaching downloaded local books', () => {
    const undownloaded: Book = {
      hash: 'virtual-1',
      format: 'EPUB',
      title: 'Remote Only',
      author: 'A',
      createdAt: 100,
      updatedAt: 100,
      deletedAt: null,
      metadata: makeMeta({ bookOrbitSource: 'bookorbit:ebook:10:11' }),
    };
    const downloaded: Book = {
      hash: 'local-2',
      format: 'EPUB',
      title: 'Downloaded Copy',
      author: 'B',
      downloadedAt: 200,
      createdAt: 100,
      updatedAt: 200,
      deletedAt: null,
      metadata: makeMeta({ bookOrbitSource: 'bookorbit:ebook:20:21', series: 'Keep Series' }),
    };

    const { upserts, tombstoneHashes } = reconcileBookOrbitBooks({
      cards: [],
      library: [undownloaded, downloaded],
      now: 500,
    });

    expect(tombstoneHashes).toEqual(['virtual-1']);
    expect(upserts).toHaveLength(1);
    expect(upserts[0]!.hash).toBe('local-2');
    expect(upserts[0]!.deletedAt).toBeNull();
    expect(upserts[0]!.metadata?.bookOrbitSource).toBeUndefined();
    expect(upserts[0]!.metadata?.series).toBe('Keep Series');
  });
});
