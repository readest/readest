import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book, BookConfig } from '@/types/book';
import type { BookMetadata } from '@/libs/document';
import type { BookOrbitBookCard, BookOrbitReadStatus } from '@/services/bookorbit/client';
import {
  MANIFEST_SCHEMA,
  SUPPORTED_SCHEMA_VERSION,
  type BookOrbitManifest,
} from '@/services/bookorbit/manifest';
import type { AppService } from '@/types/system';
import type { SystemSettings } from '@/types/settings';
import { md5 } from '@/utils/md5';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import {
  downloadBookOrbitEbook,
  isBookOrbitSyncedBook,
  makeBookOrbitEbookSource,
  parseBookOrbitEbookSource,
  reconcileBookOrbitBooks,
  removeBookOrbitLibraryBooks,
  syncBookOrbitLibrary,
} from '@/services/bookorbit/librarySync';

const server = vi.hoisted(() => ({
  // Real list cards carry no fileHash; the KOReader catalog manifest has it.
  cards: [] as BookOrbitBookCard[],
  hashes: new Map<number, string>(),
  manifestReads: 0,
  getFileHashes: vi.fn(async (_bookIds: number[]) => server.hashes),
  fetchBookFile: vi.fn(async (_fileId: number) => new Response(new Uint8Array([1, 2, 3]))),
  getManifest: vi.fn(async (_bookId: number): Promise<BookOrbitManifest> => {
    throw new Error('BookOrbit GET /api/v1/audiobooks/manifest failed: 404');
  }),
  mockOpen: vi.fn(),
  setReadStatus: vi.fn(async (_bookId: number, status: string) => ({
    status,
    updatedAt: '2026-01-01T00:00:00.000Z',
  })),
  getProgressTime: vi.fn(async (_fileHash: string) => 0),
}));

vi.mock('@/libs/document', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/libs/document')>()),
  DocumentLoader: class {
    open() {
      return server.mockOpen();
    }
  },
}));

vi.mock('@/services/bookorbit/createClient', () => ({
  createBookOrbitClient: () => ({
    getLibraries: async () => [{ id: 1, name: 'Main' }],
    getLibraryBooks: async () => server.cards,
    fetchCover: async () => new Response(null, { status: 404 }),
    fetchBookFile: (fileId: number) => server.fetchBookFile(fileId),
    getManifest: (bookId: number) => server.getManifest(bookId),
    setReadStatus: (bookId: number, status: string) => server.setReadStatus(bookId, status),
    getFileHashes: (bookIds: number[]) => server.getFileHashes(bookIds),
  }),
}));

vi.mock('@/services/bookorbit/BookOrbitClient', () => ({
  BookOrbitClient: class {
    getFileHashes = async () => {
      server.manifestReads++;
      return server.hashes;
    };
    getProgressTime = (fileHash: string) => server.getProgressTime(fileHash);
  },
}));

const makeMeta = (overrides: Partial<BookMetadata> = {}): BookMetadata => ({
  title: 'Untitled',
  author: '',
  language: '',
  ...overrides,
});

