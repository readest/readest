// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { Book } from '@/types/book';
import type { OPDSCatalog } from '@/types/opds';
import type { SystemSettings } from '@/types/settings';

const saveLibraryBooks = vi.fn<(books: Book[]) => Promise<void>>(async () => {});
const appService = { saveLibraryBooks, isIOSApp: false };

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService }),
}));
let currentUser: { id: string } | null = null;
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: currentUser }),
}));
const translate = (key: string) => key;
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => translate,
}));
vi.mock('@/services/transferManager', () => ({
  transferManager: { queueUpload: vi.fn(), waitUntilReady: vi.fn(async () => {}) },
}));
vi.mock('@/hooks/useTransferQueue', () => ({ useTransferManager: vi.fn() }));
vi.mock('@/services/opds', () => ({
  syncSubscribedCatalogs: vi.fn(),
}));

import { syncSubscribedCatalogs } from '@/services/opds';
import { transferManager } from '@/services/transferManager';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useOPDSBackgroundRefresh, useOPDSSubscriptions } from '@/hooks/useOPDSSubscriptions';

const mockedSync = vi.mocked(syncSubscribedCatalogs);
const mockedQueueUpload = vi.mocked(transferManager.queueUpload);

const makeBook = (hash: string, overrides: Partial<Book> = {}): Book =>
  ({
    hash,
    format: 'EPUB',
    title: `Book ${hash}`,
    sourceTitle: `Book ${hash}`,
    author: 'Author',
    createdAt: 1000,
    updatedAt: 1000,
    uploadedAt: null,
    downloadedAt: 1000,
    deletedAt: null,
    ...overrides,
  }) as Book;

const catalog = {
  id: 'cat-1',
  name: 'Feed',
  url: 'https://opds.example.com/feed',
  autoDownload: true,
} as OPDSCatalog;

const settle = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

