import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { SystemSettings } from '@/types/settings';
import type { AppService } from '@/types/system';
import { DEFAULT_BOOKORBIT_SETTINGS, DEFAULT_SYSTEM_SETTINGS } from '@/services/constants';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { md5, partialMD5Ranges } from '@/utils/md5';
import { transformBookFromDB } from '@/utils/transform';
import {
  isBookOrbitEbook,
  isBookOrbitSyncedBook,
  makeBookOrbitAudioFilePath,
  makeBookOrbitEbookSource,
  makeBookOrbitServerKey,
  parseBookOrbitAudioFilePath,
  parseBookOrbitEbookSource,
} from '@/services/bookorbit/audiobookId';
import {
  BookOrbitAuthError,
  BookOrbitClient,
  type BookOrbitBookCard,
} from '@/services/bookorbit/client';
import {
  cancelBookOrbitLibrarySync,
  downloadBookOrbitCover,
  downloadBookOrbitEbook,
  resolveBookOrbitTargetHash,
  mapBookOrbitFormat,
  mapBookOrbitProgress,
  mapBookOrbitReadStatus,
  reconcileBookOrbitBooks,
  removeBookOrbitLibraryBooks,
  syncBookOrbitLibrary,
} from '@/services/bookorbit/librarySync';
import { pushStatsToBookOrbit } from '@/services/bookorbit/statsPush';

const mockAutoPair = vi.hoisted(() => vi.fn().mockResolvedValue(true));

vi.mock('@/services/bookorbit/autoPair', () => ({
  autoPairBookOrbitAudiobook: mockAutoPair,
  loadEbookChapterIds: vi.fn().mockResolvedValue(['ch1']),
}));

vi.mock('@/utils/fetch', () => ({
  platformFetch: (...args: Parameters<typeof fetch>) => fetch(...args),
}));

const computePartialMd5 = (bytes: Uint8Array): string => {
  const hash = md5.create();
  for (const [start, end] of partialMD5Ranges(bytes.byteLength)) {
    hash.update(bytes.subarray(start, end));
  }
  return hash.hex();
};

const makeValidEpubBytes = async (salt = 'default'): Promise<Uint8Array<ArrayBuffer>> => {
  const { TextReader, Uint8ArrayWriter, ZipWriter } = await import('@zip.js/zip.js');
  const writer = new ZipWriter(new Uint8ArrayWriter());
  await writer.add(
    'META-INF/container.xml',
    new TextReader(
      `<container version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles><!-- ${salt} --></container>`,
    ),
  );
  return new Uint8Array(await writer.close());
};

const makeCard = (overrides: Partial<BookOrbitBookCard> = {}): BookOrbitBookCard => ({
  id: 42,
  libraryId: 1,
  title: 'Dune',
  authors: ['Frank Herbert'],
  language: 'en',
  pageCount: 412,
  coverVersion: 'v1',
  files: [{ id: 101, format: 'epub', role: 'primary', sizeBytes: 12345 }],
  ...overrides,
});

const makeMockAppService = () => {
  const savedLibraries: Book[][] = [];
  const writtenFiles = new Map<string, ArrayBuffer | string | File>();
  const deletedFiles: string[] = [];
  const appService = {
    writeFile: vi.fn(async (path: string, _base: string, content: ArrayBuffer | string | File) => {
      writtenFiles.set(path, content);
    }),
    deleteFile: vi.fn(async (path: string) => {
      deletedFiles.push(path);
      writtenFiles.delete(path);
    }),
    getCoverImageUrl: vi.fn(async (book: Book) => `asset://cover/${book.hash}.png`),
    generateCoverImageUrl: vi.fn(async (book: Book) => `asset://cover/${book.hash}.png`),
    saveLibraryBooks: vi.fn(async (books: Book[]) => {
      savedLibraries.push(books);
    }),
    saveSettings: vi.fn(async () => {}),
    loadBookConfig: vi.fn(async () => ({})),
    saveBookConfig: vi.fn(async () => {}),
    loadBookContent: vi.fn(),
    resolveNativeBookFilePath: vi.fn(async () => null),
    loadLibraryBooks: vi.fn(async () => []),
  } as unknown as AppService;
  return { appService, savedLibraries, writtenFiles, deletedFiles };
};

const resetStores = (bookorbitOverrides: Record<string, unknown> = {}) => {
  useLibraryStore.setState({ library: [], libraryLoaded: true });
  useSettingsStore.setState({
    settings: {
      ...(DEFAULT_SYSTEM_SETTINGS as SystemSettings),
      bookorbit: {
        ...DEFAULT_BOOKORBIT_SETTINGS,
        serverUrl: 'https://bookorbit.example.com',
        username: 'alice',
        password: 'secret',
        userkey: 'uk',
        enabled: true,
        syncLibrary: true,
        ...bookorbitOverrides,
      },
    },
  });
};

describe('bookorbit/audiobookId helpers', () => {
  it('encodes and parses ebook and audio identifiers strictly', () => {
    const src = makeBookOrbitEbookSource(42, 101);
    expect(src).toBe('bookorbit-ebook://42/101');
    expect(parseBookOrbitEbookSource(src)).toEqual({ bookId: 42, fileId: 101 });
    expect(parseBookOrbitEbookSource('bookorbit-ebook://0/101')).toBeNull();
    expect(parseBookOrbitEbookSource('bookorbit-ebook://42/0')).toBeNull();
    expect(parseBookOrbitEbookSource('bookorbit-ebook://abc/1')).toBeNull();
    expect(parseBookOrbitAudioFilePath('bookorbit://42')).toBe(42);
    expect(parseBookOrbitAudioFilePath('bookorbit://0')).toBeNull();
    expect(isBookOrbitEbook({ metadata: { bookOrbitSource: src } })).toBe(true);
    expect(isBookOrbitSyncedBook({ format: 'BOOKORBIT' })).toBe(true);
    expect(isBookOrbitSyncedBook({ format: 'EPUB', metadata: { bookOrbitSource: src } })).toBe(
      true,
    );
    expect(isBookOrbitSyncedBook({ format: 'EPUB' })).toBe(false);
  });
});

describe('bookorbit format/status/progress mappers', () => {
  it('maps supported ebook formats and rejects prototype keys or non-strings', () => {
    expect(mapBookOrbitFormat('epub')).toBe('EPUB');
    expect(mapBookOrbitFormat('KEPUB')).toBe('EPUB');
    expect(mapBookOrbitFormat('pdf')).toBe('PDF');
    expect(mapBookOrbitFormat('cbz')).toBe('CBZ');
    expect(mapBookOrbitFormat('m4b')).toBeNull();
    expect(mapBookOrbitFormat('constructor')).toBeNull();
    expect(mapBookOrbitFormat('__proto__')).toBeNull();
    expect(mapBookOrbitFormat('toString')).toBeNull();
    expect(mapBookOrbitFormat(123)).toBeNull();
  });

  it('maps BookOrbit read statuses and progress', () => {
    expect(mapBookOrbitReadStatus('read')).toBe('finished');
    expect(mapBookOrbitReadStatus('skimmed')).toBe('finished');
    expect(mapBookOrbitReadStatus('abandoned')).toBe('abandoned');
    expect(mapBookOrbitReadStatus('unread')).toBe('unread');
    expect(mapBookOrbitReadStatus('want_to_read')).toBe('unread');
    expect(mapBookOrbitReadStatus('reading')).toBeUndefined();
    expect(mapBookOrbitProgress(0.5, 400)).toEqual([200, 400]);
    expect(mapBookOrbitProgress(50, null)).toEqual([50, 100]);
    expect(mapBookOrbitProgress(0, 400)).toBeUndefined();
  });
});

describe('reconcileBookOrbitBooks', () => {
  it('creates ebook stubs with deterministic hash and marks narration for EPUB + audio', () => {
    const res = reconcileBookOrbitBooks({
      cards: [
        makeCard({
          files: [
            { id: 101, format: 'epub', role: 'primary' },
            { id: 102, format: 'm4b', role: 'content' },
          ],
          readStatus: { status: 'read', updatedAt: '2026-01-02T00:00:00Z' },
          readingProgress: 0.25,
          tags: ['sci-fi'],
        }),
      ],
      existingLibrary: [],
      now: 1_700_000_000_000,
    });

    expect(res.upserts).toHaveLength(1);
    const book = res.upserts[0]!;
    expect(book.hash).toBe(md5('bookorbit-ebook://42/101'));
    expect(book.format).toBe('EPUB');
    expect(book.hasNarration).toBe(true);
    expect(book.metadata?.bookOrbitHasAudio).toBe(true);
    expect(book.metadata?.bookOrbitSource).toBe('bookorbit-ebook://42/101');
    expect(book.readingStatus).toBe('finished');
    expect(book.progress).toEqual([103, 412]);
  });

  it('keeps non-EPUB + primary audio as playable BOOKORBIT audiobook instead of unpairable PDF', () => {
    const res = reconcileBookOrbitBooks({
      cards: [
        makeCard({
          id: 55,
          files: [
            { id: 201, format: 'pdf', role: 'content' },
            { id: 202, format: 'm4b', role: 'primary', durationSeconds: 36000 },
          ],
          readStatus: { status: 'read', updatedAt: '2026-01-02T00:00:00Z' },
          readingProgress: 0.5,
        }),
      ],
      existingLibrary: [],
      now: 1_700_000_000_000,
    });

    expect(res.upserts).toHaveLength(1);
    const book = res.upserts[0]!;
    expect(book.format).toBe('BOOKORBIT');
    expect(book.filePath).toBe('bookorbit://55');
    expect(book.duration).toBe(36000);
    expect(book.readingStatus).toBe('finished');
    expect(book.progress).toEqual([18000, 36000]);
  });

  it('recovers detached downloaded BookOrbit books without wiping downloadedAt or user edits', () => {
    const src = makeBookOrbitEbookSource(42, 101);
    const detached: Book = {
      hash: md5(src),
      format: 'EPUB',
      title: 'My Edited Dune',
      author: 'Frank Herbert',
      primaryLanguage: 'fr',
      metadataUpdatedAt: 1_699_000_000_000,
      downloadedAt: 1_698_000_000_000,
      groupId: 'grp-1',
      groupName: 'Favorites',
      progress: [200, 412],
      createdAt: 1_690_000_000_000,
      updatedAt: 1_699_500_000_000,
      deletedAt: null,
      coverDownloadedAt: 1_698_000_000_000,
      metadata: {
        title: 'My Edited Dune',
        author: 'Frank Herbert',
        language: 'fr',
        bookOrbitFileHash: 'deadbeef',
      },
    };

    const res = reconcileBookOrbitBooks({
      cards: [makeCard({ title: 'Server Dune', language: 'en' })],
      existingLibrary: [detached],
      now: 1_700_000_000_000,
    });

    expect(res.upserts).toHaveLength(1);
    const merged = res.upserts[0]!;
    expect(merged.title).toBe('My Edited Dune');
    expect(merged.primaryLanguage).toBe('fr');
    expect(merged.downloadedAt).toBe(1_698_000_000_000);
    expect(merged.groupId).toBe('grp-1');
    expect(merged.progress).toEqual([200, 412]);
    expect(merged.updatedAt).toBe(1_699_500_000_000); // non-reading metadata sync doesn't bump updatedAt
    expect(merged.metadata?.bookOrbitSource).toBe(src);
    expect(merged.metadata?.bookOrbitFileHash).toBe('deadbeef');
  });

  it('does not resurrect user-deleted BookOrbit books, but revives sync-removed ones', () => {
    const userDeletedSrc = makeBookOrbitEbookSource(10, 100);
    const syncRemovedSrc = makeBookOrbitEbookSource(11, 101);
    const existing: Book[] = [
      {
        hash: md5(userDeletedSrc),
        format: 'EPUB',
        title: 'User Deleted',
        author: 'A',
        createdAt: 1000,
        updatedAt: 2000,
        deletedAt: 3000,
        metadata: {
          title: 'User Deleted',
          author: 'A',
          language: '',
          bookOrbitSource: userDeletedSrc,
        },
      },
      {
        hash: md5(syncRemovedSrc),
        format: 'EPUB',
        title: 'Sync Removed',
        author: 'B',
        createdAt: 1000,
        updatedAt: 2000,
        deletedAt: 3000,
        metadata: {
          title: 'Sync Removed',
          author: 'B',
          language: '',
          bookOrbitSource: syncRemovedSrc,
          bookOrbitSyncRemoved: true,
        },
      },
    ];

    const res = reconcileBookOrbitBooks({
      cards: [
        makeCard({
          id: 10,
          title: 'User Deleted',
          files: [{ id: 100, format: 'epub', role: 'primary' }],
        }),
        makeCard({
          id: 11,
          title: 'Sync Removed',
          files: [{ id: 101, format: 'epub', role: 'primary' }],
        }),
      ],
      existingLibrary: existing,
      now: 5000,
    });

    expect(res.upserts.map((b) => b.title)).toEqual(['Sync Removed']);
    expect(res.upserts[0]!.deletedAt).toBeNull();
    expect(res.upserts[0]!.metadata?.bookOrbitSyncRemoved).toBeUndefined();
  });

  it('updates format and clears hasNarration on undownloaded stub when server files change', () => {
    const src = makeBookOrbitEbookSource(42, 10);
    const stub: Book = {
      hash: md5(src),
      format: 'PDF',
      title: 'Dune',
      author: 'Frank Herbert',
      hasNarration: true,
      createdAt: 1000,
      updatedAt: 2000,
      deletedAt: null,
      coverDownloadedAt: 1500,
      metadata: {
        title: 'Dune',
        author: 'Frank Herbert',
        language: 'en',
        bookOrbitSource: src,
        bookOrbitHasAudio: true,
        bookOrbitCoverVersion: 'v1',
      },
    };

    const res = reconcileBookOrbitBooks({
      cards: [
        makeCard({
          id: 42,
          title: 'Dune Revised',
          files: [{ id: 11, format: 'epub', role: 'primary' }],
        }),
      ],
      existingLibrary: [stub],
      now: 5000,
    });

    expect(res.upserts).toHaveLength(1);
    const updated = res.upserts[0]!;
    expect(updated.format).toBe('EPUB');
    expect(updated.hasNarration).toBeUndefined();
    expect(updated.metadata?.bookOrbitSource).toBe('bookorbit-ebook://42/11');
    expect(updated.metadata?.title).toBe('Dune Revised');
    expect(updated.updatedAt).toBe(2000);
  });

  it('preserves OPDS-imported bookorbit:// audiobook ownership and carries over state on audio->ebook transition', () => {
    const opdsAudio: Book = {
      hash: md5('bookorbit://77'),
      format: 'BOOKORBIT',
      filePath: 'bookorbit://77',
      title: 'OPDS Audio',
      author: 'Author',
      createdAt: 1000,
      updatedAt: 2000,
      deletedAt: null,
      coverDownloadedAt: 1500,
    };
    const transitioningAudio: Book = {
      hash: md5('bookorbit://88'),
      format: 'BOOKORBIT',
      filePath: 'bookorbit://88',
      title: 'Custom Audio Title',
      author: 'Author',
      metadataUpdatedAt: 2500,
      groupId: 'g1',
      groupName: 'Listening',
      readingStatus: 'finished',
      readingStatusUpdatedAt: 2600,
      createdAt: 1000,
      updatedAt: 2600,
      deletedAt: null,
      metadata: {
        title: 'Custom Audio Title',
        author: 'Author',
        language: '',
        bookOrbitSource: 'bookorbit://88',
      },
    };

    const res = reconcileBookOrbitBooks({
      cards: [
        makeCard({
          id: 77,
          title: 'OPDS Audio',
          files: [{ id: 1, format: 'm4b', role: 'primary', durationSeconds: 1200 }],
        }),
        makeCard({
          id: 88,
          title: 'Server Ebook',
          files: [{ id: 2, format: 'epub', role: 'primary' }],
        }),
      ],
      existingLibrary: [opdsAudio, transitioningAudio],
      now: 5000,
    });

    const updatedOpds = res.upserts.find((b) => b.hash === opdsAudio.hash)!;
    expect(updatedOpds.metadata?.bookOrbitSource).toBeUndefined();
    expect(updatedOpds.duration).toBe(1200);

    const newEbook = res.upserts.find(
      (b) => b.metadata?.bookOrbitSource === 'bookorbit-ebook://88/2',
    )!;
    expect(newEbook.title).toBe('Custom Audio Title');
    expect(newEbook.groupId).toBe('g1');
    expect(newEbook.readingStatus).toBe('finished');
    expect(res.tombstoneHashes).toContain(transitioningAudio.hash);
  });

  it('handles malformed runtime card fields safely without throwing', () => {
    const malformed = {
      id: 99,
      title: 12345,
      authors: 'NotAnArray',
      tags: 'NotAnArray',
      genres: [null, 42, 'Valid'],
      coverVersion: 'x'.repeat(500),
      files: [
        { id: 1, format: 'constructor', role: 'primary' },
        { id: 2, format: 'epub', role: 'primary' },
      ],
    } as unknown as BookOrbitBookCard;

    const res = reconcileBookOrbitBooks({
      cards: [malformed],
      existingLibrary: [],
      now: 5000,
    });

    expect(res.upserts).toHaveLength(1);
    expect(res.upserts[0]!.format).toBe('EPUB');
    expect(res.upserts[0]!.title).toBe('#99');
    expect(res.upserts[0]!.metadata?.bookOrbitCoverVersion?.length).toBe(128);
  });
});