const makeBook = (overrides: Partial<Book> = {}): Book => ({
  hash: 'abc123hash',
  format: 'EPUB',
  title: 'Sample Novel',
  author: 'Alice Author',
  createdAt: 100,
  updatedAt: 100,
  deletedAt: null,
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
  it('refreshes progress only while the book is an untouched catalog entry', () => {
    const card = makeCard({
      title: "Alice's Adventures in Wonderland",
      authors: ['Lewis Carroll'],
      files: [
        { id: 101, format: 'epub', role: 'primary', fileHash: 'c3fb0267501e739bcaba03de24d1d974' },
      ],
      readingProgress: 0,
      readStatus: { status: 'unread' },
    });
    const sync = (library: Book[]) =>
      reconcileBookOrbitBooks({ cards: [card], library, now: 3000 }).upserts;
    const initial = sync([]);
    card.readingProgress = 60;
    card.readStatus = { status: 'reading' };
    const reading = sync(initial);
    expect(reading[0]).toMatchObject({ progress: [60, 100], readingStatus: 'reading' });
    expect(sync(reading)).toEqual([]);

    card.readingProgress = 75;
    expect(sync(reading)[0]?.progress).toEqual([75, 100]);
    delete card.readingProgress;
    expect(sync(reading)).toEqual([]);

    card.readStatus = { status: 'unread' };
    card.readingProgress = null;
    expect(sync(reading)[0]).toMatchObject({ progress: undefined, readingStatus: 'unread' });
    card.readingProgress = 0;
    expect(sync(reading)[0]).toMatchObject({ progress: undefined, readingStatus: 'unread' });
    expect(sync([{ ...reading[0]!, downloadedAt: null }])).toEqual([]);
    card.readStatus = { status: 'reading' };
    const cleared = { ...reading[0]!, readingStatus: undefined, readingStatusUpdatedAt: 2000 };
    // The status changed here stays; the progress is still the server's (#9385).
    expect(sync([cleared])[0]).toMatchObject({
      progress: undefined,
      readingStatus: undefined,
      readingStatusUpdatedAt: 2000,
    });
    expect(
      sync([{ ...cleared, deletedAt: 2000, downloadedAt: null, progress: null }])[0]?.readingStatus,
    ).toBe('reading');
  });

  // BookOrbit deletes the progress row when progress is cleared or a reread starts, whatever the status.
  it.each([
    ['rereading', 'reading'],
    ['read', 'finished'],
    ['want_to_read', 'unread'],
    ['on_hold', 'abandoned'],
  ] as const)('drops progress the server cleared from a %s book', (status, readingStatus) => {
    const card = makeCard({ readingProgress: 100, readStatus: { status: 'read' } });
    const sync = (library: Book[]) =>
      reconcileBookOrbitBooks({ cards: [card], library, now: 3000 }).upserts;
    const [finished] = sync([]);
    expect(finished!.progress).toEqual([100, 100]);

    card.readingProgress = null;
    card.readStatus = { status };
    expect(sync([finished!])[0]).toMatchObject({ progress: undefined, readingStatus });
    expect(sync([{ ...finished!, downloadedAt: 50 }])).toEqual([]);
  });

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
    const localBook = makeBook({
      title: 'Custom Local Title',
      author: 'Local Author',
      groupId: 'grp-1',
      groupName: 'Favorites',
      downloadedAt: 1_600_000_000_000,
      metadataUpdatedAt: 1_650_000_000_000,
      progress: [80, 100],
    });
    const { upserts, tombstoneHashes } = reconcileBookOrbitBooks({
      cards: [makeCard()],
      library: [localBook],
      now: 1_700_000_000_000,
    });
    expect(tombstoneHashes).toEqual([]);
    expect(upserts[0]!.title).toBe('Custom Local Title');
    expect(upserts[0]!.groupId).toBe('grp-1');
    expect(upserts[0]!.progress).toEqual([80, 100]);
    expect(upserts[0]!.metadata?.bookOrbitSource).toBe('bookorbit:ebook:42:101');
  });

  it('tombstones removed virtual stubs while detaching downloaded local books', () => {
    const undownloaded = makeBook({
      hash: 'virtual-1',
      metadata: makeMeta({ bookOrbitSource: 'bookorbit:ebook:10:11' }),
    });
    const downloaded = makeBook({
      hash: 'local-2',
      downloadedAt: 200,
      metadata: makeMeta({ bookOrbitSource: 'bookorbit:ebook:20:21', series: 'Keep Series' }),
    });
    const { upserts, tombstoneHashes } = reconcileBookOrbitBooks({
      cards: [],
      library: [undownloaded, downloaded],
      now: 500,
    });
    expect(tombstoneHashes).toEqual(['virtual-1']);
    expect(upserts).toHaveLength(1);
    expect(upserts[0]!.metadata?.bookOrbitSource).toBeUndefined();
    expect(upserts[0]!.metadata?.series).toBe('Keep Series');
  });

  it('keeps hash-matched books across bookId changes and updates abandoned, progress, and format', () => {
    const existing = makeBook({
      metadata: makeMeta({
        bookOrbitSource: 'bookorbit:ebook:10:11',
        bookOrbitFileHash: 'abc123hash',
      }),
    });
    const { upserts, tombstoneHashes } = reconcileBookOrbitBooks({
      cards: [
        makeCard({
          id: 20,
          readingProgress: 50,
          readStatus: { status: 'abandoned' },
          files: [{ id: 21, format: 'pdf', role: 'primary', fileHash: 'abc123hash' }],
        }),
      ],
      library: [existing],
      now: 500,
    });
    expect(tombstoneHashes).toEqual([]);
    expect(upserts).toHaveLength(1);
    expect(upserts[0]!.metadata?.bookOrbitSource).toBe('bookorbit:ebook:20:21');
    expect(upserts[0]!.readingStatus).toBe('abandoned');
    expect(upserts[0]!.format).toBe('PDF');
    expect(upserts[0]!.progress).toEqual([50, 100]);
  });

  it('keeps a detached downloaded copy when sync is turned back on', () => {
    // Turning sync off leaves a downloaded book with its hash and no BookOrbit identity.
    const detached = makeBook({
      hash: md5('bookorbit:ebook:42:101'),
      downloadedAt: 200,
      groupId: 'grp-1',
      readingStatus: 'finished',
      progress: [99, 100],
    });
    const { upserts } = reconcileBookOrbitBooks({
      cards: [makeCard({ files: [{ id: 101, format: 'epub', role: 'primary' }] })],
      library: [detached],
      now: 500,
    });
    expect(upserts).toHaveLength(1);
    expect(upserts[0]).toMatchObject({
      hash: detached.hash,
      downloadedAt: 200,
      groupId: 'grp-1',
      readingStatus: 'finished',
      progress: [99, 100],
      createdAt: 100,
    });
  });

  it('keeps the file name of a book it links, so its local and cloud copies stay found', () => {
    const uploaded = makeBook({ title: 'Custom', sourceTitle: 'Original', uploadedAt: 300 });
    const legacy = makeBook({ hash: 'legacy-1', title: 'Legacy Title', downloadedAt: 300 });
    const { upserts } = reconcileBookOrbitBooks({
      cards: [
        makeCard({ title: 'Server Title' }),
        makeCard({
          id: 43,
          title: 'Server Title',
          files: [{ id: 102, format: 'epub', role: 'primary', fileHash: 'legacy-1' }],
        }),
      ],
      library: [uploaded, legacy],
      now: 500,
    });
    expect(upserts.map((b) => b.sourceTitle)).toEqual(['Original', 'Legacy Title']);
  });

  it('detaches the user copy of a book whose server file was replaced', () => {
    const uploaded = makeBook({
      hash: 'file-hash',
      uploadedAt: 300,
      metadata: makeMeta({
        bookOrbitSource: 'bookorbit:ebook:42:101',
        bookOrbitFileHash: 'file-hash',
      }),
    });
    const { upserts, tombstoneHashes } = reconcileBookOrbitBooks({
      cards: [
        makeCard({
          files: [{ id: 102, format: 'pdf', role: 'primary', fileHash: 'new-file-hash' }],
        }),
      ],
      library: [uploaded],
      now: 500,
    });
    expect(upserts.map((b) => [b.hash, b.format, b.metadata?.bookOrbitSource ?? null])).toEqual([
      ['new-file-hash', 'PDF', 'bookorbit:ebook:42:102'],
      ['file-hash', 'EPUB', null],
    ]);
    expect(tombstoneHashes).toEqual([]);
  });

  // A file the server replaced or rewrote, for a book the reader has read here (#9996).
  describe('when the file of a book on the shelf changes on the server', () => {
    const source = 'bookorbit:ebook:42:101';
    const copy = (overrides: Partial<Book> = {}, metadata: Partial<BookMetadata> = {}) =>
      makeBook({
        hash: 'old-hash',
        downloadedAt: 200,
        ...overrides,
        metadata: makeMeta({
          bookOrbitSource: source,
          bookOrbitFileHash: 'old-hash',
          bookOrbitSeen: { status: 'reading', progress: 35 },
          series: 'Sample Series',
          seriesIndex: 2,
          subject: ['Fiction', 'favorite'],
          ...metadata,
        }),
        tags: ['favorite'],
        progress: [35, 100],
        readingStatus: 'reading',
      });
    const list = (id: number, fileHash: string, format = 'epub') => [
      makeCard({ files: [{ id, format, role: 'primary', fileHash }] }),
    ];
    const sync = (library: Book[], cards = list(101, 'new-hash')) =>
      reconcileBookOrbitBooks({ cards, library, now: 500 });
    const rows = (books: Book[]) =>
      books.map((b) => [b.hash, b.metadata?.bookOrbitSource, b.metadata?.bookOrbitUpdate]);

    it.each([
      ['in place', 101],
      ['by another file', 102],
    ])('keeps its one entry and offers the update, replaced %s', (_, fileId) => {
      const { upserts, tombstoneHashes } = sync([copy()], list(fileId, 'new-hash'));
      expect(rows(upserts)).toEqual([['old-hash', `bookorbit:ebook:42:${fileId}`, true]]);
      expect(tombstoneHashes).toEqual([]);
      // Nothing was read or changed by the reader: it stays where it is on the shelf.
      expect(upserts[0]).toMatchObject({ updatedAt: 100, downloadedAt: 200 });
      expect(sync(upserts, list(fileId, 'new-hash')).upserts).toEqual([]);
    });

    it('offers it for a book whose changed file an earlier sync already saw', () => {
      const { upserts } = sync([copy({}, { bookOrbitFileHash: 'new-hash' })]);
      expect(rows(upserts)).toEqual([['old-hash', source, true]]);
    });

    it('withdraws it when the server has the old file again', () => {
      const [outdated] = sync([copy()]).upserts;
      const { upserts } = sync([outdated!], list(101, 'old-hash'));
      expect(rows(upserts)).toEqual([['old-hash', source, undefined]]);
    });

    it('keeps what was read in a book whose download was removed', () => {
      const { upserts, tombstoneHashes } = sync([copy({ downloadedAt: null })]);
      expect(rows(upserts)).toEqual([['old-hash', source, true]]);
      expect(tombstoneHashes).toEqual([]);
    });

    it('offers nothing when the server first has a hash for the same file', () => {
      const listed = copy({ hash: md5(source) }, { bookOrbitFileHash: undefined });
      const { upserts } = sync([listed]);
      expect(rows(upserts)).toEqual([[md5(source), source, undefined]]);
      const changed = sync(upserts, list(101, 'newer-hash')).upserts;
      expect(rows(changed)).toEqual([[md5(source), source, true]]);
      expect(sync(changed, list(101, 'newer-hash')).upserts).toEqual([]);
    });

    it('links the entry that already has the new file, imported by hand', () => {
      const { upserts } = sync([copy(), makeBook({ hash: 'new-hash', downloadedAt: 300 })]);
      expect(rows(upserts)).toEqual([
        ['new-hash', source, undefined],
        ['old-hash', undefined, undefined],
      ]);
    });

    // The import turns a TXT into an EPUB, which has another hash than the server's file.
    it('lists a new TXT on its own', () => {
      const { upserts } = sync([copy({ format: 'TXT' })], list(102, 'new-hash', 'txt'));
      expect(rows(upserts)).toEqual([
        ['new-hash', 'bookorbit:ebook:42:102', undefined],
        ['old-hash', undefined, undefined],
      ]);
    });
  });

  it('brings a removed entry back under the hash of its replaced file', () => {
    const removed = makeBook({
      hash: 'old-file-hash',
      deletedAt: 300,
      metadata: makeMeta({ bookOrbitSource: 'bookorbit:ebook:42:101' }),
    });
    const { upserts, tombstoneHashes } = reconcileBookOrbitBooks({
      cards: [
        makeCard({
          files: [{ id: 102, format: 'epub', role: 'primary', fileHash: 'new-file-hash' }],
        }),
      ],
      library: [removed],
      now: 500,
    });
    expect(upserts.map((b) => [b.hash, b.deletedAt])).toEqual([['new-file-hash', null]]);
    expect(tombstoneHashes).toEqual([]);
  });

  describe('when the server moves a file to another book and gives the first one a new file', () => {
    const cards = [
      makeCard({
        id: 42,
        files: [{ id: 102, format: 'epub', role: 'primary', fileHash: 'new-file-hash' }],
      }),
      makeCard({
        id: 43,
        title: 'Other Book',
        files: [{ id: 101, format: 'epub', role: 'primary', fileHash: 'moved-hash' }],
      }),
    ];
    const linked = { bookOrbitSource: 'bookorbit:ebook:42:101', bookOrbitFileHash: 'moved-hash' };

    it('keeps the entry, now listed under the book that has its file', () => {
      const stub = makeBook({ hash: 'moved-hash', metadata: makeMeta(linked) });
      const { upserts, tombstoneHashes } = reconcileBookOrbitBooks({
        cards,
        library: [stub],
        now: 500,
      });
      expect(tombstoneHashes).toEqual([]);
      expect(upserts.map((b) => [b.hash, b.metadata?.bookOrbitSource])).toEqual([
        ['new-file-hash', 'bookorbit:ebook:42:102'],
        ['moved-hash', 'bookorbit:ebook:43:101'],
      ]);
    });

    it("keeps the user's copy linked to the book that has its file", () => {
      const copy = makeBook({ hash: 'moved-hash', downloadedAt: 300, metadata: makeMeta(linked) });
      const { upserts } = reconcileBookOrbitBooks({
        cards: [...cards].reverse(),
        library: [copy],
        now: 500,
      });
      expect(
        upserts.filter((b) => b.hash === 'moved-hash').map((b) => b.metadata?.bookOrbitSource),
      ).toEqual(['bookorbit:ebook:43:101']);
    });
  });

  describe('with two listed books holding the same file', () => {
    const cards = [
      makeCard({ id: 42, files: [{ id: 101, format: 'epub', role: 'primary', fileHash: 'same' }] }),
      makeCard({ id: 43, files: [{ id: 102, format: 'epub', role: 'primary', fileHash: 'same' }] }),
    ];

    it('keeps the entry with the book that holds it on later passes', () => {
      const entry = reconcileBookOrbitBooks({ cards, library: [], now: 500 }).upserts[0]!;
      const { upserts, tombstoneHashes } = reconcileBookOrbitBooks({
        cards,
        library: [entry],
        now: 600,
      });
      expect(upserts.map((b) => b.metadata?.bookOrbitSource)).toEqual([]);
      expect(tombstoneHashes).toEqual([]);
    });

    it('lists the file once', () => {
      const { upserts } = reconcileBookOrbitBooks({ cards, library: [], now: 500 });
      expect(upserts.map((b) => [b.hash, b.metadata?.bookOrbitSource])).toEqual([
        ['same', 'bookorbit:ebook:42:101'],
      ]);
    });
  });

  it('detaches a Readest Cloud book the server no longer has instead of deleting it', () => {
    const cloudBook = makeBook({
      uploadedAt: 300,
      syncedAt: 300,
      metadata: makeMeta({ bookOrbitSource: 'bookorbit:ebook:10:11' }),
    });
    const { upserts, tombstoneHashes } = reconcileBookOrbitBooks({
      cards: [],
      library: [cloudBook],
      now: 500,
    });
    expect(tombstoneHashes).toEqual([]);
    expect(upserts).toHaveLength(1);
    expect(upserts[0]!.metadata?.bookOrbitSource).toBeUndefined();
    expect(upserts[0]!.deletedAt).toBeNull();
  });
});