beforeEach(() => {
  useSettingsStore.setState({
    settings: { opdsCatalogs: [catalog] } as unknown as SystemSettings,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  currentUser = null;
  useLibraryStore.setState({ library: [], libraryLoaded: false, visibleLibrary: [] });
});

describe('useOPDSSubscriptions', () => {
  test('persists a genuinely new downloaded book', async () => {
    useLibraryStore.getState().setLibrary([]);
    // Subsequent checks find nothing new (the entry is in knownEntryIds).
    mockedSync.mockResolvedValue({ newBooks: [], totalNewBooks: 0, errors: [] });
    mockedSync.mockImplementationOnce(async (_catalogs, _appService, _books, onBooksImported) => {
      const book = makeBook('new-book', { downloadedAt: Date.now() });
      // The real service persists the imported books (via the callback)
      // before recording their entries in knownEntryIds.
      await onBooksImported?.([book]);
      return { newBooks: [book], totalNewBooks: 1, errors: [] };
    });

    renderHook(() => useOPDSSubscriptions());
    await settle();

    expect(saveLibraryBooks).toHaveBeenCalled();
    const saved = saveLibraryBooks.mock.lastCall![0];
    expect(saved.some((b) => b.hash === 'new-book')).toBe(true);
    expect(useLibraryStore.getState().visibleLibrary.some((b) => b.hash === 'new-book')).toBe(true);
  });

  test('persists the resurrection of a previously deleted book (#5658)', async () => {
    // A tombstoned row for the same file is already in the library — the user
    // deleted the book at some point. importBook resurrects that row IN PLACE
    // (clears deletedAt on the existing object) and returns it, rather than
    // returning a fresh row.
    const tombstoned = makeBook('dead-book', { deletedAt: 123 });
    useLibraryStore.getState().setLibrary([tombstoned]);
    expect(useLibraryStore.getState().visibleLibrary).toHaveLength(0);

    // Subsequent checks find nothing new (the entry is in knownEntryIds).
    mockedSync.mockResolvedValue({ newBooks: [], totalNewBooks: 0, errors: [] });
    mockedSync.mockImplementationOnce(async (_catalogs, _appService, books, onBooksImported) => {
      const row = books.find((b) => b.hash === 'dead-book')!;
      row.deletedAt = null;
      row.updatedAt = Date.now();
      row.downloadedAt = Date.now();
      await onBooksImported?.([row]);
      return { newBooks: [row], totalNewBooks: 1, errors: [] };
    });

    renderHook(() => useOPDSSubscriptions());
    await settle();

    // The resurrection must reach disk: the subscription state has already
    // recorded the feed entry as known, so if the library is not saved the
    // book stays tombstoned on disk and is never downloaded again.
    expect(saveLibraryBooks).toHaveBeenCalled();
    const saved = saveLibraryBooks.mock.lastCall![0];
    const savedRow = saved.find((b) => b.hash === 'dead-book');
    expect(savedRow?.deletedAt).toBeNull();
    // And the book must show up on the shelf without a restart.
    expect(useLibraryStore.getState().visibleLibrary.some((b) => b.hash === 'dead-book')).toBe(
      true,
    );
  });

  test('persists the tombstone of a re-keyed update so the old copy is not re-shelved', async () => {
    // An updated build of a book already in the library: same metaHash, new
    // file. importBook re-keys the existing row in place and appends a
    // tombstone for the retired hash to the array it was handed (#6703).
    const existing = makeBook('old-hash', { metaHash: 'meta', uploadedAt: 1000 });
    useLibraryStore.getState().setLibrary([existing]);

    mockedSync.mockResolvedValue({ newBooks: [], totalNewBooks: 0, errors: [] });
    mockedSync.mockImplementationOnce(async (_catalogs, _appService, books, onBooksImported) => {
      const row = books.find((b) => b.hash === 'old-hash')!;
      const tombstone = { ...row, deletedAt: Date.now(), updatedAt: Date.now() };
      row.hash = 'new-hash';
      row.uploadedAt = null;
      row.updatedAt = Date.now();
      books.push(tombstone);
      await onBooksImported?.([row]);
      return { newBooks: [row], totalNewBooks: 1, errors: [] };
    });

    renderHook(() => useOPDSSubscriptions());
    await settle();

    // Without the saved tombstone the cloud row for the old hash stays live
    // and the next pull adds it back next to the updated book.
    const saved = saveLibraryBooks.mock.lastCall![0];
    expect(saved.find((b) => b.hash === 'old-hash')?.deletedAt).toBeTruthy();
    expect(saved.find((b) => b.hash === 'new-hash')?.deletedAt).toBeNull();
    const library = useLibraryStore.getState().library;
    expect(library.filter((b) => b.hash === 'old-hash')).toHaveLength(1);
    expect(useLibraryStore.getState().visibleLibrary.map((b) => b.hash)).toEqual(['new-hash']);
  });

  test('retires the old hash even if the store replaced its row during the download', async () => {
    const existing = makeBook('old-hash', { metaHash: 'meta', uploadedAt: 1000 });
    useLibraryStore.getState().setLibrary([existing]);

    mockedSync.mockResolvedValue({ newBooks: [], totalNewBooks: 0, errors: [] });
    mockedSync.mockImplementationOnce(async (_catalogs, _appService, books, onBooksImported) => {
      // A progress save while the book is open swaps the store row for a copy.
      useLibraryStore.getState().updateBookProgress('old-hash', [5, 10], undefined);
      const row = books.find((b) => b.hash === 'old-hash')!;
      const tombstone = { ...row, deletedAt: Date.now(), updatedAt: Date.now() };
      row.hash = 'new-hash';
      row.uploadedAt = null;
      books.push(tombstone);
      await onBooksImported?.([row]);
      return { newBooks: [row], totalNewBooks: 1, errors: [] };
    });

    renderHook(() => useOPDSSubscriptions());
    await settle();

    const saved = saveLibraryBooks.mock.lastCall![0];
    const oldRows = saved.filter((b) => b.hash === 'old-hash');
    expect(oldRows).toHaveLength(1);
    expect(oldRows[0]!.deletedAt).toBeTruthy();
    expect(useLibraryStore.getState().visibleLibrary.map((b) => b.hash)).toEqual(['new-hash']);
  });

  test.each([
    [{ showNew: true }, 1],
    [{ showNew: false }, 0],
  ])('checks a catalog with only %o %d time(s) (#9252)', async (fields, times) => {
    const catalogs = [{ ...catalog, autoDownload: false, ...fields }];
    useSettingsStore.setState({
      settings: { opdsCatalogs: catalogs } as unknown as SystemSettings,
    });
    useLibraryStore.getState().setLibrary([]);
    mockedSync.mockResolvedValue({ newBooks: [], totalNewBooks: 0, errors: [] });

    renderHook(() => useOPDSSubscriptions());
    await settle();

    expect(mockedSync).toHaveBeenCalledTimes(times);
  });

  test('queues a cloud upload for a new book when Books sync is on', async () => {
    vi.useFakeTimers();
    try {
      currentUser = { id: 'user-1' };
      useLibraryStore.getState().setLibrary([]);
      const book = makeBook('sub-book');
      mockedSync.mockResolvedValue({ newBooks: [], totalNewBooks: 0, errors: [] });
      mockedSync.mockImplementationOnce(async (_c, _a, _b, onBooksImported) => {
        await onBooksImported?.([book]);
        return { newBooks: [book], totalNewBooks: 1, errors: [] };
      });

      renderHook(() => useOPDSSubscriptions());
      await settle();

      expect(mockedQueueUpload).toHaveBeenCalledWith(book);
    } finally {
      vi.useRealTimers();
    }
  });

  test('does NOT queue a cloud upload when the Books sync category is off', async () => {
    vi.useFakeTimers();
    try {
      currentUser = { id: 'user-1' };
      useSettingsStore.setState({
        settings: {
          opdsCatalogs: [catalog],
          syncCategories: { book: false },
        } as unknown as SystemSettings,
      });
      useLibraryStore.getState().setLibrary([]);
      const book = makeBook('sub-book');
      mockedSync.mockResolvedValue({ newBooks: [], totalNewBooks: 0, errors: [] });
      mockedSync.mockImplementationOnce(async (_c, _a, _b, onBooksImported) => {
        await onBooksImported?.([book]);
        return { newBooks: [book], totalNewBooks: 1, errors: [] };
      });

      renderHook(() => useOPDSSubscriptions());
      await settle();

      expect(mockedQueueUpload).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

// iOS wakes the app and calls these from BackgroundRefresh.swift (#9378).
describe('useOPDSBackgroundRefresh', () => {
  const setCatalogs = (catalogs: Partial<OPDSCatalog>[]) =>
    useSettingsStore.setState({
      settings: {
        opdsCatalogs: catalogs.map((fields) => ({ ...catalog, ...fields })),
      } as unknown as SystemSettings,
    });
  const nothingNew = { newBooks: [], totalNewBooks: 0, errors: [] };

  beforeEach(() => {
    appService.isIOSApp = true;
    mockedSync.mockResolvedValue(nothingNew);
  });
  afterEach(() => {
    appService.isIOSApp = false;
  });

  test('is offered on iOS only, once the library is loaded', async () => {
    const { rerender } = renderHook(() => useOPDSBackgroundRefresh());
    expect(window.__readestBackgroundRefresh).toBeUndefined();

    act(() => useLibraryStore.getState().setLibrary([]));
    rerender();
    expect(window.__readestBackgroundRefresh).toBeDefined();

    cleanup();
    expect(window.__readestBackgroundRefresh).toBeUndefined();

    appService.isIOSApp = false;
    renderHook(() => useOPDSBackgroundRefresh());
    expect(window.__readestBackgroundRefresh).toBeUndefined();
  });

  test.each([
    [true, { autoDownload: true }],
    [false, { autoDownload: false, showNew: true }],
    [false, { autoDownload: true, disabled: true }],
  ])('is wanted: %s, with a catalog set to %o', (wanted, fields) => {
    useLibraryStore.getState().setLibrary([]);
    setCatalogs([fields]);
    renderHook(() => useOPDSBackgroundRefresh());

    expect(window.__readestBackgroundRefresh!.isWanted()).toBe(wanted);
  });

  test('checks the catalogs with no library page open', async () => {
    useLibraryStore.getState().setLibrary([]);
    mockedSync.mockImplementationOnce(async (_catalogs, _appService, _books, onBooksImported) => {
      const book = makeBook('night-book');
      await onBooksImported?.([book]);
      return { newBooks: [book], totalNewBooks: 1, errors: [] };
    });
    renderHook(() => useOPDSBackgroundRefresh());

    await act(() => window.__readestBackgroundRefresh!.run());

    expect(saveLibraryBooks.mock.lastCall![0].map((b) => b.hash)).toEqual(['night-book']);
  });

  test('waits for a check that is already running instead of starting another', async () => {
    useLibraryStore.getState().setLibrary([]);
    let finish = () => {};
    mockedSync.mockImplementationOnce(
      () => new Promise((resolve) => (finish = () => resolve(nothingNew))),
    );
    renderHook(() => useOPDSSubscriptions());
    renderHook(() => useOPDSBackgroundRefresh());

    let done = false;
    const run = window.__readestBackgroundRefresh!.run().then(() => (done = true));
    await settle();
    expect(done).toBe(false);

    finish();
    await act(() => run);
    expect(mockedSync).toHaveBeenCalledTimes(1);
  });

  test('stop() cuts the running check off', async () => {
    useLibraryStore.getState().setLibrary([]);
    mockedSync.mockImplementationOnce(
      (_catalogs, _appService, _books, _onBooksImported, signal) =>
        new Promise((resolve) => signal!.addEventListener('abort', () => resolve(nothingNew))),
    );
    renderHook(() => useOPDSBackgroundRefresh());

    const run = window.__readestBackgroundRefresh!.run();
    window.__readestBackgroundRefresh!.stop();

    await act(() => run);
  });

  test.each([
    'its own check',
    'a check that has just ended',
  ])('is not done before the new books of %s are queued for cloud upload', async (whose) => {
    currentUser = { id: 'user-1' };
    useLibraryStore.getState().setLibrary([]);
    let ready = () => {};
    vi.mocked(transferManager.waitUntilReady).mockReturnValueOnce(
      new Promise((resolve) => (ready = resolve)),
    );
    const book = makeBook('night-book');
    mockedSync.mockResolvedValueOnce({ newBooks: [book], totalNewBooks: 1, errors: [] });
    if (whose !== 'its own check') renderHook(() => useOPDSSubscriptions());
    renderHook(() => useOPDSBackgroundRefresh());
    await settle();

    let done = false;
    const run = window.__readestBackgroundRefresh!.run().then(() => (done = true));
    await settle();
    expect(done).toBe(false);

    ready();
    await act(() => run);
    expect(mockedQueueUpload).toHaveBeenCalledWith(book);
  });
});