describe('BookOrbitClient REST & pagination', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses 0-based pagination, sends customHeaders on login, and retries 401 on fetchCover/fetchBookFile', async () => {
    const pagesRequested: number[] = [];
    let loginCustomHeader: string | null = null;
    let coverAttempts = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = new Headers(init?.headers);
      if (url.endsWith('/api/v1/auth/login')) {
        loginCustomHeader = headers.get('X-Proxy-Token');
        return new Response(JSON.stringify({ accessToken: 'tok-1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/v1/libraries')) {
        return new Response(
          JSON.stringify({
            libraries: [{ id: 1, name: 'Main' }],
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }
      if (url.endsWith('/api/v1/libraries/1/books')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        pagesRequested.push(body.page);
        if (body.page === 0) {
          return new Response(
            JSON.stringify({ items: [makeCard({ id: 1 })], total: 2, page: 0, size: 1 }),
            {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            },
          );
        }
        return new Response(
          JSON.stringify({ items: [makeCard({ id: 2 })], total: 2, page: 1, size: 1 }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }
      if (url.endsWith('/api/v1/books/42/cover')) {
        coverAttempts += 1;
        if (coverAttempts === 1) {
          return new Response('Unauthorized', { status: 401 });
        }
        expect(headers.get('Accept')).toBe('image/*');
        return new Response(
          new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]),
          {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          },
        );
      }
      return new Response('Not Found', { status: 404 });
    });

    const client = new BookOrbitClient(
      {
        serverUrl: 'https://bookorbit.example.com',
        username: 'alice',
        password: 'secret',
        customHeaders: { 'X-Proxy-Token': 'proxy-ok' },
        allowSelfSignedCert: false,
      },
      { onTokensUpdated: () => {} },
    );

    const libs = await client.getLibraries();
    expect(libs).toEqual([{ id: 1, name: 'Main' }]);

    const books = await client.getLibraryBooks(1, 1);
    expect(pagesRequested).toEqual([0, 1]);
    expect(books.map((b) => b.id)).toEqual([1, 2]);

    const coverRes = await client.fetchCover(42);
    expect(coverRes.ok).toBe(true);
    expect(coverAttempts).toBe(2);
    expect(loginCustomHeader).toBe('proxy-ok');

    await expect(client.fetchCover(0)).rejects.toThrow();
    await expect(client.fetchBookFile(-5)).rejects.toThrow();
  });

  it('rejects password login when username is missing', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('', { status: 401 }));
    const client = new BookOrbitClient(
      {
        serverUrl: 'https://bookorbit.example.com',
        username: '',
        password: 'secret',
        allowSelfSignedCert: false,
      },
      { onTokensUpdated: () => {} },
    );
    await expect(client.getLibraries()).rejects.toBeInstanceOf(BookOrbitAuthError);
    // Only the initial GET failed with 401; no /api/v1/auth/login call was attempted.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('syncBookOrbitLibrary, removeBookOrbitLibraryBooks & downloadBookOrbitEbook', () => {
  beforeEach(() => {
    resetStores();
    mockAutoPair.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cancelBookOrbitLibrarySync();
  });

  it('respects empty libraryIds: [] by syncing 0 libraries and tombstoning stubs', async () => {
    const existingStub: Book = {
      hash: md5('bookorbit-ebook://42/101'),
      format: 'EPUB',
      title: 'Dune',
      author: 'Frank Herbert',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: {
        title: 'Dune',
        author: 'Frank Herbert',
        language: '',
        bookOrbitSource: 'bookorbit-ebook://42/101',
      },
    };
    resetStores({ libraryIds: [] });
    useLibraryStore.setState({ library: [existingStub] });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/v1/libraries')) {
        return new Response(JSON.stringify([{ id: 1, name: 'Main' }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const { appService } = makeMockAppService();
    const count = await syncBookOrbitLibrary(appService);
    expect(count).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('/libraries/1/books'),
      expect.anything(),
    );
    const stored = useLibraryStore.getState().library[0]!;
    expect(stored.deletedAt).not.toBeNull();
    expect(stored.metadata?.bookOrbitSyncRemoved).toBe(true);
  });

  it('coalesces concurrent syncBookOrbitLibrary calls and aborts commit when cancelled mid-flight', async () => {
    let releaseCover!: () => void;
    const coverGate = new Promise<void>((r) => {
      releaseCover = r;
    });
    let markCoverStarted!: () => void;
    const coverStarted = new Promise<void>((r) => {
      markCoverStarted = r;
    });
    let libFetchCount = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), { status: 200 });
      }
      if (url.endsWith('/api/v1/libraries')) {
        libFetchCount += 1;
        return new Response(JSON.stringify([{ id: 1, name: 'Main' }]), { status: 200 });
      }
      if (url.endsWith('/api/v1/libraries/1/books')) {
        return new Response(JSON.stringify({ items: [makeCard()], total: 1, page: 0, size: 100 }), {
          status: 200,
        });
      }
      if (url.endsWith('/api/v1/books/42/cover')) {
        markCoverStarted();
        await coverGate;
        return new Response(
          new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]),
          {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          },
        );
      }
      return new Response('Not Found', { status: 404 });
    });

    const { appService } = makeMockAppService();
    const p1 = syncBookOrbitLibrary(appService);
    const p2 = syncBookOrbitLibrary(appService);
    expect(p1).toBe(p2);

    await coverStarted;
    cancelBookOrbitLibrarySync();
    releaseCover();

    const count = await p1;
    expect(count).toBe(0);
    expect(libFetchCount).toBe(1);
    expect(useLibraryStore.getState().library).toHaveLength(0);
  });

  it('rejects HTML 200 responses, cleans up write failures, deduplicates against local books, and awaits autoPair', async () => {
    const epubBytes = await makeValidEpubBytes('t1');
    const realPartialMd5 = computePartialMd5(epubBytes);
    const stubSrc = makeBookOrbitEbookSource(42, 101);
    const stub: Book = {
      hash: md5(stubSrc),
      format: 'EPUB',
      title: 'Dune',
      author: 'Frank Herbert',
      hasNarration: true,
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      coverDownloadedAt: 1000,
      metadata: {
        title: 'Dune',
        author: 'Frank Herbert',
        language: 'en',
        bookOrbitSource: stubSrc,
        bookOrbitHasAudio: true,
      },
    };

    // 1) HTML 200 response is rejected
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), { status: 200 });
      }
      return new Response('<html>Login</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    });
    const { appService } = makeMockAppService();
    const htmlRes = await downloadBookOrbitEbook(appService, stub);
    expect(htmlRes.ok).toBe(false);
    expect(appService.writeFile).not.toHaveBeenCalled();

    // 2) Valid EPUB returns immutable Book and awaits autoPairBookOrbitAudiobook
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), { status: 200 });
      }
      return new Response(epubBytes, {
        status: 200,
        headers: { 'Content-Type': 'application/epub+zip' },
      });
    });
    let resolveAutoPair!: (v: boolean) => void;
    mockAutoPair.mockImplementationOnce(
      () =>
        new Promise<boolean>((r) => {
          resolveAutoPair = r;
        }),
    );
    let settled = false;
    const dlPromise = downloadBookOrbitEbook(appService, stub).then((r) => {
      settled = true;
      return r;
    });
    await vi.waitFor(() => expect(mockAutoPair).toHaveBeenCalledTimes(1));
    expect(settled).toBe(false);
    resolveAutoPair(true);
    const okRes = await dlPromise;
    expect(okRes.ok).toBe(true);
    expect(okRes.book).not.toBe(stub); // immutable clone
    expect(stub.downloadedAt).toBeUndefined(); // original not mutated
    expect(okRes.book?.downloadedAt).toBeTypeOf('number');
    expect(okRes.book?.metadata?.bookOrbitFileHash).toBe(realPartialMd5);

    // 3) Deduplication against already-imported local book with same partial MD5
    const existingLocal: Book = {
      hash: realPartialMd5,
      format: 'EPUB',
      title: 'Dune (Local)',
      author: 'Frank Herbert',
      downloadedAt: 900,
      createdAt: 900,
      updatedAt: 900,
      deletedAt: null,
    };
    useLibraryStore.setState({ library: [existingLocal, stub] });
    const dedupRes = await downloadBookOrbitEbook(appService, stub);
    expect(dedupRes.ok).toBe(true);
    expect(dedupRes.deduplicated).toBe(true);
    expect(dedupRes.book?.hash).toBe(realPartialMd5);
    expect(dedupRes.book?.metadata?.bookOrbitSource).toBe(stubSrc);
    const storedStub = useLibraryStore.getState().library.find((b) => b.hash === stub.hash)!;
    expect(storedStub.deletedAt).not.toBeNull();
  });

  it('removeBookOrbitLibraryBooks preserves downloaded provenance when detachDownloaded is false', async () => {
    const dlSrc = makeBookOrbitEbookSource(1, 10);
    const stubSrc = makeBookOrbitEbookSource(2, 20);
    const downloaded: Book = {
      hash: md5(dlSrc),
      format: 'EPUB',
      title: 'Downloaded',
      author: 'A',
      downloadedAt: 1000,
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: { title: 'Downloaded', author: 'A', language: '', bookOrbitSource: dlSrc },
    };
    const remoteStub: Book = {
      hash: md5(stubSrc),
      format: 'EPUB',
      title: 'Remote',
      author: 'B',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: { title: 'Remote', author: 'B', language: '', bookOrbitSource: stubSrc },
    };
    const userDeletedSrc = makeBookOrbitEbookSource(3, 30);
    const userDeleted: Book = {
      hash: md5(userDeletedSrc),
      format: 'EPUB',
      title: 'Deleted By User',
      author: 'C',
      createdAt: 1000,
      updatedAt: 2000,
      deletedAt: 2000,
      metadata: {
        title: 'Deleted By User',
        author: 'C',
        language: '',
        bookOrbitSource: userDeletedSrc,
      },
    };
    const opdsAudioPath = makeBookOrbitAudioFilePath(77);
    const opdsAudio: Book = {
      hash: md5(opdsAudioPath),
      format: 'BOOKORBIT',
      filePath: opdsAudioPath,
      title: 'OPDS Audio',
      author: 'D',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
    };
    useLibraryStore.setState({ library: [downloaded, remoteStub, userDeleted, opdsAudio] });

    const { appService } = makeMockAppService();
    await removeBookOrbitLibraryBooks(appService, { detachDownloaded: false });
    const lib = useLibraryStore.getState().library;
    expect(lib.find((b) => b.hash === downloaded.hash)?.metadata?.bookOrbitSource).toBe(dlSrc);
    expect(lib.find((b) => b.hash === remoteStub.hash)?.deletedAt).not.toBeNull();
    expect(
      lib.find((b) => b.hash === userDeleted.hash)?.metadata?.bookOrbitSyncRemoved,
    ).toBeUndefined();
    expect(lib.find((b) => b.hash === opdsAudio.hash)?.deletedAt).toBeNull();

    await removeBookOrbitLibraryBooks(appService, { detachDownloaded: true });
    const libAfterDetach = useLibraryStore.getState().library;
    expect(
      libAfterDetach.find((b) => b.hash === userDeleted.hash)?.metadata?.bookOrbitSyncRemoved,
    ).toBe(true);
    expect(libAfterDetach.find((b) => b.hash === opdsAudio.hash)?.deletedAt).toBeNull();
  });
});