describe('BookOrbit bookshelf sync against the store', () => {
  const makeAppService = () =>
    ({
      exists: vi.fn(async () => true),
      loadLibraryBooks: vi.fn(async () => []),
      saveLibraryBooks: vi.fn(async () => {}),
      saveSettings: vi.fn(async () => {}),
    }) as unknown as AppService;

  const enableSync = () => {
    const settings = useSettingsStore.getState().settings ?? ({} as SystemSettings);
    useSettingsStore.setState({
      settings: {
        ...settings,
        bookorbit: { ...settings.bookorbit, enabled: true, syncLibrary: true, userkey: 'key' },
      } as SystemSettings,
    });
  };

  // What the shelf shows of a book the reader has downloaded (#9385).
  describe('with a downloaded book', () => {
    const at = (time: number) => new Date(time).toISOString();
    const linked = makeMeta({
      bookOrbitSource: 'bookorbit:ebook:42:101',
      bookOrbitFileHash: 'abc123hash',
    });
    const config: Partial<BookConfig> = {};
    const app = () =>
      ({ ...makeAppService(), loadBookConfig: vi.fn(async () => config) }) as unknown as AppService;
    const shelf = () => useLibraryStore.getState().library[0]!;
    /** Changes the book as the bookshelf does, then syncs. */
    const sync = async (change: Partial<Book> = {}) => {
      useLibraryStore.setState({ library: [{ ...shelf(), ...change }], libraryLoaded: true });
      await syncBookOrbitLibrary(app());
      return shelf();
    };
    const setBookOrbit = (patch: object) => {
      const { settings } = useSettingsStore.getState();
      useSettingsStore.setState({
        settings: { ...settings, bookorbit: { ...settings.bookorbit, ...patch } } as SystemSettings,
      });
    };

    beforeEach(() => {
      enableSync();
      setBookOrbit({
        userkey: 'key',
        apiKey: '',
        syncBookStates: true,
        syncProgress: true,
        strategy: 'prompt',
      });
      Object.assign(config, { location: 'epubcfi(/6/4)', updatedAt: 0, positionTime: undefined });
      server.setReadStatus.mockClear();
      server.getProgressTime.mockReset().mockResolvedValue(0);
      const book = makeBook({ downloadedAt: 50, progress: [80, 200], metadata: linked });
      useLibraryStore.setState({ library: [book], libraryLoaded: true });
      server.cards = [
        makeCard({ readingProgress: 40, readStatus: { status: 'unread', updatedAt: at(1000) } }),
      ];
    });
    const setServerStatus = (status: BookOrbitReadStatus, time: number) => {
      server.cards[0]!.readStatus = { status, updatedAt: at(time) };
    };

    it('takes a status that changed on the server', async () => {
      expect((await sync()).readingStatus).toBe('unread');
      setServerStatus('read', 2000);
      const finished = await sync();
      expect(finished.readingStatus).toBe('finished');
      expect(finished.readingStatusUpdatedAt).toBeGreaterThanOrEqual(2000);
      expect(server.setReadStatus).not.toHaveBeenCalled();
    });

    it('sends Unread, and only once', async () => {
      setServerStatus('reading', 1000);
      await sync();
      const unread = { readingStatus: 'unread', readingStatusUpdatedAt: 5000 } as const;
      expect(await sync(unread)).toMatchObject(unread);
      expect(server.setReadStatus.mock.calls).toEqual([[42, 'unread']]);
      setServerStatus('unread', 5001);
      await sync();
      expect(server.setReadStatus).toHaveBeenCalledTimes(1);
    });

    // Sent again after a restart otherwise, over what the server has by then.
    it('saves that a status was sent, also when nothing else changed', async () => {
      await sync();
      const finished = { readingStatus: 'finished', readingStatusUpdatedAt: 5000 } as const;
      useLibraryStore.setState({ library: [{ ...shelf(), ...finished }] });
      const appService = app();
      await syncBookOrbitLibrary(appService);
      const bookOrbitSeen = expect.objectContaining({ status: 'finished', statusAt: 5000 });
      expect(appService.saveLibraryBooks).toHaveBeenCalledWith([
        expect.objectContaining({ metadata: expect.objectContaining({ bookOrbitSeen }) }),
      ]);
    });

    // The server stamps a status again on every push of progress, and its clock can be ahead.
    it('sends a change over a status the server only stamped again', async () => {
      setServerStatus('reading', 1000);
      await sync();
      setServerStatus('reading', 9000);
      await sync({ readingStatus: 'finished', readingStatusUpdatedAt: 5000 });
      expect(server.setReadStatus.mock.calls).toEqual([[42, 'read']]);
      expect(shelf().readingStatus).toBe('finished');
    });

    it('sends a change again after a failed request', async () => {
      setServerStatus('reading', 1000);
      await sync();
      server.setReadStatus.mockRejectedValueOnce(new Error('offline'));
      await sync({ readingStatus: 'unread', readingStatusUpdatedAt: 5000 });
      expect(shelf().readingStatus).toBe('unread');
      await sync();
      expect(server.setReadStatus).toHaveBeenCalledTimes(2);
    });

    it('lets the later change win when both sides changed', async () => {
      await sync();
      setServerStatus('reading', 6000);
      await sync({ readingStatus: 'abandoned', readingStatusUpdatedAt: 5000 });
      expect(shelf().readingStatus).toBe('reading');
      setServerStatus('read', 7000);
      await sync({ readingStatus: 'unread', readingStatusUpdatedAt: 8000 });
      expect(shelf().readingStatus).toBe('unread');
      expect(server.setReadStatus.mock.calls).toEqual([[42, 'unread']]);
    });

    it('keeps a change made while the server answers, and sends it next', async () => {
      setServerStatus('reading', 1000);
      await sync();
      server.setReadStatus.mockImplementationOnce(async (_id, status) => {
        const onHold = { readingStatus: 'abandoned', readingStatusUpdatedAt: 5500 } as const;
        useLibraryStore.setState({ library: [{ ...shelf(), ...onHold }] });
        return { status, updatedAt: at(6000) };
      });
      await sync({ readingStatus: 'finished', readingStatusUpdatedAt: 5000 });
      expect(shelf().readingStatus).toBe('abandoned');
      setServerStatus('read', 6000);
      expect((await sync()).readingStatus).toBe('abandoned');
      expect(server.setReadStatus.mock.calls).toEqual([
        [42, 'read'],
        [42, 'abandoned'],
      ]);
    });

    it('sends the status of a linked book whose file has no hash yet', async () => {
      server.hashes = new Map();
      server.cards[0]!.files = [{ id: 101, format: 'epub', role: 'primary' }];
      const metadata = makeMeta({ bookOrbitSource: 'bookorbit:ebook:42:101' });
      await sync({ metadata });
      await sync({ readingStatus: 'finished', readingStatusUpdatedAt: 5000 });
      expect(server.setReadStatus.mock.calls).toEqual([[42, 'read']]);
    });

    /** A second book beside the first, both marked Finished since the last sync. */
    const finishTwoBooks = async () => {
      const other = {
        hash: 'other',
        metadata: { ...linked, bookOrbitSource: 'bookorbit:ebook:43:102' },
      };
      useLibraryStore.setState({ library: [shelf(), { ...shelf(), ...other }] });
      server.cards.push(
        makeCard({
          id: 43,
          readStatus: { status: 'unread', updatedAt: at(1000) },
          files: [{ id: 102, format: 'epub', role: 'primary', fileHash: 'other' }],
        }),
      );
      await syncBookOrbitLibrary(app());
      const finished = { readingStatus: 'finished', readingStatusUpdatedAt: 5000 } as const;
      const library = useLibraryStore.getState().library.map((book) => ({ ...book, ...finished }));
      useLibraryStore.setState({ library });
    };

    it.each([
      { enabled: false },
      { syncLibrary: false },
      { syncBookStates: false },
      { strategy: 'receive' },
      { apiKey: 'bok_other' },
    ])('stops sending once the settings change to %o', async (patch) => {
      await finishTwoBooks();
      server.setReadStatus.mockImplementationOnce(async (_id, status) => {
        setBookOrbit(patch);
        return { status, updatedAt: at(6000) };
      });
      await syncBookOrbitLibrary(app());
      expect(server.setReadStatus).toHaveBeenCalledTimes(1);
    });

    it('sends the status of every book that changed', async () => {
      await finishTwoBooks();
      await syncBookOrbitLibrary(app());
      expect(server.setReadStatus.mock.calls).toEqual([
        [42, 'read'],
        [43, 'read'],
      ]);
    });

    it('does not send a status that was changed while another was sent', async () => {
      await finishTwoBooks();
      server.setReadStatus.mockImplementationOnce(async (_id, status) => {
        const onHold = { readingStatus: 'abandoned', readingStatusUpdatedAt: 5500 } as const;
        const [first, second] = useLibraryStore.getState().library;
        useLibraryStore.setState({ library: [first!, { ...second!, ...onHold }] });
        return { status, updatedAt: at(6000) };
      });
      await syncBookOrbitLibrary(app());
      await syncBookOrbitLibrary(app());
      expect(server.setReadStatus.mock.calls).toEqual([
        [42, 'read'],
        [43, 'abandoned'],
      ]);
    });

    it('sends a status to the new account when it is replaced meanwhile', async () => {
      await sync();
      server.setReadStatus.mockImplementationOnce(async (_id, status) => {
        setBookOrbit({ apiKey: 'bok_other' });
        return { status, updatedAt: at(6000) };
      });
      await sync({ readingStatus: 'finished', readingStatusUpdatedAt: 5000 });
      setServerStatus('reading', 1000);
      expect((await sync()).readingStatus).toBe('finished');
      expect(server.setReadStatus).toHaveBeenCalledTimes(2);
    });

    it('sends its status and takes none with Send only', async () => {
      await sync();
      setBookOrbit({ strategy: 'send' });
      setServerStatus('read', 6000);
      expect((await sync()).readingStatus).toBe('unread');
      await sync({ readingStatus: 'abandoned', readingStatusUpdatedAt: 5000 });
      expect(shelf().readingStatus).toBe('abandoned');
      expect(server.setReadStatus.mock.calls).toEqual([[42, 'abandoned']]);
    });

    it.each([
      [{ strategy: 'send' }, undefined, undefined],
      [{ syncBookStates: false }, undefined, [40, 100]],
      [{ syncProgress: false }, 'finished', undefined],
    ])('fills in a missing status and progress, except with %o', async (patch, status, progress) => {
      setServerStatus('read', 1000);
      setBookOrbit(patch);
      const book = await sync({ progress: undefined });
      expect([book.readingStatus, book.progress]).toEqual([status, progress]);
      setBookOrbit({ strategy: 'prompt', syncBookStates: true, syncProgress: true });
      expect(await sync()).toMatchObject({ readingStatus: 'finished', progress: [40, 100] });
    });

    it('takes what changed on the server once Send only is switched off', async () => {
      await sync();
      setBookOrbit({ strategy: 'send' });
      setServerStatus('read', 6000);
      await sync();
      setBookOrbit({ strategy: 'silent' });
      expect((await sync()).readingStatus).toBe('finished');
    });

    it('takes a status and sends none with Receive only', async () => {
      await sync();
      setBookOrbit({ strategy: 'receive' });
      await sync({ readingStatus: 'abandoned', readingStatusUpdatedAt: 5000 });
      expect(server.setReadStatus).not.toHaveBeenCalled();
      setServerStatus('read', 6000);
      expect((await sync()).readingStatus).toBe('finished');
    });

    // The server dates a status it is sent today, so an old Finished stays here.
    it('does not send a status from before the first sync', async () => {
      const finished = { readingStatus: 'finished', readingStatusUpdatedAt: 5000 } as const;
      expect(await sync(finished)).toMatchObject(finished);
      expect(await sync()).toMatchObject(finished);
      expect(server.setReadStatus).not.toHaveBeenCalled();
    });

    it('leaves the status alone on both sides with Sync Reading Status off', async () => {
      await sync();
      setBookOrbit({ syncBookStates: false });
      setServerStatus('read', 2000);
      await sync();
      expect(shelf().readingStatus).toBe('unread');
      await sync({ readingStatus: 'reading', readingStatusUpdatedAt: 5000 });
      expect(shelf().readingStatus).toBe('reading');
      expect(server.setReadStatus).not.toHaveBeenCalled();
    });

    it('takes progress read later on another device, in the pages of this one', async () => {
      await sync();
      server.cards[0]!.readingProgress = 75;
      server.getProgressTime.mockResolvedValue(3000);
      config.updatedAt = 2000;
      expect((await sync()).progress).toEqual([150, 200]);
      expect(server.getProgressTime.mock.calls).toEqual([['abc123hash']]);
    });

    it('compares with the last page turn here, not with a note saved since', async () => {
      server.cards[0]!.readingProgress = 75;
      server.getProgressTime.mockResolvedValue(3000);
      const { location } = config;
      Object.assign(config, { updatedAt: 4000, positionTime: { location, at: 2000 } });
      expect((await sync()).progress).toEqual([150, 200]);
    });

    it('keeps a page turned here while the server is asked', async () => {
      server.cards[0]!.readingProgress = 75;
      server.getProgressTime.mockImplementationOnce(async () => {
        useLibraryStore.setState({ library: [{ ...shelf(), progress: [90, 200] }] });
        return 3000;
      });
      expect((await sync()).progress).toEqual([90, 200]);
    });

    it.each([
      [{ syncBookStates: false }, { readingStatus: 'unread', progress: [150, 200] }],
      [{ syncProgress: false }, { readingStatus: 'finished', progress: [80, 200] }],
      [{ strategy: 'send' }, { readingStatus: 'unread', progress: [80, 200] }],
    ])('follows the settings when they change to %o during a sync', async (patch, expected) => {
      await sync();
      setServerStatus('read', 2000);
      server.cards[0]!.readingProgress = 75;
      server.getProgressTime.mockImplementationOnce(async () => {
        setBookOrbit(patch);
        return 3000;
      });
      expect(await sync()).toMatchObject(expected);
    });

    // Without a saved config, loading one gives it the current time.
    it('takes progress for a copy that was never opened here', async () => {
      server.cards[0]!.readingProgress = 75;
      server.getProgressTime.mockResolvedValue(3000);
      Object.assign(config, { location: undefined, updatedAt: Date.now() });
      expect((await sync()).progress).toEqual([150, 200]);
    });

    it('keeps progress read later here, and asks the server once', async () => {
      server.cards[0]!.readingProgress = 75;
      server.getProgressTime.mockResolvedValue(3000);
      config.updatedAt = 4000;
      expect((await sync()).progress).toEqual([80, 200]);
      expect((await sync()).progress).toEqual([80, 200]);
      expect(server.getProgressTime).toHaveBeenCalledTimes(1);
    });

    it('does not ask about progress the reader pushed from here', async () => {
      server.cards[0]!.readingProgress = 40.6;
      expect((await sync()).progress).toEqual([80, 200]);
      expect(server.getProgressTime).not.toHaveBeenCalled();
    });

    it('asks again when the server could not say when it was read', async () => {
      server.cards[0]!.readingProgress = 75;
      server.getProgressTime.mockRejectedValueOnce(new Error('offline'));
      expect((await sync()).progress).toEqual([80, 200]);
      server.getProgressTime.mockResolvedValue(3000);
      expect((await sync()).progress).toEqual([150, 200]);
    });

    it.each([
      { syncProgress: false },
      { strategy: 'send' },
      { userkey: '' },
    ])('keeps its progress with %o', async (patch) => {
      setBookOrbit(patch);
      server.cards[0]!.readingProgress = 75;
      server.getProgressTime.mockResolvedValue(3000);
      expect((await sync()).progress).toEqual([80, 200]);
    });
  });

  it('refreshes the progress of a catalog entry whose status was changed here', async () => {
    enableSync();
    useLibraryStore.setState({ library: [], libraryLoaded: true });
    server.cards = [makeCard({ readingProgress: 10 })];
    await syncBookOrbitLibrary(makeAppService());
    const [entry] = useLibraryStore.getState().library;
    useLibraryStore.setState({
      library: [{ ...entry!, readingStatus: 'abandoned', readingStatusUpdatedAt: 5000 }],
    });
    server.cards[0]!.readingProgress = 60;
    await syncBookOrbitLibrary(makeAppService());
    expect(useLibraryStore.getState().library[0]).toMatchObject({
      progress: [60, 100],
      readingStatus: 'abandoned',
    });
  });

  it.each([
    'known',
    'new',
    'catalog',
    'duplicate',
    'status changed here',
  ])('keeps progress saved by another window (%s)', async (kind) => {
    enableSync();
    const hash = 'c3fb0267501e739bcaba03de24d1d974';
    const source = 'bookorbit:ebook:42:101';
    const stub = makeBook({
      hash: kind !== 'new' ? hash : md5(source),
      title: "Alice's Adventures in Wonderland",
      author: 'Lewis Carroll',
      progress: [5, 100],
      metadata: makeMeta({
        bookOrbitSource: source,
        bookOrbitFileHash: kind !== 'new' ? hash : undefined,
      }),
      ...(kind === 'status changed here'
        ? { readingStatus: 'abandoned', readingStatusUpdatedAt: 90 }
        : {}),
    });
    useLibraryStore.setState({ library: [stub], libraryLoaded: true });
    server.cards = [
      makeCard({
        title: stub.title,
        authors: [stub.author],
        readingProgress: 12,
        files: [{ id: 101, format: 'epub', role: 'primary' }],
      }),
    ];
    server.hashes = new Map([[101, hash]]);
    const app = makeAppService();
    const downloadedAt = kind === 'catalog' ? undefined : 150;
    const newer: Book = {
      ...stub,
      downloadedAt,
      updatedAt: 200,
      progress: [37, 100],
      readingStatus: 'finished',
    };
    app.loadLibraryBooks = async () => {
      if (kind !== 'duplicate') return [newer];
      useLibraryStore.setState({ library: [newer, { ...stub, deletedAt: 110 }] });
      return [stub];
    };
    await syncBookOrbitLibrary(app);
    expect(app.saveLibraryBooks).toHaveBeenCalledWith([
      expect.objectContaining({
        hash: stub.hash,
        deletedAt: null,
        downloadedAt,
        readingStatus: 'finished',
        progress: [37, 100],
      }),
    ]);
  });

  it('keys a new entry by the file hash from the catalog, so a local copy is not listed twice', async () => {
    enableSync();
    const localBook = makeBook({ downloadedAt: 50 });
    useLibraryStore.setState({ library: [localBook], libraryLoaded: true });
    server.cards = [makeCard({ files: [{ id: 101, format: 'epub', role: 'primary' }] })];
    server.hashes = new Map([[101, localBook.hash]]);

    await syncBookOrbitLibrary(makeAppService());

    const library = useLibraryStore.getState().library;
    expect(library.map((b) => b.hash)).toEqual([localBook.hash]);
    expect(library[0]!.metadata?.bookOrbitSource).toBe('bookorbit:ebook:42:101');
    expect(library[0]!.downloadedAt).toBe(50);
  });

  it('lists a replaced file under its own hash while the entry has no copy yet', async () => {
    enableSync();
    const stub = makeBook({
      hash: 'old-file-hash',
      metadata: makeMeta({ bookOrbitSource: 'bookorbit:ebook:42:101' }),
    });
    useLibraryStore.setState({ library: [stub], libraryLoaded: true });
    server.cards = [makeCard({ files: [{ id: 102, format: 'epub', role: 'primary' }] })];
    server.hashes = new Map([[102, 'new-file-hash']]);

    await syncBookOrbitLibrary(makeAppService());

    const live = useLibraryStore.getState().library.filter((b) => !b.deletedAt);
    expect(live.map((b) => [b.hash, b.metadata?.bookOrbitSource])).toEqual([
      ['new-file-hash', 'bookorbit:ebook:42:102'],
    ]);
  });

  it('saves a download on the next refresh after Android denied the local write', async () => {
    const { BaseAppService } = await import('@/services/appService');
    const storage = await import('@/services/libraryService');
    const write = vi.spyOn(storage, 'saveLibraryBooks').mockResolvedValue(undefined);
    try {
      enableSync();
      const app: AppService = Object.assign(
        Object.create(BaseAppService.prototype),
        makeAppService(),
        {
          isAndroidApp: true,
          storagePermissionRequested: true,
          saveLibraryBooks: BaseAppService.prototype.saveLibraryBooks,
        },
      );
      useLibraryStore.setState({ library: [], libraryLoaded: true });
      server.cards = [
        makeCard({ title: "Alice's Adventures in Wonderland", authors: ['Lewis Carroll'] }),
      ];
      await syncBookOrbitLibrary(app);
      const { library, updateBook } = useLibraryStore.getState();
      const downloaded = { ...library[0]!, downloadedAt: Date.now() };
      write.mockRejectedValueOnce(new Error('EACCES'));
      await updateBook({ getAppService: async () => app }, downloaded);
      await app.saveLibraryBooks([]);
      write.mockClear();
      write.mockRejectedValueOnce(new Error('Storage unavailable'));
      await expect(syncBookOrbitLibrary(app)).rejects.toThrow('Storage unavailable');
      await syncBookOrbitLibrary(app);
      expect(write.mock.calls[0]?.[1]).toEqual([downloaded]);
      expect(write.mock.calls[1]?.[1]).toEqual([downloaded]);
      await syncBookOrbitLibrary(app);
      expect(write).toHaveBeenCalledTimes(2);
    } finally {
      write.mockRestore();
    }
  });

  it('reads the catalog only while a listed file is new to the shelf', async () => {
    enableSync();
    useLibraryStore.setState({ library: [], libraryLoaded: true });
    server.cards = [
      makeCard({ files: [{ id: 101, format: 'epub', role: 'primary' }] }),
      makeCard({ id: 43, files: [{ id: 103, format: 'mp3', role: 'primary' }] }),
    ];
    server.hashes = new Map([[101, 'file-hash']]);
    server.manifestReads = 0;

    await syncBookOrbitLibrary(makeAppService());
    await syncBookOrbitLibrary(makeAppService());

    expect(server.manifestReads).toBe(1);
  });

  it('reads the hashes of new books over the REST API without a KOReader login', async () => {
    enableSync();
    const { settings } = useSettingsStore.getState();
    useSettingsStore.setState({
      settings: {
        ...settings,
        bookorbit: { ...settings.bookorbit, userkey: '', apiKey: 'bok_key' },
      },
    });
    const known = makeBook({
      hash: 'known-hash',
      metadata: makeMeta({
        bookOrbitSource: 'bookorbit:ebook:43:103',
        bookOrbitFileHash: 'known-hash',
      }),
    });
    useLibraryStore.setState({ library: [known], libraryLoaded: true });
    server.cards = [
      makeCard({ files: [{ id: 101, format: 'epub', role: 'primary' }] }),
      makeCard({ id: 43, files: [{ id: 103, format: 'epub', role: 'primary' }] }),
    ];
    server.hashes = new Map([[101, 'file-hash']]);
    server.manifestReads = 0;

    await syncBookOrbitLibrary(makeAppService());

    expect(server.manifestReads).toBe(0);
    expect(server.getFileHashes.mock.calls).toEqual([[[42]]]);
    expect(
      useLibraryStore
        .getState()
        .library.map((b) => b.hash)
        .sort(),
    ).toEqual(['file-hash', 'known-hash']);
  });

  // The listing has no hash, only the size, for a file the server rewrote (#9996).
  describe('with a listed file whose size changed', () => {
    const listed = (sizeBytes: number) => [
      makeCard({ files: [{ id: 101, format: 'epub', role: 'primary', sizeBytes }] }),
    ];
    const entry = (overrides: Partial<Book> = {}, size?: number) =>
      makeBook({
        hash: 'old-hash',
        metadata: makeMeta({
          bookOrbitSource: 'bookorbit:ebook:42:101',
          bookOrbitFileHash: 'old-hash',
          bookOrbitSeen: { size },
        }),
        ...overrides,
      });
    const sync = async (sizeBytes: number, library?: Book[]) => {
      if (library) useLibraryStore.setState({ library, libraryLoaded: true });
      server.cards = listed(sizeBytes);
      server.getFileHashes.mockClear();
      await syncBookOrbitLibrary(makeAppService());
      return useLibraryStore.getState().library.filter((b) => !b.deletedAt);
    };

    beforeEach(() => {
      enableSync();
      const { settings } = useSettingsStore.getState();
      useSettingsStore.setState({
        settings: {
          ...settings,
          bookorbit: { ...settings.bookorbit, userkey: '', apiKey: 'bok_key' },
        },
      });
      server.hashes = new Map([[101, 'new-hash']]);
    });

    it('asks for its hash once and offers the update', async () => {
      const [book] = await sync(2000, [entry({ downloadedAt: 50 }, 1000)]);
      expect(server.getFileHashes.mock.calls).toEqual([[[42]]]);
      expect(book).toMatchObject({ hash: 'old-hash', metadata: { bookOrbitUpdate: true } });
      await sync(2000);
      expect(server.getFileHashes).not.toHaveBeenCalled();
    });

    it('asks again while the server has no hash for it', async () => {
      server.hashes = new Map();
      await sync(2000, [entry({ downloadedAt: 50 }, 1000)]);
      server.hashes = new Map([[101, 'new-hash']]);
      const [book] = await sync(2000);
      expect(server.getFileHashes).toHaveBeenCalledTimes(1);
      expect(book!.metadata?.bookOrbitUpdate).toBe(true);
    });

    it('lists the new file for an entry without a copy', async () => {
      const books = await sync(2000, [entry({}, 1000)]);
      expect(books.map((b) => b.hash)).toEqual(['new-hash']);
    });

    // Listed by a version that didn't keep the size.
    it('checks a downloaded book once when its size was never seen, and no others', async () => {
      await sync(2000, [entry()]);
      expect(server.getFileHashes).not.toHaveBeenCalled();
      const [book] = await sync(2000, [entry({ downloadedAt: 50 })]);
      expect(server.getFileHashes).toHaveBeenCalledTimes(1);
      expect(book!.metadata?.bookOrbitUpdate).toBe(true);
    });
  });

  it('keeps each entry under its file hash on a pass that does not read the catalog', async () => {
    enableSync();
    const stub = makeBook({
      hash: 'file-hash',
      metadata: makeMeta({
        bookOrbitSource: 'bookorbit:ebook:42:101',
        bookOrbitFileHash: 'file-hash',
      }),
    });
    const linked = makeBook({
      hash: 'local-hash',
      downloadedAt: 200,
      metadata: makeMeta({
        bookOrbitSource: 'bookorbit:ebook:43:102',
        bookOrbitFileHash: 'local-hash',
      }),
    });
    useLibraryStore.setState({ library: [stub, linked], libraryLoaded: true });
    server.cards = [
      makeCard({ files: [{ id: 101, format: 'epub', role: 'primary' }] }),
      makeCard({ id: 43, files: [{ id: 102, format: 'epub', role: 'primary' }] }),
    ];
    server.hashes = new Map();
    server.manifestReads = 0;

    await syncBookOrbitLibrary(makeAppService());

    const live = useLibraryStore.getState().library.filter((b) => !b.deletedAt);
    expect(live.map((b) => [b.hash, b.metadata?.bookOrbitSource])).toEqual([
      ['file-hash', 'bookorbit:ebook:42:101'],
      ['local-hash', 'bookorbit:ebook:43:102'],
    ]);
    expect(server.manifestReads).toBe(0);
  });

  it('moves an entry listed before the server had its hash to the file hash', async () => {
    enableSync();
    const stub = makeBook({
      hash: 'source-hash',
      metadata: makeMeta({ bookOrbitSource: 'bookorbit:ebook:42:101' }),
    });
    useLibraryStore.setState({ library: [stub], libraryLoaded: true });
    server.cards = [makeCard({ files: [{ id: 101, format: 'epub', role: 'primary' }] })];
    server.hashes = new Map([[101, 'file-hash']]);

    await syncBookOrbitLibrary(makeAppService());

    const live = useLibraryStore.getState().library.filter((b) => !b.deletedAt);
    expect(live.map((b) => b.hash)).toEqual(['file-hash']);
  });

  describe('with an older removed entry for the same book', () => {
    const live = () =>
      makeBook({
        hash: 'file-hash',
        metadata: makeMeta({
          bookOrbitSource: 'bookorbit:ebook:42:101',
          bookOrbitFileHash: 'file-hash',
        }),
      });
    const removed = () =>
      makeBook({
        hash: 'source-hash',
        deletedAt: 300,
        metadata: makeMeta({ bookOrbitSource: 'bookorbit:ebook:42:101' }),
      });

    it('reuses the live entry hash instead of reading the catalog', async () => {
      enableSync();
      useLibraryStore.setState({ library: [live(), removed()], libraryLoaded: true });
      server.cards = [makeCard({ files: [{ id: 101, format: 'epub', role: 'primary' }] })];
      server.hashes = new Map([[101, 'file-hash']]);
      server.manifestReads = 0;

      await syncBookOrbitLibrary(makeAppService());

      expect(server.manifestReads).toBe(0);
    });

    it('removes the live entry when the server no longer lists the book', async () => {
      enableSync();
      useLibraryStore.setState({ library: [live(), removed()], libraryLoaded: true });
      server.cards = [];

      await syncBookOrbitLibrary(makeAppService());

      const kept = useLibraryStore.getState().library.filter((b) => !b.deletedAt);
      expect(kept.map((b) => b.hash)).toEqual([]);
    });
  });

  it('keeps a downloaded entry linked when the server first reports its file hash', async () => {
    enableSync();
    const downloaded = makeBook({
      hash: 'source-hash',
      downloadedAt: 200,
      metadata: makeMeta({ bookOrbitSource: 'bookorbit:ebook:42:101' }),
    });
    useLibraryStore.setState({ library: [downloaded], libraryLoaded: true });
    server.cards = [makeCard({ files: [{ id: 101, format: 'epub', role: 'primary' }] })];
    server.hashes = new Map([[101, 'file-hash']]);

    await syncBookOrbitLibrary(makeAppService());

    const live = useLibraryStore.getState().library.filter((b) => !b.deletedAt);
    expect(live.map((b) => [b.hash, b.metadata?.bookOrbitSource])).toEqual([
      ['source-hash', 'bookorbit:ebook:42:101'],
    ]);
  });

  // The credentials can be replaced without disconnecting (#9384).
  it.each([
    { username: 'bob' },
    { userkey: 'other' },
    { apiKey: 'bok_other' },
  ])('drops a running sync once the account changes to %o', async (account) => {
    enableSync();
    useLibraryStore.setState({ library: [], libraryLoaded: true });
    server.cards = [makeCard()];
    const app = makeAppService();
    app.exists = async () => {
      const { settings } = useSettingsStore.getState();
      useSettingsStore.setState({
        settings: { ...settings, bookorbit: { ...settings.bookorbit, ...account } },
      });
      return true;
    };
    await syncBookOrbitLibrary(app);
    expect(useLibraryStore.getState().library).toEqual([]);
    expect(app.saveLibraryBooks).not.toHaveBeenCalled();

    await syncBookOrbitLibrary(makeAppService());
    expect(useLibraryStore.getState().library).toHaveLength(1);
  });

  it('keeps Readest Cloud books when sync is turned off', async () => {
    const cloudBook = makeBook({
      hash: 'cloud-1',
      uploadedAt: 300,
      syncedAt: 300,
      metadata: makeMeta({ bookOrbitSource: 'bookorbit:ebook:10:11' }),
    });
    const stub = makeBook({
      hash: 'stub-1',
      metadata: makeMeta({ bookOrbitSource: 'bookorbit:ebook:20:21' }),
    });
    useLibraryStore.setState({ library: [cloudBook, stub], libraryLoaded: true });

    await removeBookOrbitLibraryBooks(makeAppService());

    const byHash = new Map(useLibraryStore.getState().library.map((b) => [b.hash, b]));
    expect(byHash.get('cloud-1')!.deletedAt).toBeNull();
    expect(byHash.get('cloud-1')!.metadata?.bookOrbitSource).toBeUndefined();
    expect(byHash.get('stub-1')!.deletedAt).not.toBeNull();
  });
});