describe('cross-module BookOrbit integration', () => {
  beforeEach(() => {
    resetStores();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('pushStatsToBookOrbit resolves bookOrbitFileHash from library store', async () => {
    const stubHash = md5('bookorbit-ebook://42/101');
    useLibraryStore.setState({
      library: [
        {
          hash: stubHash,
          format: 'EPUB',
          title: 'Dune',
          author: 'Frank Herbert',
          createdAt: 1000,
          updatedAt: 1000,
          deletedAt: null,
          metadata: {
            title: 'Dune',
            author: 'Frank Herbert',
            language: 'en',
            bookOrbitSource: 'bookorbit-ebook://42/101',
            bookOrbitFileHash: 'real-partial-md5',
          },
        },
      ],
    });

    const uploadPageStats = vi.fn().mockResolvedValue(undefined);
    await pushStatsToBookOrbit(
      {
        getCursor: async () => 0,
        setCursor: async () => {},
        getEventsForPush: async () => ({
          events: [
            {
              bookMd5: stubHash,
              page: 10,
              startTime: 1_700_000_000,
              duration: 30,
              totalPages: 400,
            },
          ],
          books: [],
        }),
      },
      { uploadPageStats },
    );

    expect(uploadPageStats).toHaveBeenCalledWith([
      {
        hash: 'real-partial-md5',
        events: [{ page: 10, startTime: 1_700_000_000, durationSeconds: 30, totalPages: 400 }],
      },
    ]);
  });

  it('transformBookFromDB restores filePath for BOOKORBIT audiobooks from metadata.bookOrbitSource', () => {
    const audioPath = makeBookOrbitAudioFilePath(77);
    const book = transformBookFromDB({
      user_id: 'u1',
      book_hash: md5(audioPath),
      format: 'BOOKORBIT',
      title: 'Audio Book',
      author: 'Author',
      metadata: JSON.stringify({
        title: 'Audio Book',
        author: 'Author',
        language: '',
        bookOrbitSource: audioPath,
      }),
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      deleted_at: null,
      uploaded_at: null,
    });
    expect(book.filePath).toBe(audioPath);
  });
});

describe('Round 2 regression tests', () => {
  beforeEach(() => {
    resetStores();
    mockAutoPair.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cancelBookOrbitLibrarySync();
  });

  it('handles server-capped page size, missing total, and rejects malformed JSON responses', async () => {
    const pages: number[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), { status: 200 });
      }
      if (url.endsWith('/api/v1/libraries/1/books')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        pages.push(body.page);
        if (body.page === 0) {
          // Server caps page size to 1 without returning `total`
          return new Response(JSON.stringify({ items: [makeCard({ id: 1 })], page: 0, size: 1 }), {
            status: 200,
          });
        }
        if (body.page === 1) {
          return new Response(JSON.stringify({ items: [makeCard({ id: 2 })], page: 1, size: 1 }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ items: [], page: body.page, size: 1 }), {
          status: 200,
        });
      }
      if (url.endsWith('/api/v1/libraries')) {
        return new Response(JSON.stringify({ status: 'maintenance' }), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    });

    const client = new BookOrbitClient(
      {
        serverUrl: 'https://bookorbit.example.com',
        username: 'alice',
        password: 'secret',
        allowSelfSignedCert: false,
      },
      { onTokensUpdated: () => {} },
    );

    const books = await client.getLibraryBooks(1, 100);
    expect(pages).toEqual([0, 1, 2]);
    expect(books.map((b) => b.id)).toEqual([1, 2]);
    await expect(client.getLibraries()).rejects.toThrow('Unexpected response shape');
  });

  it('keeps deduplicated local book linked on re-sync without resurrecting tombstoned stub', async () => {
    const epubBytes = await makeValidEpubBytes('t2');
    const realPartialMd5 = computePartialMd5(epubBytes);
    const stubSrc = makeBookOrbitEbookSource(42, 101);
    const existingLocal: Book = {
      hash: realPartialMd5,
      format: 'EPUB',
      title: 'Dune',
      author: 'Frank Herbert',
      downloadedAt: 900,
      createdAt: 900,
      updatedAt: 900,
      deletedAt: null,
      coverDownloadedAt: 900,
    };
    const stub: Book = {
      hash: md5(stubSrc),
      format: 'EPUB',
      title: 'Dune',
      author: 'Frank Herbert',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      coverDownloadedAt: 1000,
      metadata: {
        title: 'Dune',
        author: 'Frank Herbert',
        language: 'en',
        bookOrbitSource: stubSrc,
      },
    };

    useLibraryStore.setState({ library: [existingLocal, stub], libraryLoaded: true });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), { status: 200 });
      }
      return new Response(epubBytes, {
        status: 200,
        headers: { 'Content-Type': 'application/epub+zip' },
      });
    });

    const { appService } = makeMockAppService();
    const dedup = await downloadBookOrbitEbook(appService, stub);
    expect(dedup.ok).toBe(true);
    expect(dedup.deduplicated).toBe(true);

    // Re-sync after dedup: existingLocal must stay linked, and tombstoned stub must NOT resurrect.
    const libAfterDedup = useLibraryStore.getState().library;
    const res = reconcileBookOrbitBooks({
      cards: [makeCard()],
      existingLibrary: libAfterDedup,
      now: 2000,
    });
    expect(res.detachedBooks).toHaveLength(0);
    expect(res.upserts.some((b) => b.hash === stub.hash)).toBe(false);
  });

  it('writes downloaded bytes when deduplicating into an undownloaded cloud-only row and cleans up write errors', async () => {
    const epubBytes = await makeValidEpubBytes('t3');
    const realPartialMd5 = computePartialMd5(epubBytes);
    const stubSrc = makeBookOrbitEbookSource(42, 101);
    const cloudOnlyLocal: Book = {
      hash: realPartialMd5,
      format: 'EPUB',
      title: 'Dune',
      author: 'Frank Herbert',
      uploadedAt: 500,
      downloadedAt: null,
      createdAt: 500,
      updatedAt: 500,
      deletedAt: null,
      coverDownloadedAt: 500,
    };
    const stub: Book = {
      hash: md5(stubSrc),
      format: 'EPUB',
      title: 'Dune',
      author: 'Frank Herbert',
      hasNarration: true,
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      coverDownloadedAt: 1000,
      metadata: {
        title: 'Dune',
        author: 'Frank Herbert',
        language: 'en',
        bookOrbitSource: stubSrc,
        bookOrbitHasAudio: true,
      },
    };
    useLibraryStore.setState({ library: [cloudOnlyLocal, stub], libraryLoaded: true });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), { status: 200 });
      }
      return new Response(epubBytes, {
        status: 200,
        headers: { 'Content-Type': 'application/epub+zip' },
      });
    });

    const { appService, writtenFiles, deletedFiles } = makeMockAppService();
    (appService as unknown as { isBookAvailable: () => Promise<boolean> }).isBookAvailable = vi
      .fn()
      .mockResolvedValue(false);

    const res = await downloadBookOrbitEbook(appService, stub);
    expect(res.ok).toBe(true);
    expect(res.deduplicated).toBe(true);
    expect(res.book?.downloadedAt).toBeTypeOf('number');
    expect(writtenFiles.size).toBe(1);
    expect(mockAutoPair).toHaveBeenCalledTimes(1);

    // Also verify writeFile error cleans up partial file via deleteFile
    useLibraryStore.setState({ library: [stub], libraryLoaded: true });
    (appService.writeFile as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('Disk full'),
    );
    await expect(downloadBookOrbitEbook(appService, stub)).rejects.toThrow('Disk full');
    expect(deletedFiles.length).toBe(1);
  });

  it('removeBookOrbitLibraryBooks({ detachDownloaded: true }) strips BookOrbit provenance on Disconnect', async () => {
    const dlSrc = makeBookOrbitEbookSource(1, 10);
    const downloaded: Book = {
      hash: md5(dlSrc),
      format: 'EPUB',
      title: 'Downloaded',
      author: 'A',
      downloadedAt: 1000,
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: {
        title: 'Downloaded',
        author: 'A',
        language: '',
        bookOrbitSource: dlSrc,
        bookOrbitHasAudio: true,
      },
    };
    useLibraryStore.setState({ library: [downloaded], libraryLoaded: true });
    const { appService } = makeMockAppService();
    await removeBookOrbitLibraryBooks(appService, { detachDownloaded: true });
    const detached = useLibraryStore.getState().library[0]!;
    expect(detached.metadata?.bookOrbitSource).toBeUndefined();
    expect(detached.metadata?.bookOrbitHasAudio).toBeUndefined();
  });
});