describe('BookOrbit bookshelf download auto-pairing', () => {
  beforeEach(() => {
    server.fetchBookFile.mockReset();
    server.getManifest.mockReset();
    server.mockOpen.mockReset();
  });

  const makeManifest = (bookId = 42): BookOrbitManifest => ({
    schema: MANIFEST_SCHEMA,
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    revision: 'a'.repeat(64),
    book: { id: bookId, title: 'Sample Novel', authors: ['Alice Author'], narrators: [] },
    assets: [
      {
        assetId: 'aud_0',
        sequence: 0,
        format: 'm4b',
        durationMs: 120_000,
        sizeBytes: 1024,
        etag: 'etag-0',
      },
    ],
    chapters: [
      {
        id: 'ch_1',
        title: 'Chapter 1',
        assetId: 'aud_0',
        sequence: 0,
        startMs: 0,
        endMs: 120_000,
        assetOffsetMs: 0,
      },
    ],
  });

  const makeDownloadAppService = (initialConfig: Partial<BookConfig> = {}) => {
    const saveBookConfig = vi.fn().mockResolvedValue(undefined);
    const loadBookContent = vi.fn().mockResolvedValue({ file: new File(['epub'], 'sample.epub') });
    const appService = {
      createDir: vi.fn().mockResolvedValue(undefined),
      writeFile: vi.fn().mockResolvedValue(undefined),
      loadBookConfig: vi.fn().mockResolvedValue({
        updatedAt: 1,
        viewSettings: {},
        ...initialConfig,
      }),
      saveBookConfig,
      loadBookContent,
      resolveNativeBookFilePath: vi.fn().mockResolvedValue(null),
    } as unknown as AppService;
    return { appService, saveBookConfig, loadBookContent };
  };

  it('tracks audiobook availability from card files and strips it on detach', () => {
    const { upserts: paired } = reconcileBookOrbitBooks({
      cards: [
        makeCard({
          files: [
            { id: 101, format: 'epub', role: 'primary', fileHash: 'abc123hash' },
            { id: 102, format: 'm4b', role: 'content' },
          ],
        }),
      ],
      library: [],
      now: 1000,
    });
    expect(paired[0]!.metadata?.bookOrbitHasAudiobook).toBe(true);

    // Removing the audio file on the server clears the flag on the next sync.
    const { upserts: ebookOnly } = reconcileBookOrbitBooks({
      cards: [
        makeCard({ files: [{ id: 101, format: 'epub', role: 'primary', fileHash: 'abc123hash' }] }),
      ],
      library: [paired[0]!],
      now: 2000,
    });
    expect(ebookOnly[0]!.metadata?.bookOrbitHasAudiobook).toBeUndefined();
    expect(ebookOnly[0]!.updatedAt).toBe(paired[0]!.updatedAt);

    // Detaching a downloaded book strips bookOrbitHasAudiobook along with bookOrbitSource.
    const downloaded = { ...paired[0]!, downloadedAt: 1500 };
    const { upserts: detached } = reconcileBookOrbitBooks({
      cards: [],
      library: [downloaded],
      now: 3000,
    });
    expect(detached[0]!.metadata?.bookOrbitHasAudiobook).toBeUndefined();
  });

  it('updates bookOrbitHasAudiobook on false -> true transitions even when metadata is locally edited, and ignores supplement audio', () => {
    // Supplement audio files are not audiobook content assets.
    const { upserts: supplementOnly } = reconcileBookOrbitBooks({
      cards: [
        makeCard({
          files: [
            { id: 101, format: 'epub', role: 'primary', fileHash: 'abc123hash' },
            { id: 103, format: 'mp3', role: 'supplement' },
          ],
        }),
      ],
      library: [],
      now: 1000,
    });
    expect(supplementOnly[0]!.metadata?.bookOrbitHasAudiobook).toBeUndefined();

    // Existing ebook-only book with local metadata edits gains a content audio file later.
    const edited = { ...supplementOnly[0]!, metadataUpdatedAt: 1500 };
    const { upserts: gainedAudio } = reconcileBookOrbitBooks({
      cards: [
        makeCard({
          files: [
            { id: 101, format: 'epub', role: 'primary', fileHash: 'abc123hash' },
            { id: 104, format: ' MP3 ', role: 'content' },
          ],
        }),
      ],
      library: [edited],
      now: 2000,
    });
    expect(gainedAudio[0]!.metadata?.bookOrbitHasAudiobook).toBe(true);
    expect(gainedAudio[0]!.updatedAt).toBe(edited.updatedAt);
  });

  it('strips bookOrbitHasAudiobook when removing BookOrbit library books from a downloaded copy', async () => {
    const ownedCopy = makeBook({
      hash: 'owned-paired',
      downloadedAt: 1000,
      metadata: makeMeta({
        bookOrbitSource: 'bookorbit:ebook:42:101',
        bookOrbitHasAudiobook: true,
      }),
    });
    useLibraryStore.setState({ library: [ownedCopy], libraryLoaded: true });
    const saveLibraryBooks = vi.fn().mockResolvedValue(undefined);

    await removeBookOrbitLibraryBooks({ saveLibraryBooks } as unknown as AppService);

    const remaining = useLibraryStore.getState().library.find((b) => b.hash === 'owned-paired');
    expect(remaining?.deletedAt).toBeNull();
    expect(remaining?.metadata?.bookOrbitSource).toBeUndefined();
    expect(remaining?.metadata?.bookOrbitHasAudiobook).toBeUndefined();
  });

  it('auto-pairs the BookOrbit audiobook and enables narration on ebook download', async () => {
    server.fetchBookFile.mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3])));
    server.getManifest.mockResolvedValueOnce(makeManifest(42));
    const destroy = vi.fn();
    server.mockOpen.mockResolvedValueOnce({
      book: { toc: [{ label: 'Chapter 1', href: 'ch1.xhtml' }], destroy },
    });

    const { appService, saveBookConfig } = makeDownloadAppService();
    const book = makeBook({
      metadata: makeMeta({
        bookOrbitSource: 'bookorbit:ebook:42:101',
        bookOrbitHasAudiobook: true,
      }),
    });

    const ok = await downloadBookOrbitEbook(appService, book);

    expect(ok).toBe(true);
    expect(server.fetchBookFile).toHaveBeenCalledWith(101);
    expect(server.getManifest).toHaveBeenCalledWith(42);
    expect(book.downloadedAt).toBeDefined();
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(saveBookConfig).toHaveBeenCalledTimes(1);
    const [, savedConfig] = saveBookConfig.mock.calls[0]!;
    expect(savedConfig.audiobook?.source).toMatchObject({ kind: 'bookorbit', bookId: 42 });
    expect(savedConfig.audiobook?.mappings).toEqual([
      { ebookChapterId: 'ch1.xhtml', audioChapterId: 'ch_1' },
    ]);
    expect(savedConfig.viewSettings?.ttsUseNarration).toBe(true);
  });

  it('preserves an existing audiobook pairing when re-downloading', async () => {
    server.fetchBookFile.mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3])));
    server.getManifest.mockClear();

    const { appService, saveBookConfig, loadBookContent } = makeDownloadAppService({
      audiobook: { version: 1 } as BookConfig['audiobook'],
    });
    const book = makeBook({
      metadata: makeMeta({
        bookOrbitSource: 'bookorbit:ebook:42:101',
        bookOrbitHasAudiobook: true,
      }),
    });

    const ok = await downloadBookOrbitEbook(appService, book);

    expect(ok).toBe(true);
    expect(loadBookContent).not.toHaveBeenCalled();
    expect(server.getManifest).not.toHaveBeenCalled();
    expect(saveBookConfig).not.toHaveBeenCalled();
  });

  it('skips auto-pairing for ebook-only books without querying the manifest', async () => {
    server.fetchBookFile.mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3])));
    server.getManifest.mockClear();

    const { appService, saveBookConfig, loadBookContent } = makeDownloadAppService();
    const book = makeBook({
      metadata: makeMeta({
        bookOrbitSource: 'bookorbit:ebook:42:101',
      }),
    });

    const ok = await downloadBookOrbitEbook(appService, book);

    expect(ok).toBe(true);
    expect(loadBookContent).not.toHaveBeenCalled();
    expect(server.getManifest).not.toHaveBeenCalled();
    expect(saveBookConfig).not.toHaveBeenCalled();
  });

  it('still completes the ebook download when fetching the audiobook manifest fails', async () => {
    server.fetchBookFile.mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3])));
    server.getManifest.mockRejectedValueOnce(new Error('BookOrbit GET manifest failed: 503'));
    const destroy = vi.fn();
    server.mockOpen.mockResolvedValueOnce({
      book: { toc: [{ label: 'Chapter 1', href: 'ch1.xhtml' }], destroy },
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const { appService, saveBookConfig } = makeDownloadAppService();
      const book = makeBook({
        metadata: makeMeta({
          bookOrbitSource: 'bookorbit:ebook:42:101',
          bookOrbitHasAudiobook: true,
        }),
      });

      const ok = await downloadBookOrbitEbook(appService, book);

      expect(ok).toBe(true);
      expect(book.downloadedAt).toBeDefined();
      expect(saveBookConfig).not.toHaveBeenCalled();
      expect(destroy).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('skips auto-pairing for non-EPUB formats even when bookOrbitHasAudiobook is set', async () => {
    server.fetchBookFile.mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3])));

    const { appService, saveBookConfig, loadBookContent } = makeDownloadAppService();
    const pdfBook = makeBook({
      format: 'PDF',
      metadata: makeMeta({
        bookOrbitSource: 'bookorbit:ebook:42:101',
        bookOrbitHasAudiobook: true,
      }),
    });

    const ok = await downloadBookOrbitEbook(appService, pdfBook);

    expect(ok).toBe(true);
    expect(pdfBook.downloadedAt).toBeDefined();
    expect(loadBookContent).not.toHaveBeenCalled();
    expect(server.getManifest).not.toHaveBeenCalled();
    expect(saveBookConfig).not.toHaveBeenCalled();
  });

  it('completes the ebook download when the audiobook manifest request stalls past the deadline', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      server.fetchBookFile.mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3])));
      server.getManifest.mockReturnValueOnce(new Promise(() => {}));
      const destroy = vi.fn();
      server.mockOpen.mockResolvedValueOnce({
        book: { toc: [{ label: 'Chapter 1', href: 'ch1.xhtml' }], destroy },
      });

      const { appService, saveBookConfig } = makeDownloadAppService();
      const book = makeBook({
        metadata: makeMeta({
          bookOrbitSource: 'bookorbit:ebook:42:101',
          bookOrbitHasAudiobook: true,
        }),
      });

      let settled = false;
      const pending = downloadBookOrbitEbook(appService, book).finally(() => {
        settled = true;
      });
      // The deadline starts with the manifest request, after autoPair's dynamic import.
      await vi.waitFor(() => expect(server.getManifest).toHaveBeenCalledWith(42));
      await vi.advanceTimersByTimeAsync(15_000);
      expect(settled, 'the download should finish once the manifest deadline passes').toBe(true);
      const ok = await pending;

      expect(ok).toBe(true);
      expect(book.downloadedAt).toBeDefined();
      expect(destroy).toHaveBeenCalledTimes(1);
      expect(saveBookConfig).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('migrates a valid BookOrbit audiobook pairing onto a copy of the new file when an EPUB is replaced', async () => {
    const settings = useSettingsStore.getState().settings ?? ({} as SystemSettings);
    useSettingsStore.setState({
      settings: {
        ...settings,
        bookorbit: { ...settings.bookorbit, enabled: true, syncLibrary: true },
      } as SystemSettings,
    });

    const oldBook = makeBook({
      hash: 'old-epub-hash',
      downloadedAt: 200,
      metadata: makeMeta({
        bookOrbitSource: 'bookorbit:ebook:42:101',
        bookOrbitFileHash: 'old-epub-hash',
        bookOrbitHasAudiobook: true,
      }),
    });
    const newCopy = makeBook({ hash: 'new-epub-hash', downloadedAt: 300 });
    useLibraryStore.setState({ library: [oldBook, newCopy], libraryLoaded: true });

    server.cards = [
      makeCard({
        id: 42,
        files: [
          { id: 102, format: 'epub', role: 'primary' },
          { id: 201, format: 'm4b', role: 'content' },
        ],
      }),
    ];
    server.hashes = new Map([[102, 'new-epub-hash']]);

    const existingPairing = {
      version: 1 as const,
      title: 'Sample Novel',
      files: [{ id: 'bookorbit', name: 'Sample Novel', path: 'bookorbit://42', duration: 120 }],
      chapters: [{ id: 'ch_1', fileId: 'bookorbit', label: 'Chapter 1', start: 0, end: 120 }],
      mappings: [{ ebookChapterId: 'ch1.xhtml', audioChapterId: 'ch_1' }],
      createdAt: 100,
      source: {
        kind: 'bookorbit' as const,
        bookId: 42,
        tracks: [
          {
            index: 0,
            startOffset: 0,
            duration: 120,
            contentUrl: '/api/v1/audiobooks/42/assets/aud_0/content',
          },
        ],
      },
    };
    const configs = new Map<string, BookConfig>([
      [
        'old-epub-hash',
        {
          updatedAt: 50,
          audiobook: existingPairing,
          viewSettings: { ttsUseNarration: false },
        } as BookConfig,
      ],
    ]);
    const saveBookConfig = vi.fn(async (target: Book, config: BookConfig) => {
      configs.set(target.hash, config);
    });
    const appService = {
      exists: vi.fn(async () => true),
      saveLibraryBooks: vi.fn(async () => {}),
      saveSettings: vi.fn(async () => {}),
      loadBookConfig: vi.fn(async (target: Book) => {
        return configs.get(target.hash) ?? ({ updatedAt: 0, viewSettings: {} } as BookConfig);
      }),
      saveBookConfig,
    } as unknown as AppService;

    await syncBookOrbitLibrary(appService);

    expect(saveBookConfig).toHaveBeenCalledTimes(1);
    const [savedBook, savedConfig] = saveBookConfig.mock.calls[0]!;
    expect(savedBook.hash).toBe('new-epub-hash');
    expect(savedConfig.audiobook).toEqual(existingPairing);
    expect(savedConfig.viewSettings?.ttsUseNarration).toBe(false);
  });

  it('re-validates and refreshes a 0s BookOrbit pairing on subsequent library syncs once valid duration is available', async () => {
    const settings = useSettingsStore.getState().settings ?? ({} as SystemSettings);
    useSettingsStore.setState({
      settings: {
        ...settings,
        bookorbit: { ...settings.bookorbit, enabled: true, syncLibrary: true },
      } as SystemSettings,
    });

    const downloaded = makeBook({
      hash: 'paired-hash',
      downloadedAt: 200,
      metadata: makeMeta({
        bookOrbitSource: 'bookorbit:ebook:42:101',
        bookOrbitFileHash: 'paired-hash',
        bookOrbitHasAudiobook: true,
      }),
    });
    useLibraryStore.setState({ library: [downloaded], libraryLoaded: true });

    server.cards = [
      makeCard({
        id: 42,
        files: [
          { id: 101, format: 'epub', role: 'primary' },
          { id: 201, format: 'm4b', role: 'content' },
        ],
      }),
    ];
    server.hashes = new Map();
    server.getManifest.mockResolvedValueOnce(makeManifest(42));
    const destroy = vi.fn();
    server.mockOpen.mockResolvedValueOnce({
      book: { toc: [{ label: 'Chapter 1', href: 'ch1.xhtml' }], destroy },
    });

    const staleZeroPairing = {
      version: 1 as const,
      title: 'Sample Novel',
      files: [{ id: 'bookorbit', name: 'Sample Novel', path: 'bookorbit://42', duration: 0 }],
      chapters: [{ id: 'ch_1', fileId: 'bookorbit', label: 'Chapter 1', start: 0, end: 0 }],
      mappings: [{ ebookChapterId: 'ch1.xhtml', audioChapterId: 'ch_1' }],
      createdAt: 100,
      source: {
        kind: 'bookorbit' as const,
        bookId: 42,
        tracks: [
          {
            index: 0,
            startOffset: 0,
            duration: 0,
            contentUrl: '/api/v1/audiobooks/42/assets/aud_0/content',
          },
        ],
      },
    };
    const { appService, saveBookConfig } = makeDownloadAppService({
      audiobook: staleZeroPairing,
    });
    Object.assign(appService, {
      exists: vi.fn(async () => true),
      saveLibraryBooks: vi.fn(async () => {}),
      saveSettings: vi.fn(async () => {}),
    });

    await syncBookOrbitLibrary(appService);

    expect(server.getManifest).toHaveBeenCalledWith(42);
    expect(saveBookConfig).toHaveBeenCalledTimes(1);
    const [, savedConfig] = saveBookConfig.mock.calls[0]!;
    expect(savedConfig.audiobook?.files[0]?.duration).toBe(120);
    expect(savedConfig.audiobook?.source?.tracks[0]?.duration).toBe(120);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  // Unpairing leaves no trace in the config, so a sync that paired every
  // unpaired book would undo it within minutes.
  it('does not pair a downloaded book that has no pairing on a library sync', async () => {
    const settings = useSettingsStore.getState().settings ?? ({} as SystemSettings);
    useSettingsStore.setState({
      settings: {
        ...settings,
        bookorbit: { ...settings.bookorbit, enabled: true, syncLibrary: true },
      } as SystemSettings,
    });
    useLibraryStore.setState({
      library: [
        makeBook({
          hash: 'unpaired-hash',
          downloadedAt: 200,
          metadata: makeMeta({
            bookOrbitSource: 'bookorbit:ebook:42:101',
            bookOrbitFileHash: 'unpaired-hash',
            bookOrbitHasAudiobook: true,
          }),
        }),
      ],
      libraryLoaded: true,
    });
    server.cards = [
      makeCard({
        id: 42,
        files: [
          { id: 101, format: 'epub', role: 'primary' },
          { id: 201, format: 'm4b', role: 'content' },
        ],
      }),
    ];
    server.hashes = new Map();
    server.getManifest.mockClear();
    const { appService, saveBookConfig, loadBookContent } = makeDownloadAppService();
    Object.assign(appService, {
      exists: vi.fn(async () => true),
      saveLibraryBooks: vi.fn(async () => {}),
      saveSettings: vi.fn(async () => {}),
    });

    await syncBookOrbitLibrary(appService);

    expect(server.getManifest).not.toHaveBeenCalled();
    expect(loadBookContent).not.toHaveBeenCalled();
    expect(saveBookConfig).not.toHaveBeenCalled();
  });
});