describe('Round 3 regression and end-to-end tests', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAutoPair.mockClear();
    resetStores({ libraryIds: [1] });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cancelBookOrbitLibrarySync();
  });

  it('syncBookOrbitLibrary executes full end-to-end sync, cover download, store/disk persist, autoPair, and timestamp update', async () => {
    const existingSrc = makeBookOrbitEbookSource(99, 990);
    const existingDownloaded: Book = {
      hash: md5(existingSrc),
      format: 'EPUB',
      title: 'Already Downloaded',
      author: 'Author',
      downloadedAt: 1000,
      coverDownloadedAt: 1000,
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: {
        title: 'Already Downloaded',
        author: 'Author',
        language: 'en',
        bookOrbitSource: existingSrc,
        bookOrbitHasAudio: false,
        bookOrbitCoverVersion: 'v1',
      },
    };
    useLibraryStore.setState({ library: [existingDownloaded], libraryLoaded: true });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), { status: 200 });
      }
      if (url.endsWith('/api/v1/libraries')) {
        return new Response(JSON.stringify([{ id: 1, name: 'Main' }]), { status: 200 });
      }
      if (url.endsWith('/api/v1/libraries/1/books')) {
        return new Response(
          JSON.stringify({
            items: [
              makeCard({ id: 42, title: 'New Synced' }),
              makeCard({
                id: 99,
                title: 'Already Downloaded',
                coverVersion: 'v2',
                files: [
                  { id: 990, format: 'epub', role: 'primary' },
                  { id: 991, format: 'm4b', role: 'content' },
                ],
              }),
            ],
            total: 2,
            page: 0,
            size: 100,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/books/42/cover')) {
        return new Response(
          new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]),
          {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          },
        );
      }
      if (url.endsWith('/api/v1/books/99/cover')) {
        // Simulate cover failure on 99 so bookOrbitCoverVersion stays 'v1'
        return new Response('Server Error', { status: 500 });
      }
      return new Response('Not Found', { status: 404 });
    });

    const { appService, writtenFiles } = makeMockAppService();
    const count = await syncBookOrbitLibrary(appService);

    expect(count).toBe(2);
    const lib = useLibraryStore.getState().library;
    const synced42 = lib.find((b) => b.title === 'New Synced');
    const updated99 = lib.find((b) => b.hash === existingDownloaded.hash);
    expect(synced42).toBeDefined();
    expect(synced42?.coverDownloadedAt).toBeTypeOf('number');
    expect(synced42?.coverImageUrl).toContain('.png');
    expect(writtenFiles.size).toBe(1);
    expect(updated99?.metadata?.bookOrbitCoverVersion).toBe('v1');
    expect(updated99?.metadata?.bookOrbitAutoPairPending).toBeUndefined();
    expect(appService.saveLibraryBooks).toHaveBeenCalledTimes(2);
    expect(appService.saveSettings).toHaveBeenCalledTimes(1);
    expect(useSettingsStore.getState().settings.bookorbit.lastLibrarySyncAt).toBeTypeOf('number');
    expect(mockAutoPair).toHaveBeenCalledTimes(1);
  });

  it('reconcileBookOrbitBooks rejects older server readingStatus (LWW) and respects rankExisting across maps', () => {
    const newerLocal = {
      hash: md5(makeBookOrbitEbookSource(42, 101)),
      format: 'EPUB' as const,
      title: 'Local',
      author: 'A',
      readingStatus: 'abandoned' as const,
      readingStatusUpdatedAt: 5000,
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: {
        title: 'Local',
        author: 'A',
        language: 'en',
        bookOrbitSource: makeBookOrbitEbookSource(42, 101),
      },
    };
    const syncRemovedStub: Book = {
      hash: md5(makeBookOrbitEbookSource(42, 202)),
      format: 'EPUB',
      title: 'Old Sync Removed',
      author: 'A',
      createdAt: 500,
      updatedAt: 500,
      deletedAt: 900,
      metadata: {
        title: 'Old Sync Removed',
        author: 'A',
        language: 'en',
        bookOrbitSource: makeBookOrbitEbookSource(42, 202),
        bookOrbitSyncRemoved: true,
      },
    };
    const res = reconcileBookOrbitBooks({
      cards: [
        makeCard({
          id: 42,
          files: [{ id: 202, format: 'epub', role: 'primary' }],
          readStatus: { status: 'read', updatedAt: new Date(2000).toISOString() },
        }),
      ],
      existingLibrary: [syncRemovedStub, newerLocal],
      now: 6000,
    });
    expect(res.upserts[0]?.hash).toBe(newerLocal.hash);
    expect(res.upserts[0]?.readingStatus).toBe('abandoned');
  });

  it('does not resurrect user-deleted audio-only BookOrbit book when ebook is added', () => {
    const audioPath = makeBookOrbitAudioFilePath(77);
    const deletedAudio: Book = {
      hash: md5(audioPath),
      format: 'BOOKORBIT',
      title: 'Deleted Audio',
      author: 'A',
      filePath: audioPath,
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: 2000,
      metadata: {
        title: 'Deleted Audio',
        author: 'A',
        language: '',
        bookOrbitSource: audioPath,
      },
    };
    const res = reconcileBookOrbitBooks({
      cards: [
        makeCard({
          id: 77,
          files: [
            { id: 707, format: 'epub', role: 'primary' },
            { id: 708, format: 'm4b', role: 'content' },
          ],
        }),
      ],
      existingLibrary: [deletedAudio],
      now: 3000,
    });
    expect(res.upserts).toHaveLength(0);
  });

  it('resolveBookOrbitTargetHash resolves normal and already-tombstoned deduplicated stubs', () => {
    const src = makeBookOrbitEbookSource(42, 101);
    const stubHash = md5(src);
    const tombstonedStub: Book = {
      hash: stubHash,
      format: 'EPUB',
      title: 'Stub',
      author: 'A',
      createdAt: 1000,
      updatedAt: 2000,
      deletedAt: 2000,
      metadata: { title: 'Stub', author: 'A', language: '', bookOrbitSyncRemoved: true },
    };
    const mergedLocal: Book = {
      hash: 'local-merged-hash',
      format: 'EPUB',
      title: 'Merged',
      author: 'A',
      downloadedAt: 1500,
      createdAt: 1000,
      updatedAt: 2000,
      deletedAt: null,
      metadata: { title: 'Merged', author: 'A', language: '', bookOrbitSource: src },
    };
    useLibraryStore.setState({ library: [tombstonedStub, mergedLocal], libraryLoaded: true });

    expect(resolveBookOrbitTargetHash(tombstonedStub)).toBe('local-merged-hash');
    expect(resolveBookOrbitTargetHash(mergedLocal)).toBe('local-merged-hash');
  });

  it('downloadBookOrbitEbook coalesces concurrent calls, downloads missing cover, and cleans up on post-write delete', async () => {
    const epubBytes = await makeValidEpubBytes('t4');
    const src = makeBookOrbitEbookSource(42, 101);
    const stub: Book = {
      hash: md5(src),
      format: 'EPUB',
      title: 'Coalesced',
      author: 'A',
      downloadedAt: null,
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: { title: 'Coalesced', author: 'A', language: 'en', bookOrbitSource: src },
    };
    useLibraryStore.setState({ library: [stub], libraryLoaded: true });

    let fileFetchCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), { status: 200 });
      }
      if (url.endsWith('/api/v1/books/files/101/download')) {
        fileFetchCount += 1;
        return new Response(epubBytes, { status: 200 });
      }
      if (url.endsWith('/api/v1/books/42/cover')) {
        return new Response(
          new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]),
          {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          },
        );
      }
      return new Response('Not Found', { status: 404 });
    });

    const { appService, writtenFiles } = makeMockAppService();
    const p1 = downloadBookOrbitEbook(appService, stub);
    const p2 = downloadBookOrbitEbook(appService, stub);
    expect(p1).toBe(p2);
    const r1 = await p1;
    expect(r1.ok).toBe(true);
    expect(fileFetchCount).toBe(1);
    expect(r1.book?.coverDownloadedAt).toBeTypeOf('number');
    expect(writtenFiles.size).toBe(2); // ebook + cover

    // Now simulate deletion during cover download -> cleans up both ebook & cover
    const stub2: Book = {
      ...stub,
      hash: md5(makeBookOrbitEbookSource(43, 102)),
      metadata: { ...stub.metadata!, bookOrbitSource: makeBookOrbitEbookSource(43, 102) },
    };
    useLibraryStore.setState({ library: [stub2], libraryLoaded: true });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), { status: 200 });
      }
      if (url.endsWith('/api/v1/books/files/102/download')) {
        return new Response(epubBytes, { status: 200 });
      }
      if (url.endsWith('/api/v1/books/43/cover')) {
        useLibraryStore.setState({
          library: [{ ...stub2, deletedAt: 9999 }],
          libraryLoaded: true,
        });
        return new Response(
          new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]),
          {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          },
        );
      }
      return new Response('Not Found', { status: 404 });
    });
    const { appService: appService2, deletedFiles } = makeMockAppService();
    const r2 = await downloadBookOrbitEbook(appService2, stub2);
    expect(r2.ok).toBe(false);
    expect(deletedFiles.length).toBe(2);
  });

  it('BookOrbitClient guards invalid JSON, case-insensitive customHeaders, NaN pageSize, and invalid bookId', async () => {
    const capturedHeaders: Headers[] = [];
    const requestedSizes: number[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'real-tok' }), { status: 200 });
      }
      if (url.endsWith('/api/v1/libraries')) {
        capturedHeaders.push(new Headers(init?.headers));
        return new Response('<html>bad</html>', { status: 200 });
      }
      if (url.endsWith('/api/v1/libraries/1/books')) {
        const body = JSON.parse(String(init?.body)) as { size: number };
        requestedSizes.push(body.size);
        return new Response(JSON.stringify({ items: [], total: 0, page: 0, size: body.size }), {
          status: 200,
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    const client = new BookOrbitClient(
      {
        serverUrl: 'https://bookorbit.example.com',
        username: 'alice',
        password: 'secret',
        accessToken: 'real-tok',
        allowSelfSignedCert: false,
        customHeaders: { authorization: 'Basic spoofed' },
      },
      { onTokensUpdated: () => {} },
    );

    await expect(client.getManifest(Number.NaN)).rejects.toThrow('Invalid BookOrbit bookId');
    await expect(client.getPlaybackState(0)).rejects.toThrow('Invalid BookOrbit bookId');
    await expect(client.putPlaybackState(-1, {} as never)).rejects.toThrow(
      'Invalid BookOrbit bookId',
    );
    await expect(client.getLibraries()).rejects.toThrow('returned invalid JSON');
    expect(capturedHeaders[0]?.get('authorization')).toBe('Bearer real-tok');

    await client.getLibraryBooks(1, Number.NaN);
    expect(requestedSizes[0]).toBe(100);
  });

  it('reconcileBookOrbitBooks & syncBookOrbitLibrary detach downloaded ebooks that disappear from server', async () => {
    const srcStr = makeBookOrbitEbookSource(42, 101);
    const downloadedBook: Book = {
      hash: md5(srcStr),
      format: 'EPUB',
      title: 'Downloaded BookOrbit',
      author: 'A',
      downloadedAt: 1000,
      coverDownloadedAt: 1000,
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: {
        title: 'Downloaded BookOrbit',
        author: 'A',
        language: 'en',
        bookOrbitSource: srcStr,
        bookOrbitHasAudio: true,
        bookOrbitCoverVersion: 'v1',
        bookOrbitSyncRemoved: true,
      },
    };
    const reconciled = reconcileBookOrbitBooks({
      cards: [],
      existingLibrary: [downloadedBook],
      now: 5000,
    });
    expect(reconciled.tombstoneHashes).toHaveLength(0);
    expect(reconciled.detachedBooks).toHaveLength(1);
    expect(reconciled.detachedBooks[0]?.deletedAt).toBeNull();
    expect(reconciled.detachedBooks[0]?.metadata?.bookOrbitSource).toBeUndefined();
    expect(reconciled.detachedBooks[0]?.metadata?.bookOrbitHasAudio).toBeUndefined();
    expect(reconciled.detachedBooks[0]?.metadata?.bookOrbitCoverVersion).toBeUndefined();
    expect(reconciled.detachedBooks[0]?.metadata?.bookOrbitSyncRemoved).toBeUndefined();

    useLibraryStore.setState({ library: [downloadedBook], libraryLoaded: true });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), { status: 200 });
      }
      if (url.endsWith('/api/v1/libraries')) {
        return new Response(JSON.stringify([{ id: 1, name: 'Main' }]), { status: 200 });
      }
      if (url.endsWith('/api/v1/libraries/1/books')) {
        return new Response(JSON.stringify({ items: [], total: 0, page: 0, size: 100 }), {
          status: 200,
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    const { appService } = makeMockAppService();
    const count = await syncBookOrbitLibrary(appService);
    expect(count).toBe(0);
    const updated = useLibraryStore.getState().library.find((b) => b.hash === downloadedBook.hash);
    expect(updated?.deletedAt).toBeNull();
    expect(updated?.metadata?.bookOrbitSource).toBeUndefined();
    expect(appService.saveLibraryBooks).toHaveBeenCalledTimes(1);
  });

  it('rejects SVG/oversized/0-byte/unknown-magic covers, cleans up on getCoverImageUrl throw, and handles coverUpdatedExisting', async () => {
    const srcStr = makeBookOrbitEbookSource(42, 101);
    const existingNoCover: Book = {
      hash: md5(srcStr),
      format: 'EPUB',
      title: 'Cover Target',
      author: 'A',
      primaryLanguage: 'en',
      pageCount: 412,
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: {
        title: 'Cover Target',
        author: 'A',
        language: 'en',
        bookOrbitSource: srcStr,
        bookOrbitCoverVersion: 'v1',
      },
    };
    const { appService, writtenFiles, deletedFiles } = makeMockAppService();

    // 1) SVG content-type rejected
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('<svg></svg>', { status: 200, headers: { 'Content-Type': 'image/svg+xml' } }),
    );
    const client = new BookOrbitClient(
      {
        serverUrl: 'https://bookorbit.example.com',
        username: 'alice',
        password: 'secret',
        accessToken: 'tok',
        allowSelfSignedCert: false,
      },
      { onTokensUpdated: () => {} },
    );
    expect(await downloadBookOrbitCover(client, appService, existingNoCover, 42)).toBeNull();

    // 2) Unknown magic bytes (>= 12 bytes) with omitted content-type rejected
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(new Uint8Array(16), { status: 200 }),
    );
    expect(await downloadBookOrbitCover(client, appService, existingNoCover, 42)).toBeNull();

    // 3) 0-byte response rejected
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(new Uint8Array([]), { status: 200, headers: { 'Content-Type': 'image/png' } }),
    );
    expect(await downloadBookOrbitCover(client, appService, existingNoCover, 42)).toBeNull();

    // 4) Oversized Content-Length rejected
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]), {
        status: 200,
        headers: { 'Content-Type': 'image/png', 'Content-Length': String(25 * 1024 * 1024) },
      }),
    );
    expect(await downloadBookOrbitCover(client, appService, existingNoCover, 42)).toBeNull();

    // 5) getCoverImageUrl throws -> deletes orphaned cover written to disk
    vi.mocked(appService.generateCoverImageUrl).mockRejectedValueOnce(new Error('url failed'));
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]), {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      }),
    );
    expect(await downloadBookOrbitCover(client, appService, existingNoCover, 42)).toBeNull();
    expect(deletedFiles.length).toBe(1);
    expect(writtenFiles.size).toBe(0);

    // 6) coverUpdatedExisting path: rowChanged === false, needsCover === true
    const reconciledCoverOnly = reconcileBookOrbitBooks({
      cards: [
        makeCard({
          id: 42,
          title: 'Cover Target',
          authors: ['A'],
          coverVersion: 'v1',
          files: [{ id: 101, format: 'epub', role: 'primary' }],
        }),
      ],
      existingLibrary: [existingNoCover],
      now: 5000,
    });
    expect(reconciledCoverOnly.upserts).toHaveLength(0);
    expect(reconciledCoverOnly.coverUpdatedExisting).toHaveLength(1);

    useLibraryStore.setState({ library: [existingNoCover], libraryLoaded: true });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), { status: 200 });
      }
      if (url.endsWith('/api/v1/libraries')) {
        return new Response(JSON.stringify([{ id: 1, name: 'Main' }]), { status: 200 });
      }
      if (url.endsWith('/api/v1/libraries/1/books')) {
        return new Response(
          JSON.stringify({
            items: [
              makeCard({
                id: 42,
                title: 'Cover Target',
                authors: ['A'],
                coverVersion: 'v1',
                files: [{ id: 101, format: 'epub', role: 'primary' }],
              }),
            ],
            total: 1,
            page: 0,
            size: 100,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/books/42/cover')) {
        return new Response(
          new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]),
          {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          },
        );
      }
      return new Response('Not Found', { status: 404 });
    });
    await syncBookOrbitLibrary(appService);
    const updated = useLibraryStore.getState().library.find((b) => b.hash === existingNoCover.hash);
    expect(updated?.coverDownloadedAt).toBeTypeOf('number');
    expect(updated?.coverImageUrl).toContain('.png');
  });

  it('removeBookOrbitLibraryBooks falls back to loadLibraryBooks when libraryLoaded is false', async () => {
    const srcStr = makeBookOrbitEbookSource(42, 101);
    const diskStub: Book = {
      hash: md5(srcStr),
      format: 'EPUB',
      title: 'Pre-Hydration Stub',
      author: 'A',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: {
        title: 'Pre-Hydration Stub',
        author: 'A',
        language: 'en',
        bookOrbitSource: srcStr,
      },
    };
    useLibraryStore.setState({
      library: [],
      libraryLoaded: false,
    });
    const setLibrarySpy = vi.spyOn(useLibraryStore.getState(), 'setLibrary');
    const { appService, savedLibraries } = makeMockAppService();
    vi.mocked(appService.loadLibraryBooks).mockResolvedValueOnce([diskStub]);

    await removeBookOrbitLibraryBooks(appService, { detachDownloaded: false });
    expect(appService.loadLibraryBooks).toHaveBeenCalledTimes(1);
    expect(setLibrarySpy).not.toHaveBeenCalled();
    expect(savedLibraries).toHaveLength(1);
    expect(savedLibraries[0]?.[0]?.deletedAt).toBeTypeOf('number');
    expect(savedLibraries[0]?.[0]?.metadata?.bookOrbitSyncRemoved).toBe(true);
  });

  it('does not resurrect a user-deleted ebook tombstone when book transitions to audio-only', () => {
    const srcStr = makeBookOrbitEbookSource(77, 501);
    const deletedEbook: Book = {
      hash: md5(srcStr),
      format: 'EPUB',
      title: 'Deleted Ebook',
      author: 'Author',
      createdAt: 1000,
      updatedAt: 2000,
      deletedAt: 2000,
      metadata: {
        title: 'Deleted Ebook',
        author: 'Author',
        language: 'en',
        bookOrbitSource: srcStr,
      },
    };
    const audioOnlyCard = makeCard({
      id: 77,
      title: 'Deleted Ebook',
      files: [{ id: 601, format: 'M4B', role: 'primary', durationSeconds: 3600 }],
    });
    const res = reconcileBookOrbitBooks({
      cards: [audioOnlyCard],
      existingLibrary: [deletedEbook],
      now: 3000,
    });
    expect(res.upserts).toEqual([]);
    expect(res.tombstoneHashes).toEqual([]);
  });

  it('does not deduplicate into a local book already bound to another BookOrbit ebook', async () => {
    const bytes = await makeValidEpubBytes('t5');
    const fileHash = computePartialMd5(bytes);
    const existingBound: Book = {
      hash: fileHash,
      format: 'EPUB',
      title: 'Book 100',
      author: 'Author',
      downloadedAt: 1000,
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: {
        title: 'Book 100',
        author: 'Author',
        language: 'en',
        bookOrbitSource: makeBookOrbitEbookSource(100, 1),
      },
    };
    const stub200Src = makeBookOrbitEbookSource(200, 2);
    const stub200: Book = {
      hash: md5(stub200Src),
      format: 'EPUB',
      title: 'Book 200',
      author: 'Author',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: {
        title: 'Book 200',
        author: 'Author',
        language: 'en',
        bookOrbitSource: stub200Src,
      },
    };
    useLibraryStore.setState({ library: [existingBound, stub200], libraryLoaded: true });
    const { appService } = makeMockAppService();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), { status: 200 });
      }
      if (url.endsWith('/api/v1/books/files/2/download')) {
        return new Response(bytes, {
          status: 200,
          headers: { 'Content-Type': 'application/epub+zip' },
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    const result = await downloadBookOrbitEbook(appService, stub200);
    expect(result.ok).toBe(true);
    expect(result.deduplicated).toBeUndefined();
    const lib = useLibraryStore.getState().library;
    expect(lib.find((b) => b.hash === fileHash)?.metadata?.bookOrbitSource).toBe(
      makeBookOrbitEbookSource(100, 1),
    );
    expect(lib.find((b) => b.hash === stub200.hash)?.downloadedAt).toBeTypeOf('number');
  });

  it('aborts downloadBookOrbitEbook if bookOrbitSource changes concurrently mid-download', async () => {
    const bytes = await makeValidEpubBytes('t6');
    const origSrc = makeBookOrbitEbookSource(88, 10);
    const stub: Book = {
      hash: md5(origSrc),
      format: 'PDF',
      title: 'Changing Format',
      author: 'Author',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: {
        title: 'Changing Format',
        author: 'Author',
        language: 'en',
        bookOrbitSource: origSrc,
      },
    };
    useLibraryStore.setState({ library: [stub], libraryLoaded: true });
    const { appService } = makeMockAppService();
    let downloadCalled = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), { status: 200 });
      }
      if (url.endsWith('/api/v1/books/files/10/download')) {
        downloadCalled = true;
        useLibraryStore.setState({
          library: [
            {
              ...stub,
              format: 'EPUB',
              metadata: {
                ...stub.metadata!,
                bookOrbitSource: makeBookOrbitEbookSource(88, 11),
              },
            },
          ],
        });
        return new Response(bytes, {
          status: 200,
          headers: { 'Content-Type': 'application/pdf' },
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    const result = await downloadBookOrbitEbook(appService, stub);
    expect(downloadCalled).toBe(true);
    expect(result.ok).toBe(false);
    expect(appService.writeFile).not.toHaveBeenCalled();
  });

  it('rejects spoofed image/png Content-Type with SVG payload', async () => {
    const client = new BookOrbitClient(
      {
        serverUrl: 'https://bookorbit.example.com',
        username: 'alice',
        password: 'secret',
        allowSelfSignedCert: false,
      },
      { onTokensUpdated: () => {} },
    );
    const { appService } = makeMockAppService();
    const book: Book = {
      hash: 'cover-spoof-hash',
      format: 'EPUB',
      title: 'Spoof',
      author: 'A',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), { status: 200 });
      }
      return new Response(
        '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
        {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        },
      );
    });
    expect(await downloadBookOrbitCover(client, appService, book, 42)).toBeNull();
    expect(appService.writeFile).not.toHaveBeenCalled();
  });

  it('does not resurrect user-deleted book on round-trip format transition', () => {
    const audioPath = makeBookOrbitAudioFilePath(91);
    const ebookSrc = makeBookOrbitEbookSource(91, 701);
    const retiredAudio: Book = {
      hash: md5(audioPath),
      format: 'BOOKORBIT',
      filePath: audioPath,
      title: 'Round Trip',
      author: 'A',
      createdAt: 1000,
      updatedAt: 2000,
      deletedAt: 2000,
      metadata: {
        title: 'Round Trip',
        author: 'A',
        language: 'en',
        bookOrbitSource: audioPath,
        bookOrbitSyncRemoved: true,
      },
    };
    const userDeletedEbook: Book = {
      hash: md5(ebookSrc),
      format: 'EPUB',
      title: 'Round Trip',
      author: 'A',
      createdAt: 2000,
      updatedAt: 3000,
      deletedAt: 3000,
      metadata: {
        title: 'Round Trip',
        author: 'A',
        language: 'en',
        bookOrbitSource: ebookSrc,
      },
    };
    const audioOnlyCard = makeCard({
      id: 91,
      title: 'Round Trip',
      files: [{ id: 801, format: 'M4B', role: 'primary', durationSeconds: 1800 }],
    });
    const res = reconcileBookOrbitBooks({
      cards: [audioOnlyCard],
      existingLibrary: [retiredAudio, userDeletedEbook],
      now: 4000,
    });
    expect(res.upserts).toEqual([]);
    expect(res.tombstoneHashes).toEqual([]);
  });

  it('enforces streaming size limit without Content-Length and assembles multi-chunk streams with onProgress', async () => {
    const client = new BookOrbitClient(
      {
        serverUrl: 'https://bookorbit.example.com',
        username: 'alice',
        password: 'secret',
        allowSelfSignedCert: false,
      },
      { onTokensUpdated: () => {} },
    );
    const { appService } = makeMockAppService();
    const book: Book = {
      hash: 'stream-cover-hash',
      format: 'EPUB',
      title: 'Stream Cover',
      author: 'A',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
    };
    let emitted = 0;
    let cancelled = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), { status: 200 });
      }
      const firstChunk = new Uint8Array(2 * 1024 * 1024);
      firstChunk.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
      const nextChunk = new Uint8Array(2 * 1024 * 1024);
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (emitted < 10) {
            emitted += 1;
            controller.enqueue(emitted === 1 ? firstChunk : nextChunk);
          } else {
            controller.close();
          }
        },
        cancel() {
          cancelled = true;
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    });
    expect(await downloadBookOrbitCover(client, appService, book, 42)).toBeNull();
    expect(cancelled).toBe(true);
    expect(emitted).toBeLessThan(10);
    expect(appService.writeFile).not.toHaveBeenCalled();

    // Multi-chunk EPUB stream with onProgress
    const combined = await makeValidEpubBytes('chunked');
    const mid = Math.floor(combined.byteLength / 2);
    const part1 = combined.subarray(0, mid);
    const part2 = combined.subarray(mid);
    const srcStr = makeBookOrbitEbookSource(55, 550);
    const stub: Book = {
      hash: md5(srcStr),
      format: 'EPUB',
      title: 'Chunked Book',
      author: 'A',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      coverDownloadedAt: 1000,
      metadata: { title: 'Chunked Book', author: 'A', language: 'en', bookOrbitSource: srcStr },
    };
    useLibraryStore.setState({ library: [stub], libraryLoaded: true });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), { status: 200 });
      }
      if (url.endsWith('/api/v1/books/files/550/download')) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(part1);
            controller.enqueue(part2);
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {
            'Content-Type': 'application/epub+zip',
            'Content-Length': String(combined.byteLength),
          },
        });
      }
      return new Response('Not Found', { status: 404 });
    });
    const progressEvents: Array<{ progress: number; total: number }> = [];
    const dl = await downloadBookOrbitEbook(appService, stub, (p) => progressEvents.push(p));
    expect(dl.ok).toBe(true);
    expect(dl.book?.metadata?.bookOrbitFileHash).toBe(computePartialMd5(combined));
    expect(progressEvents.length).toBeGreaterThanOrEqual(2);
    expect(progressEvents.at(-1)).toEqual(
      expect.objectContaining({
        progress: combined.byteLength,
        total: combined.byteLength,
      }),
    );
  });

  it('preserves downloaded PDF source and does not stamp narration when server adds EPUB + audio', () => {
    const pdfSrc = makeBookOrbitEbookSource(42, 100);
    const downloadedPdf: Book = {
      hash: md5(pdfSrc),
      format: 'PDF',
      title: 'Dune',
      author: 'Frank Herbert',
      downloadedAt: 1000,
      coverDownloadedAt: 1000,
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: {
        title: 'Dune',
        author: 'Frank Herbert',
        language: 'en',
        bookOrbitSource: pdfSrc,
        bookOrbitCoverVersion: 'v1',
      },
    };
    const card = makeCard({
      id: 42,
      coverVersion: 'v1',
      files: [
        { id: 100, format: 'pdf', role: 'primary' },
        { id: 200, format: 'epub', role: 'secondary' },
        { id: 201, format: 'm4b', role: 'secondary', durationSeconds: 3600 },
      ],
    });
    const res = reconcileBookOrbitBooks({
      cards: [card],
      existingLibrary: [downloadedPdf],
      now: 2000,
    });
    const row = res.upserts[0] ?? downloadedPdf;
    expect(row.format).toBe('PDF');
    expect(row.metadata?.bookOrbitSource).toBe(pdfSrc);
    expect(row.metadata?.bookOrbitHasAudio).toBeFalsy();
    expect(row.hasNarration).toBeFalsy();
  });

  it('does not mark a PDF card with mediaOverlay as hasNarration', () => {
    const card = makeCard({
      id: 77,
      files: [{ id: 770, format: 'pdf', role: 'primary', mediaOverlay: { available: true } }],
    });
    const res = reconcileBookOrbitBooks({
      cards: [card],
      existingLibrary: [],
      now: 2000,
    });
    expect(res.upserts).toHaveLength(1);
    expect(res.upserts[0]!.format).toBe('PDF');
    expect(res.upserts[0]!.hasNarration).toBeUndefined();
  });

  it('resolves tombstoned deduplicated stub via bookOrbitMergedHash even if fileId changed', async () => {
    const oldSrc = makeBookOrbitEbookSource(88, 100);
    const newSrc = makeBookOrbitEbookSource(88, 200);
    const stubHash = md5(oldSrc);
    const payloadBytes = await makeValidEpubBytes('merged');
    const localHash = computePartialMd5(payloadBytes);
    const localBook: Book = {
      hash: localHash,
      format: 'EPUB',
      title: 'Local Copy',
      author: 'A',
      createdAt: 1000,
      updatedAt: 1000,
      downloadedAt: 1000,
      deletedAt: null,
      metadata: { title: 'Local Copy', author: 'A', language: 'en' },
    };
    const stub: Book = {
      hash: stubHash,
      format: 'EPUB',
      title: 'Local Copy',
      author: 'A',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: {
        title: 'Local Copy',
        author: 'A',
        language: 'en',
        bookOrbitSource: newSrc,
      },
    };
    useLibraryStore.setState({ library: [localBook, stub], libraryLoaded: true });

    const appService = {
      isBookAvailable: vi.fn().mockResolvedValue(true),
      writeFile: vi.fn(),
      deleteFile: vi.fn(),
      saveLibraryBooks: vi.fn().mockResolvedValue(undefined),
    } as unknown as AppService;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), { status: 200 });
      }
      return new Response(payloadBytes, { status: 200 });
    });

    const dlRes = await downloadBookOrbitEbook(appService, stub);
    expect(dlRes.ok).toBe(true);
    expect(dlRes.deduplicated).toBe(true);

    const tombstonedStub = useLibraryStore.getState().library.find((b) => b.hash === stubHash)!;
    expect(tombstonedStub.deletedAt).not.toBeNull();
    expect(tombstonedStub.metadata?.bookOrbitMergedHash).toBe(localHash);
    expect(resolveBookOrbitTargetHash(tombstonedStub)).toBe(localHash);
  });

  it('re-attaches live merged book instead of resurrecting retired stub when card returns', () => {
    const src = makeBookOrbitEbookSource(91, 910);
    const stubHash = md5(src);
    const mergedLocal: Book = {
      hash: 'local-merged-91',
      format: 'EPUB',
      title: 'Merged Local',
      author: 'A',
      downloadedAt: 1000,
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: { title: 'Merged Local', author: 'A', language: 'en' },
    };
    const retiredStub: Book = {
      hash: stubHash,
      format: 'EPUB',
      title: 'Merged Local',
      author: 'A',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: 1500,
      metadata: {
        title: 'Merged Local',
        author: 'A',
        language: 'en',
        bookOrbitSyncRemoved: true,
        bookOrbitMergedHash: 'local-merged-91',
      },
    };
    const card = makeCard({
      id: 91,
      files: [{ id: 910, format: 'epub', role: 'primary' }],
    });
    const res = reconcileBookOrbitBooks({
      cards: [card],
      existingLibrary: [mergedLocal, retiredStub],
      now: 2000,
    });
    expect(res.upserts.some((b) => b.hash === stubHash)).toBe(false);
    const attached = res.upserts.find((b) => b.hash === 'local-merged-91');
    expect(attached).toBeDefined();
    expect(attached?.metadata?.bookOrbitSource).toBe(src);
  });

  it('rejects HTML/JSON error payload on ebook download even with application/octet-stream', async () => {
    const src = makeBookOrbitEbookSource(92, 920);
    const stub: Book = {
      hash: md5(src),
      format: 'EPUB',
      title: 'Captive Portal',
      author: 'A',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: { title: 'Captive Portal', author: 'A', language: 'en', bookOrbitSource: src },
    };
    useLibraryStore.setState({ library: [stub], libraryLoaded: true });
    const appService = {
      isBookAvailable: vi.fn().mockResolvedValue(false),
      writeFile: vi.fn(),
      deleteFile: vi.fn(),
      saveLibraryBooks: vi.fn(),
    } as unknown as AppService;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), { status: 200 });
      }
      return new Response('  <!DOCTYPE html><html>Login</html>', {
        status: 200,
        headers: { 'Content-Type': 'application/octet-stream' },
      });
    });
    const dlRes = await downloadBookOrbitEbook(appService, stub);
    expect(dlRes.ok).toBe(false);
    expect(appService.writeFile).not.toHaveBeenCalled();
  });

  it('resolves multi-hop bookOrbitMergedHash chains safely and ignores mediaOverlay on non-selected files', () => {
    const hop1: Book = {
      hash: 'hop-1',
      format: 'EPUB',
      title: 'Chain Book',
      author: 'A',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: 1100,
      metadata: {
        title: 'Chain Book',
        author: 'A',
        language: 'en',
        bookOrbitSyncRemoved: true,
        bookOrbitMergedHash: 'hop-2',
      },
    };
    const hop2: Book = {
      hash: 'hop-2',
      format: 'EPUB',
      title: 'Chain Book',
      author: 'A',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: 1200,
      metadata: {
        title: 'Chain Book',
        author: 'A',
        language: 'en',
        bookOrbitSyncRemoved: true,
        bookOrbitMergedHash: 'final-live',
      },
    };
    const finalLive: Book = {
      hash: 'final-live',
      format: 'EPUB',
      title: 'Chain Book',
      author: 'A',
      downloadedAt: 1200,
      createdAt: 1000,
      updatedAt: 1200,
      deletedAt: null,
      metadata: { title: 'Chain Book', author: 'A', language: 'en' },
    };
    useLibraryStore.setState({ library: [hop1, hop2, finalLive] });
    expect(resolveBookOrbitTargetHash(hop1)).toBe('final-live');

    // Cycle protection should terminate cleanly without infinite recursion
    const cycA: Book = {
      hash: 'cyc-a',
      format: 'EPUB',
      title: 'Cyc',
      author: 'A',
      createdAt: 1,
      updatedAt: 1,
      deletedAt: 2,
      metadata: { title: 'Cyc', author: 'A', language: 'en', bookOrbitMergedHash: 'cyc-b' },
    };
    const cycB: Book = {
      hash: 'cyc-b',
      format: 'EPUB',
      title: 'Cyc',
      author: 'A',
      createdAt: 1,
      updatedAt: 1,
      deletedAt: 2,
      metadata: { title: 'Cyc', author: 'A', language: 'en', bookOrbitMergedHash: 'cyc-a' },
    };
    useLibraryStore.setState({ library: [cycA, cycB] });
    expect(resolveBookOrbitTargetHash(cycA)).toBe('cyc-a');

    // mediaOverlay on a non-selected companion file should not stamp hasNarration on the selected EPUB
    const card = makeCard({
      id: 93,
      files: [
        { id: 930, format: 'epub', role: 'primary' },
        { id: 931, format: 'epub', role: 'companion', mediaOverlay: { available: true } },
      ],
    });
    const res = reconcileBookOrbitBooks({
      cards: [card],
      existingLibrary: [],
      now: 3000,
    });
    expect(res.upserts).toHaveLength(1);
    expect(res.upserts[0]!.hasNarration).toBeUndefined();

    // Multi-hop bookOrbitMergedHash in reconcileBookOrbitBooks re-attaches final live book
    const multiHopRes = reconcileBookOrbitBooks({
      cards: [
        makeCard({
          id: 94,
          files: [{ id: 940, format: 'epub', role: 'primary' }],
        }),
      ],
      existingLibrary: [
        {
          hash: md5(makeBookOrbitEbookSource(94, 940)),
          format: 'EPUB',
          title: 'Multi Hop',
          author: 'A',
          createdAt: 1,
          updatedAt: 1,
          deletedAt: 2,
          metadata: {
            title: 'Multi Hop',
            author: 'A',
            language: 'en',
            bookOrbitSyncRemoved: true,
            bookOrbitMergedHash: 'mid-hop-94',
          },
        },
        {
          hash: 'mid-hop-94',
          format: 'EPUB',
          title: 'Multi Hop',
          author: 'A',
          createdAt: 1,
          updatedAt: 1,
          deletedAt: 3,
          metadata: {
            title: 'Multi Hop',
            author: 'A',
            language: 'en',
            bookOrbitSyncRemoved: true,
            bookOrbitMergedHash: 'live-94',
          },
        },
        {
          hash: 'live-94',
          format: 'EPUB',
          title: 'Multi Hop',
          author: 'A',
          downloadedAt: 100,
          createdAt: 1,
          updatedAt: 100,
          deletedAt: null,
          metadata: { title: 'Multi Hop', author: 'A', language: 'en' },
        },
      ],
      now: 4000,
    });
    expect(multiHopRes.upserts.find((b) => b.hash === 'live-94')?.metadata?.bookOrbitSource).toBe(
      makeBookOrbitEbookSource(94, 940),
    );
  });

  it('downloadBookOrbitCover returns null when signal aborts mid-stream after partial bytes', async () => {
    const controller = new AbortController();
    const { appService } = makeMockAppService();
    const partialStream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
        controller.abort();
      },
    });
    const client = {
      fetchCover: vi.fn(
        async () =>
          new Response(partialStream, {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          }),
      ),
    } as unknown as BookOrbitClient;
    const book: Book = {
      hash: 'abort-cover-1',
      format: 'EPUB',
      title: 'Abort Cover',
      author: 'A',
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null,
    };
    const res = await downloadBookOrbitCover(client, appService, book, 123, controller.signal);
    expect(res).toBeNull();
    expect(appService.writeFile).not.toHaveBeenCalled();
  });

  it('syncBookOrbitLibrary skips unselected libraries when libraryIds is a subset', async () => {
    useSettingsStore.setState((s) => ({
      settings: {
        ...s.settings,
        bookorbit: {
          ...s.settings.bookorbit,
          enabled: true,
          syncLibrary: true,
          serverUrl: 'https://bookorbit.example.com',
          username: 'alice',
          password: 'secret',
          libraryIds: [1],
        },
      },
    }));
    const { appService } = makeMockAppService();
    const fetchedLibraryIds: number[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok', refreshToken: 'ref' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/v1/libraries')) {
        return new Response(
          JSON.stringify({
            libraries: [
              { id: 1, name: 'Included' },
              { id: 2, name: 'Excluded' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/v1/libraries/1/books')) {
        fetchedLibraryIds.push(1);
        return new Response(JSON.stringify({ items: [], total: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/v1/libraries/2/books')) {
        fetchedLibraryIds.push(2);
        return new Response(JSON.stringify({ items: [], total: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    await syncBookOrbitLibrary(appService);
    expect(fetchedLibraryIds).toEqual([1]);
  });

  it('downloadBookOrbitEbook validates %PDF- magic bytes for PDF format', async () => {
    useSettingsStore.setState((s) => ({
      settings: {
        ...s.settings,
        bookorbit: {
          ...s.settings.bookorbit,
          enabled: true,
          syncLibrary: true,
          serverUrl: 'https://bookorbit.example.com',
          username: 'alice',
          password: 'secret',
        },
      },
    }));
    const { appService } = makeMockAppService();
    const srcStr = makeBookOrbitEbookSource(77, 770);
    const stubHash = md5(srcStr);
    const stub: Book = {
      hash: stubHash,
      format: 'PDF',
      title: 'PDF Book',
      author: 'A',
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null,
      metadata: {
        title: 'PDF Book',
        author: 'A',
        language: 'en',
        bookOrbitSource: srcStr,
      },
    };
    useLibraryStore.setState({ library: [stub], libraryLoaded: true });
    const pdfBytes = new TextEncoder().encode('%PDF-1.7\n%%EOF\n');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok', refreshToken: 'ref' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/v1/books/files/770/download')) {
        return new Response(pdfBytes, {
          status: 200,
          headers: { 'Content-Type': 'application/pdf' },
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    const res = await downloadBookOrbitEbook(appService, stub);
    expect(res.ok).toBe(true);
    expect(appService.writeFile).toHaveBeenCalled();
  });

  it('downloadBookOrbitEbook rejects truncated EPUB ZIP payloads missing central directory', async () => {
    const { appService } = makeMockAppService();
    const src = makeBookOrbitEbookSource(78, 780);
    const stub: Book = {
      hash: md5(src),
      format: 'EPUB',
      title: 'Truncated Book',
      author: 'A',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      coverDownloadedAt: 1000,
      metadata: {
        title: 'Truncated Book',
        author: 'A',
        language: 'en',
        bookOrbitSource: src,
      },
    };
    useLibraryStore.setState({ library: [stub], libraryLoaded: true });
    const fullEpub = await makeValidEpubBytes('truncated');
    const truncatedEpub = fullEpub.subarray(0, Math.min(24, fullEpub.byteLength - 10));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok', refreshToken: 'ref' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/v1/books/files/780/download')) {
        return new Response(truncatedEpub, {
          status: 200,
          headers: { 'Content-Type': 'application/epub+zip' },
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    const res = await downloadBookOrbitEbook(appService, stub);
    expect(res.ok).toBe(false);
    expect(appService.writeFile).not.toHaveBeenCalled();
  });

  it('retries auto-pairing on a subsequent sync after a transient failure and skips once paired in config', async () => {
    const srcStr = makeBookOrbitEbookSource(120, 1200);
    const existingDownloaded: Book = {
      hash: md5(srcStr),
      format: 'EPUB',
      title: 'Transient Pair Book',
      author: 'Author',
      downloadedAt: 1000,
      coverDownloadedAt: 1000,
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: {
        title: 'Transient Pair Book',
        author: 'Author',
        language: 'en',
        bookOrbitSource: srcStr,
        bookOrbitHasAudio: false,
        bookOrbitCoverVersion: 'v1',
      },
    };
    useLibraryStore.setState({ library: [existingDownloaded], libraryLoaded: true });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/v1/libraries')) {
        return new Response(JSON.stringify([{ id: 1, name: 'Main' }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/v1/libraries/1/books')) {
        return new Response(
          JSON.stringify({
            items: [
              makeCard({
                id: 120,
                title: 'Transient Pair Book',
                coverVersion: 'v1',
                files: [
                  { id: 1200, format: 'epub', role: 'primary' },
                  { id: 1201, format: 'm4b', role: 'content' },
                ],
              }),
            ],
            total: 1,
            page: 0,
            size: 100,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('Not Found', { status: 404 });
    });

    const { appService } = makeMockAppService();
    let pairedConfig: Record<string, unknown> = {};
    vi.mocked(appService.loadBookConfig).mockImplementation(async () => pairedConfig as never);

    // Sync 1: EPUB gains companion audio, but auto-pairing fails transiently (returns false).
    mockAutoPair.mockResolvedValueOnce(false);
    await syncBookOrbitLibrary(appService);
    expect(mockAutoPair).toHaveBeenCalledTimes(1);
    expect(useLibraryStore.getState().library[0]?.metadata?.bookOrbitHasAudio).toBe(true);
    expect(useLibraryStore.getState().library[0]?.metadata?.bookOrbitAutoPairPending).toBe(true);

    // Simulate an app restart by reloading the persisted library snapshot into a fresh store.
    const persistedAfterSync1 = structuredClone(useLibraryStore.getState().library);
    useLibraryStore.setState({ library: persistedAfterSync1, libraryLoaded: true });

    // Sync 2: bookOrbitHasAudio is already saved, yet persisted retry flag retries pairing and succeeds.
    mockAutoPair.mockImplementationOnce(async () => {
      pairedConfig = {
        audiobook: {
          filePath: 'bookorbit://120',
          chapters: [{ id: 'ch1', startTime: 0, endTime: 60 }],
        },
      };
      return true;
    });
    await syncBookOrbitLibrary(appService);
    expect(mockAutoPair).toHaveBeenCalledTimes(2);
    expect(
      useLibraryStore.getState().library[0]?.metadata?.bookOrbitAutoPairPending,
    ).toBeUndefined();

    // Sync 3: config now has the paired audiobook, so auto-pairing is skipped.
    await syncBookOrbitLibrary(appService);
    expect(mockAutoPair).toHaveBeenCalledTimes(2);
  });

  it('skips auto-pairing when a downloaded EPUB already has a manual audiobook pairing in config', async () => {
    const srcStr = makeBookOrbitEbookSource(121, 1210);
    const existingDownloaded: Book = {
      hash: md5(srcStr),
      format: 'EPUB',
      title: 'Manually Paired Book',
      author: 'Author',
      downloadedAt: 1000,
      coverDownloadedAt: 1000,
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: {
        title: 'Manually Paired Book',
        author: 'Author',
        language: 'en',
        bookOrbitSource: srcStr,
        bookOrbitHasAudio: false,
        bookOrbitCoverVersion: 'v1',
      },
    };
    useLibraryStore.setState({ library: [existingDownloaded], libraryLoaded: true });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/v1/libraries')) {
        return new Response(JSON.stringify([{ id: 1, name: 'Main' }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/v1/libraries/1/books')) {
        return new Response(
          JSON.stringify({
            items: [
              makeCard({
                id: 121,
                title: 'Manually Paired Book',
                coverVersion: 'v1',
                files: [
                  { id: 1210, format: 'epub', role: 'primary' },
                  { id: 1211, format: 'm4b', role: 'content' },
                ],
              }),
            ],
            total: 1,
            page: 0,
            size: 100,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('Not Found', { status: 404 });
    });

    const { appService } = makeMockAppService();
    vi.mocked(appService.loadBookConfig).mockResolvedValue({
      audiobook: {
        filePath: '/local/manual-narration.m4b',
        chapters: [{ id: 'ch1', startTime: 0, endTime: 120 }],
      },
    } as never);

    await syncBookOrbitLibrary(appService);

    expect(appService.loadBookConfig).toHaveBeenCalledTimes(1);
    expect(mockAutoPair).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('/manifest'),
      expect.anything(),
    );
  });

  it('does not re-pair a book after the user explicitly unpairs its audiobook', async () => {
    const srcStr = makeBookOrbitEbookSource(122, 1220);
    const existingDownloaded: Book = {
      hash: md5(srcStr),
      format: 'EPUB',
      title: 'Explicit Unpair Book',
      author: 'Author',
      downloadedAt: 1000,
      coverDownloadedAt: 1000,
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: {
        title: 'Explicit Unpair Book',
        author: 'Author',
        language: 'en',
        bookOrbitSource: srcStr,
        bookOrbitHasAudio: false,
        bookOrbitCoverVersion: 'v1',
      },
    };
    useLibraryStore.setState({ library: [existingDownloaded], libraryLoaded: true });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/v1/libraries')) {
        return new Response(JSON.stringify([{ id: 1, name: 'Main' }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/v1/libraries/1/books')) {
        return new Response(
          JSON.stringify({
            items: [
              makeCard({
                id: 122,
                title: 'Explicit Unpair Book',
                coverVersion: 'v1',
                files: [
                  { id: 1220, format: 'epub', role: 'primary' },
                  { id: 1221, format: 'm4b', role: 'content' },
                ],
              }),
            ],
            total: 1,
            page: 0,
            size: 100,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('Not Found', { status: 404 });
    });

    const { appService } = makeMockAppService();
    let bookConfig: Record<string, unknown> = {};
    vi.mocked(appService.loadBookConfig).mockImplementation(async () => bookConfig as never);

    // Sync 1: EPUB newly gains companion audio and auto-pairing succeeds.
    mockAutoPair.mockImplementationOnce(async () => {
      bookConfig = {
        audiobook: {
          filePath: 'bookorbit://122',
          chapters: [{ id: 'ch1', startTime: 0, endTime: 60 }],
        },
      };
      return true;
    });
    await syncBookOrbitLibrary(appService);
    expect(mockAutoPair).toHaveBeenCalledTimes(1);

    // User explicitly unpairs the audiobook from config.
    bookConfig = {};

    // Sync 2: bookOrbitHasAudio is already true and not pending retry, so sync must not re-pair.
    await syncBookOrbitLibrary(appService);
    expect(mockAutoPair).toHaveBeenCalledTimes(1);
  });

  it('restores existing cover bytes when a cover refresh is cancelled mid-write', async () => {
    const serverUrl = 'https://bookorbit.example.com';
    const serverKey = makeBookOrbitServerKey(serverUrl);
    useSettingsStore.setState((s) => ({
      settings: {
        ...s.settings,
        bookorbit: {
          ...s.settings.bookorbit,
          enabled: true,
          syncLibrary: true,
          serverUrl,
          username: 'alice',
          password: 'secret',
        },
      },
    }));

    const srcStr = makeBookOrbitEbookSource(130, 1300, serverKey);
    const bookHash = md5(srcStr);
    const existingBook: Book = {
      hash: bookHash,
      format: 'EPUB',
      title: 'Cover Cancel Book',
      author: 'Author',
      downloadedAt: 1000,
      coverDownloadedAt: 1000,
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: {
        title: 'Cover Cancel Book',
        author: 'Author',
        language: 'en',
        bookOrbitSource: srcStr,
        bookOrbitServerUrl: serverUrl,
        bookOrbitCoverVersion: 'v1',
      },
    };
    useLibraryStore.setState({ library: [existingBook], libraryLoaded: true });

    const v1Bytes = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1,
    ]).buffer;
    const v2Bytes = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3, 4, 5,
    ]);
    const writtenFiles = new Map<string, ArrayBuffer>();
    writtenFiles.set(`${bookHash}/cover.png`, v1Bytes);

    const { appService } = makeMockAppService();
    (appService as unknown as Record<string, unknown>)['readFile'] = vi.fn(
      async (path: string) => writtenFiles.get(path) ?? null,
    );
    let writeCount = 0;
    vi.mocked(appService.writeFile).mockImplementation(async (path: string, _base, content) => {
      writeCount += 1;
      writtenFiles.set(path, content as ArrayBuffer);
      // Cancel sync while the v2 cover write is in flight.
      if (writeCount === 1) {
        cancelBookOrbitLibrarySync();
      }
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/v1/libraries')) {
        return new Response(JSON.stringify([{ id: 1, name: 'Main' }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/v1/libraries/1/books')) {
        return new Response(
          JSON.stringify({
            items: [
              makeCard({
                id: 130,
                title: 'Cover Cancel Book',
                coverVersion: 'v2',
                files: [{ id: 1300, format: 'epub', role: 'primary' }],
              }),
            ],
            total: 1,
            page: 0,
            size: 100,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/v1/books/130/cover')) {
        return new Response(v2Bytes, {
          status: 200,
          headers: { 'Content-Type': 'image/jpeg' },
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    await syncBookOrbitLibrary(appService);

    // Both the replacement write and the restoring write occurred, shelf metadata stayed at v1,
    // and the cover file on disk was restored to v1 bytes.
    expect(writeCount).toBe(2);
    const finalBook = useLibraryStore.getState().library.find((b) => b.hash === bookHash);
    expect(finalBook?.metadata?.bookOrbitCoverVersion).toBe('v1');
    expect(new Uint8Array(writtenFiles.get(`${bookHash}/cover.png`)!)).toEqual(
      new Uint8Array(v1Bytes),
    );
  });

  it('does not reattach a retired merged stub when the target local book is now bound to a different BookOrbit title', () => {
    const serverUrl = 'https://bookorbit.example.com';
    const serverKey = makeBookOrbitServerKey(serverUrl);
    const srcA = makeBookOrbitEbookSource(201, 2010, serverKey);
    const srcB = makeBookOrbitEbookSource(202, 2020, serverKey);
    const stubAHash = md5(srcA);
    const sharedLocalHash = 'local-shared-hash';

    const retiredStubA: Book = {
      hash: stubAHash,
      format: 'EPUB',
      title: 'Title A',
      author: 'Author A',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: 2000,
      metadata: {
        title: 'Title A',
        author: 'Author A',
        language: 'en',
        bookOrbitSource: srcA,
        bookOrbitServerUrl: serverUrl,
        bookOrbitSyncRemoved: true,
        bookOrbitMergedHash: sharedLocalHash,
      },
    };
    const liveBoundToB: Book = {
      hash: sharedLocalHash,
      format: 'EPUB',
      title: 'Title B',
      author: 'Author B',
      downloadedAt: 3000,
      createdAt: 1000,
      updatedAt: 3000,
      deletedAt: null,
      metadata: {
        title: 'Title B',
        author: 'Author B',
        language: 'en',
        bookOrbitSource: srcB,
        bookOrbitServerUrl: serverUrl,
      },
    };

    const reconciled = reconcileBookOrbitBooks({
      cards: [
        makeCard({
          id: 201,
          title: 'Title A',
          files: [{ id: 2010, format: 'epub', role: 'primary' }],
        }),
        makeCard({
          id: 202,
          title: 'Title B',
          files: [{ id: 2020, format: 'epub', role: 'primary' }],
        }),
      ],
      existingLibrary: [retiredStubA, liveBoundToB],
      serverUrl,
      now: 4000,
    });

    // Title B's live local book must remain bound to B, not overwritten with A.
    const upsertedShared = reconciled.upserts.find((b) => b.hash === sharedLocalHash);
    expect(
      upsertedShared?.metadata?.bookOrbitSource ?? liveBoundToB.metadata?.bookOrbitSource,
    ).toBe(srcB);
    const upsertedA = reconciled.upserts.find((b) => b.metadata?.bookOrbitSource === srcA);
    expect(upsertedA?.hash).toBe(stubAHash);
  });

  it('throws on stalled non-empty pagination when total is missing so unseen books are not removed', async () => {
    const client = new BookOrbitClient(
      {
        serverUrl: 'https://bookorbit.example.com',
        username: '',
        password: '',
        apiKey: 'bok_test',
        allowSelfSignedCert: false,
      },
      { onTokensUpdated: () => {} },
    );
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(
        JSON.stringify({
          items: [makeCard({ id: 501, title: 'Repeated Page Book' })],
          size: 1,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    await expect(client.getLibraryBooks(1, 1)).rejects.toThrow(/pagination stalled/i);
  });

  it('requires confirmed persistence for auto-pair pending flag and preserves concurrent reader progress updates', async () => {
    const serverUrl = 'https://bookorbit.example.com';
    const serverKey = makeBookOrbitServerKey(serverUrl);
    useSettingsStore.setState((s) => ({
      settings: {
        ...s.settings,
        bookorbit: {
          ...s.settings.bookorbit,
          enabled: true,
          syncLibrary: true,
          serverUrl,
          username: 'alice',
          password: 'secret',
        },
      },
    }));

    const srcStr = makeBookOrbitEbookSource(131, 1310, serverKey);
    const bookHash = md5(srcStr);
    const existingBook: Book = {
      hash: bookHash,
      format: 'EPUB',
      title: 'Pending Persistence Book',
      author: 'Author',
      downloadedAt: 1000,
      coverDownloadedAt: 1000,
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      progress: [10, 100],
      metadata: {
        title: 'Pending Persistence Book',
        author: 'Author',
        language: 'en',
        bookOrbitSource: srcStr,
        bookOrbitServerUrl: serverUrl,
        bookOrbitHasAudio: true,
        bookOrbitAutoPairPending: true,
        bookOrbitCoverVersion: 'v1',
      },
    };
    useLibraryStore.setState({ library: [existingBook], libraryLoaded: true });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/v1/libraries')) {
        return new Response(JSON.stringify([{ id: 1, name: 'Main' }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/v1/libraries/1/books')) {
        return new Response(
          JSON.stringify({
            items: [
              makeCard({
                id: 131,
                title: 'Pending Persistence Book',
                coverVersion: 'v1',
                files: [
                  { id: 1310, format: 'epub', role: 'primary' },
                  { id: 1311, format: 'm4b', role: 'content' },
                ],
              }),
            ],
            total: 1,
            page: 0,
            size: 100,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('Not Found', { status: 404 });
    });

    const { appService } = makeMockAppService();
    vi.mocked(appService.loadBookConfig).mockResolvedValue({} as never);
    mockAutoPair.mockResolvedValue(true);

    // Case 1: saveLibraryBooks rejects when clearing pending -> store must keep pending=true.
    vi.mocked(appService.saveLibraryBooks).mockImplementation(async (books, opts) => {
      if (books.some((b) => b.hash === bookHash && !b.metadata?.bookOrbitAutoPairPending)) {
        expect(opts).toEqual({ throwOnFailure: true });
        throw new Error('disk full');
      }
    });

    await syncBookOrbitLibrary(appService);
    const afterFailedClear = useLibraryStore.getState().library.find((b) => b.hash === bookHash);
    expect(afterFailedClear?.metadata?.bookOrbitAutoPairPending).toBe(true);

    // Case 2: saveLibraryBooks succeeds while reader advances progress concurrently ->
    // clearing pending must preserve the newer progress instead of publishing the stale snapshot.
    vi.mocked(appService.saveLibraryBooks).mockImplementation(async (books, opts) => {
      if (books.some((b) => b.hash === bookHash && !b.metadata?.bookOrbitAutoPairPending)) {
        expect(opts).toEqual({ throwOnFailure: true });
        const cur = useLibraryStore.getState().library;
        useLibraryStore
          .getState()
          .setLibrary(
            cur.map((b) =>
              b.hash === bookHash ? { ...b, progress: [45, 100], updatedAt: 5000 } : b,
            ),
          );
      }
    });

    await syncBookOrbitLibrary(appService);
    const afterConcurrentAdvance = useLibraryStore
      .getState()
      .library.find((b) => b.hash === bookHash);
    expect(afterConcurrentAdvance?.metadata?.bookOrbitAutoPairPending).toBeUndefined();
    expect(afterConcurrentAdvance?.progress).toEqual([45, 100]);
    expect(afterConcurrentAdvance?.updatedAt).toBe(5000);
  });

  it('removeBookOrbitLibraryBooks propagates loadLibraryBooks failure when libraryLoaded stays false', async () => {
    useLibraryStore.setState({
      library: [],
      libraryLoaded: false,
    });
    const { appService, savedLibraries } = makeMockAppService();
    vi.mocked(appService.loadLibraryBooks).mockRejectedValueOnce(new Error('disk unreadable'));

    await expect(
      removeBookOrbitLibraryBooks(appService, { detachDownloaded: true }),
    ).rejects.toThrow('disk unreadable');
    expect(savedLibraries).toHaveLength(0);
  });

  it('removeBookOrbitLibraryBooks uses hydrated store if libraryLoaded turns true during failed disk read', async () => {
    const srcStr = makeBookOrbitEbookSource(43, 102);
    const hydratedStub: Book = {
      hash: md5(srcStr),
      format: 'EPUB',
      title: 'Hydrated Stub',
      author: 'A',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: {
        title: 'Hydrated Stub',
        author: 'A',
        language: 'en',
        bookOrbitSource: srcStr,
      },
    };
    useLibraryStore.setState({
      library: [],
      libraryLoaded: false,
    });
    const { appService, savedLibraries } = makeMockAppService();
    vi.mocked(appService.loadLibraryBooks).mockImplementationOnce(async () => {
      useLibraryStore.setState({
        library: [hydratedStub],
        libraryLoaded: true,
      });
      throw new Error('transient disk error');
    });

    await removeBookOrbitLibraryBooks(appService, { detachDownloaded: false });
    expect(savedLibraries).toHaveLength(1);
    expect(savedLibraries[0]?.[0]?.deletedAt).toBeTypeOf('number');
  });

  it('downloadBookOrbitEbook passes shouldCommit guard that blocks commit and pending flag after disconnect', async () => {
    useSettingsStore.setState((s) => ({
      settings: {
        ...s.settings,
        bookorbit: {
          ...s.settings.bookorbit,
          enabled: true,
          syncLibrary: true,
          serverUrl: 'https://bookorbit.example.com',
          username: 'alice',
          password: 'secret',
        },
      },
    }));
    const epubBytes = await makeValidEpubBytes('disconnect-guard');
    const srcStr = makeBookOrbitEbookSource(132, 1320);
    const stubHash = md5(srcStr);
    const stub: Book = {
      hash: stubHash,
      format: 'EPUB',
      title: 'Disconnect Race Book',
      author: 'Author',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: {
        title: 'Disconnect Race Book',
        author: 'Author',
        language: 'en',
        bookOrbitSource: srcStr,
        bookOrbitHasAudio: true,
      },
    };
    useLibraryStore.setState({
      library: [stub],
      libraryLoaded: true,
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok', refreshToken: 'ref' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/v1/books/files/1320/download')) {
        return new Response(new Uint8Array(epubBytes), {
          status: 200,
          headers: { 'Content-Type': 'application/epub+zip' },
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    const { appService } = makeMockAppService();
    let shouldCommitBeforeDisconnect: boolean | undefined;
    let shouldCommitAfterDisconnect: boolean | undefined;
    mockAutoPair.mockImplementationOnce(async (deps: { shouldCommit?: () => boolean }) => {
      shouldCommitBeforeDisconnect = deps.shouldCommit?.();
      // Simulate user clicking Disconnect while auto-pair manifest is in flight.
      useSettingsStore.setState({
        settings: {
          ...useSettingsStore.getState().settings,
          bookorbit: {
            ...useSettingsStore.getState().settings.bookorbit,
            enabled: false,
            serverUrl: '',
            syncLibrary: false,
          },
        } as never,
      });
      shouldCommitAfterDisconnect = deps.shouldCommit?.();
      return false;
    });

    const res = await downloadBookOrbitEbook(appService, stub);
    expect(res.ok).toBe(true);
    expect(shouldCommitBeforeDisconnect).toBe(true);
    expect(shouldCommitAfterDisconnect).toBe(false);
    // Must not stamp bookOrbitAutoPairPending=true after disconnect.
    const live = useLibraryStore.getState().library.find((b) => b.hash === stubHash);
    expect(live?.metadata?.bookOrbitAutoPairPending).toBeUndefined();
  });

  it('downloadBookOrbitEbook invalidates auto-pair guard if companion audio is removed mid-flight', async () => {
    useSettingsStore.setState((s) => ({
      settings: {
        ...s.settings,
        bookorbit: {
          ...s.settings.bookorbit,
          enabled: true,
          syncLibrary: true,
          serverUrl: 'https://bookorbit.example.com',
          username: 'alice',
          password: 'secret',
        },
      },
    }));
    const epubBytes = await makeValidEpubBytes('audio-removed-midflight');
    const srcStr = makeBookOrbitEbookSource(133, 1330);
    const stubHash = md5(srcStr);
    const stub: Book = {
      hash: stubHash,
      format: 'EPUB',
      title: 'Audio Removed Midflight',
      author: 'Author',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: {
        title: 'Audio Removed Midflight',
        author: 'Author',
        language: 'en',
        bookOrbitSource: srcStr,
        bookOrbitHasAudio: true,
      },
    };
    useLibraryStore.setState({
      library: [stub],
      libraryLoaded: true,
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ accessToken: 'tok', refreshToken: 'ref' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/v1/books/files/1330/download')) {
        return new Response(new Uint8Array(epubBytes), {
          status: 200,
          headers: { 'Content-Type': 'application/epub+zip' },
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    const { appService } = makeMockAppService();
    let beforeRemove: boolean | undefined;
    let afterRemove: boolean | undefined;
    mockAutoPair.mockImplementationOnce(async (deps: { shouldCommit?: () => boolean }) => {
      beforeRemove = deps.shouldCommit?.();
      const cur = useLibraryStore.getState().library;
      useLibraryStore.getState().setLibrary(
        cur.map((b) =>
          b.hash === stubHash
            ? {
                ...b,
                metadata: {
                  ...b.metadata!,
                  bookOrbitHasAudio: false,
                },
              }
            : b,
        ),
      );
      afterRemove = deps.shouldCommit?.();
      return false;
    });

    const res = await downloadBookOrbitEbook(appService, stub);
    expect(res.ok).toBe(true);
    expect(beforeRemove).toBe(true);
    expect(afterRemove).toBe(false);
    const live = useLibraryStore.getState().library.find((b) => b.hash === stubHash);
    expect(live?.metadata?.bookOrbitAutoPairPending).toBeUndefined();
  });
});
