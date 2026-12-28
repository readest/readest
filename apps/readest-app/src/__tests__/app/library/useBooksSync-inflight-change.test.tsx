// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

import type { Book } from '@/types/book';

/**
 * A library change that lands while an auto-sync is already in flight must
 * still reach the cloud once that sync finishes.
 *
 * The real-world shape: importing a book kicks off a push+pull chain that
 * runs for several seconds, and the book's upload completes inside that
 * window. The upload stamps `uploadedAt`, which is the field peers gate
 * adoption on (`updateLibrary` only shelves cloud books with `uploadedAt`).
 * If the change is dropped because a sync was in flight, the cloud row keeps
 * `uploaded_at = null` and the book never appears on other devices until an
 * unrelated library change (opening the book, relaunching) re-pushes it.
 */

const appService = vi.hoisted(() => ({
  saveLibraryBooks: vi.fn(async () => {}),
  generateCoverImageUrl: vi.fn(async () => 'blob:cover'),
  downloadBookCovers: vi.fn(async () => {}),
}));

const syncState = vi.hoisted(() => ({
  useSyncInited: true,
  syncedBooks: null as Book[] | null,
  syncBooks: vi.fn(async (_books?: Book[], _op?: string, _since?: number) => 0),
  // Truthy so the auto-sync 'both' branch runs (it returns early on a 0 cursor).
  lastSyncedAtBooks: 1000,
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'user-1' } }),
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService }),
}));

vi.mock('@/context/SyncContext', () => ({
  useSyncContext: () => ({ syncClient: {} }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (text: string) => text,
}));

vi.mock('@/hooks/useSync', () => ({
  useSync: () => syncState,
}));

vi.mock('@/services/sync/cloudSyncProvider', () => ({
  isReadestCloudEnabled: () => true,
  getActiveFileSyncBackends: () => [],
}));

vi.mock('@/services/sync/file/runLibrarySync', () => ({
  runFileLibrarySyncPass: vi.fn(async () => null),
}));

// A zero throttle interval makes every auto-sync call a leading edge, so the
// test exercises the in-flight guard rather than the throttle's trailing timer.
vi.mock('@/services/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/constants')>()),
  SYNC_BOOKS_INTERVAL_SEC: 0,
}));

const { useBooksSync } = await import('@/app/library/hooks/useBooksSync');
const { useLibraryStore } = await import('@/store/libraryStore');

const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
};

const makeBook = (overrides: Partial<Book> = {}): Book =>
  ({
    hash: 'abc123',
    format: 'EPUB',
    title: 'Book',
    author: 'Author',
    createdAt: 2000,
    updatedAt: 2000,
    uploadedAt: null,
    deletedAt: null,
    ...overrides,
  }) as Book;

beforeEach(() => {
  vi.clearAllMocks();
  syncState.syncedBooks = null;
  syncState.syncBooks = vi.fn(async (_books?: Book[], _op?: string, _since?: number) => 0);
  syncState.lastSyncedAtBooks = 1000;
  useLibraryStore.setState({ library: [], libraryLoaded: true, isSyncing: false });
});

afterEach(() => {
  cleanup();
});

describe('useBooksSync auto-sync with an in-flight sync', () => {
  it.each([
    'existing',
    'new',
    'imported during sync',
    'imported during refresh',
    'reload before save',
  ])('keeps a page turn while fetching the cover of a book (%s)', async (kind) => {
    const alice = makeBook({
      hash: 'c3fb0267501e739bcaba03de24d1d974',
      title: "Alice's Adventures in Wonderland",
      author: 'Lewis Carroll',
      progress: [1, 42],
    });
    const war = makeBook({
      hash: '046e4ee8a0495b4337266284184209a8',
      format: 'MOBI',
      title: 'War and Peace',
      author: 'Leo Tolstoy',
    });
    const { setLibrary, updateBookProgress } = useLibraryStore.getState();
    let finishSave!: () => void;
    if (kind === 'reload before save') {
      appService.saveLibraryBooks.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishSave = resolve;
          }),
      );
    }
    setLibrary(kind === 'existing' ? [alice, war] : [alice]);
    syncState.syncedBooks = [{ ...war, uploadedAt: 3000, groupId: 'novels', groupUpdatedAt: 3000 }];
    if (kind === 'imported during refresh') {
      syncState.syncedBooks.push({ ...alice, uploadedAt: 3000 });
    }
    appService.downloadBookCovers.mockImplementationOnce(async () => {
      if (kind === 'imported during sync' || kind === 'imported during refresh') {
        setLibrary([alice, { ...war, updatedAt: 4000, coverImageUrl: 'blob:embedded' }]);
      }
      updateBookProgress(alice.hash, [3, 42], 'reading');
    });

    renderHook(() => useBooksSync());
    await flush();

    if (kind === 'imported during refresh') await flush();
    const expected = [
      expect.objectContaining({ hash: alice.hash, progress: [3, 42] }),
      expect.objectContaining({
        hash: war.hash,
        groupId: 'novels',
        coverImageUrl: 'blob:cover',
        uploadedAt: 3000,
      }),
    ];
    expect(useLibraryStore.getState().library).toEqual(expected);
    if (kind === 'reload before save') {
      // Closing the reader window reloads the library from disk before the queued save.
      act(() => setLibrary([alice]));
      finishSave();
      await flush();
      expect(useLibraryStore.getState().library).toEqual(expected);
    }
    expect(appService.saveLibraryBooks).toHaveBeenLastCalledWith(expected, expect.anything());
  });

  it.each([
    'pulled progress',
    'local progress',
    'deletion',
  ])('keeps %s when an older library reloads during the second batch', async (kind) => {
    // Project Gutenberg editions of the Divine Comedy, 1001 through 1012.
    const books = Array.from({ length: 12 }, (_, i) =>
      makeBook({
        hash: `pg${1001 + i}`,
        title: 'Divine Comedy',
        author: 'Dante',
        uploadedAt: 3000,
      }),
    );
    const earlier: Book = {
      ...books[0]!,
      progress: [1, 42],
      coverDownloadedAt: 1000,
    };
    const later: Book = { ...earlier, updatedAt: 3000, progress: [3, 42] };
    if (kind === 'deletion') later.deletedAt = 3000;
    const local = kind === 'local progress';
    syncState.syncedBooks = [local ? earlier : later, ...books.slice(1)];
    const { setLibrary } = useLibraryStore.getState();
    setLibrary([local ? later : earlier]);
    appService.downloadBookCovers
      .mockImplementationOnce(async () => {})
      .mockImplementationOnce(async () => {
        const [, first, second] = useLibraryStore.getState().library;
        setLibrary([
          { ...earlier, syncedAt: 2000 },
          { ...first!, updatedAt: 4000, progress: [6, 42] },
          { ...second!, deletedAt: 4000 },
        ]);
      });

    renderHook(() => useBooksSync());
    await flush();
    await flush();

    const { library } = useLibraryStore.getState();
    expect(library.map((book) => book.hash)).toEqual(books.map((book) => book.hash));
    if (local) expect(library[0]?.syncedAt).toBeNull();
    expect(library[0]?.deletedAt).toBe(later.deletedAt);
    expect(library[0]?.progress).toEqual([3, 42]);
    expect(library[1]?.progress).toEqual([6, 42]);
    expect(library[2]?.deletedAt).toBe(4000);
    expect(appService.saveLibraryBooks).toHaveBeenLastCalledWith(library, expect.anything());
  });

  it.each([
    'existing',
    'imported',
  ])('keeps a page turned at any point while the pulled fields merge (%s)', async (kind) => {
    const alice = makeBook({ hash: 'alice', progress: [1, 42] });
    const war = makeBook({ hash: 'war' });
    const { setLibrary, updateBookProgress } = useLibraryStore.getState();
    for (let steps = 0; steps < 15; steps++) {
      setLibrary(kind === 'existing' ? [alice, war] : [alice]);
      syncState.syncedBooks = [{ ...war, uploadedAt: 3000 }];
      appService.downloadBookCovers.mockImplementationOnce(async () => {
        if (kind === 'imported') setLibrary([alice, { ...war, updatedAt: 4000 }]);
        void (async () => {
          for (let i = 0; i < steps; i++) await Promise.resolve();
          updateBookProgress(alice.hash, [3, 42], 'reading');
        })();
      });
      const { unmount } = renderHook(() => useBooksSync());
      await flush();
      await flush();
      await flush();
      expect(useLibraryStore.getState().library, `after ${steps} steps`).toEqual([
        expect.objectContaining({ hash: 'alice', progress: [3, 42] }),
        expect.objectContaining({ hash: 'war', uploadedAt: 3000 }),
      ]);
      unmount();
    }
  });

  // One pulled book was on the shelf, and an older copy of it reloads during the second batch.
  const reloadDuringSecondBatch = async (
    shelved: Book[],
    pulled: Partial<Book>,
    reload: Book[],
  ) => {
    const added = Array.from({ length: 11 }, (_, i) =>
      makeBook({ hash: `pg${1002 + i}`, uploadedAt: 3000 }),
    );
    syncState.syncedBooks = [{ ...shelved[0]!, ...pulled }, ...added];
    const { setLibrary } = useLibraryStore.getState();
    setLibrary(shelved);
    let batches = 0;
    appService.downloadBookCovers.mockImplementation((async (books: Book[]) => {
      for (const book of books) book.coverDownloadedAt = 5000;
      if (books[0]!.hash.startsWith('pg') && ++batches === 2) setLibrary(reload);
    }) as never);
    renderHook(() => useBooksSync());
    await flush();
    await flush();
    appService.downloadBookCovers.mockReset().mockImplementation(async () => {});
    const { library } = useLibraryStore.getState();
    expect(appService.saveLibraryBooks).toHaveBeenLastCalledWith(library, expect.anything());
    return library.filter((book) => book.hash === shelved[0]!.hash);
  };

  it.each<[string, Partial<Book>, Partial<Book>]>([
    [
      'a book restored on another device',
      { deletedAt: 2000 },
      { deletedAt: null, updatedAt: 3000, uploadedAt: 3000 },
    ],
    [
      'an upload from another device',
      { coverDownloadedAt: 1 },
      { updatedAt: 3000, uploadedAt: 3000 },
    ],
    [
      'a downloaded cover',
      { uploadedAt: 1000, coverDownloadedAt: null },
      { uploadedAt: 1000, coverHash: 'new', coverUpdatedAt: 3000 },
    ],
    [
      'a downloaded cover that is the only change',
      { uploadedAt: 1000, coverDownloadedAt: null },
      { uploadedAt: 1000 },
    ],
  ])('keeps %s when an older library reloads', async (_, local, pulled) => {
    const shelved = makeBook({ hash: 'dante', ...local });
    const rows = await reloadDuringSecondBatch([shelved], pulled, [{ ...shelved }]);
    expect(rows).toEqual([
      expect.objectContaining({
        deletedAt: null,
        ...pulled,
        coverDownloadedAt: expect.any(Number),
      }),
    ]);
  });

  it('keeps a delete made during the sync though the pulled change has a later clock', async () => {
    const shelved = makeBook({ hash: 'dante', coverDownloadedAt: 1 });
    // A delete is stamped past the row it deletes.
    const deleted = { ...shelved, deletedAt: 4000, updatedAt: 9001 };
    const rows = await reloadDuringSecondBatch([shelved], { updatedAt: 9000 }, [deleted]);
    expect(rows).toEqual([expect.objectContaining({ deletedAt: 4000 })]);
  });

  it('keeps newer progress of a book whose old deleted copy follows it', async () => {
    const live = makeBook({ hash: 'dante', updatedAt: 6000, progress: [6, 42] });
    const copy = makeBook({ hash: 'dante', deletedAt: 1000, updatedAt: 1000 });
    const rows = await reloadDuringSecondBatch([live, copy], { updatedAt: 500 }, [
      { ...live, updatedAt: 4000, progress: [4, 42] },
    ]);
    expect(rows).toEqual([expect.objectContaining({ deletedAt: null, progress: [6, 42] })]);
  });

  it('does not bring back the deleted copy of a book that is still on the shelf', async () => {
    const live = makeBook({ hash: 'dante', updatedAt: 6000, coverDownloadedAt: 1 });
    const copy = makeBook({ hash: 'dante', deletedAt: 1000, updatedAt: 1000 });
    const rows = await reloadDuringSecondBatch([live, copy], { updatedAt: 500 }, [
      { ...live },
      { ...copy },
    ]);
    expect(rows.filter((book) => !book.deletedAt)).toHaveLength(1);
  });

  it('re-pushes a book whose uploadedAt landed while a sync was in flight', async () => {
    // Every 'both' sync stays in flight until the test resolves it; pulls
    // resolve immediately.
    const inFlight: Array<(n: number) => void> = [];
    syncState.syncBooks.mockImplementation((_books, op) =>
      op === 'both' ? new Promise<number>((resolve) => inFlight.push(resolve)) : Promise.resolve(0),
    );

    renderHook(() => useBooksSync());
    await flush();
    // Settle the mount-time sync so the import below starts from idle.
    while (inFlight.length) inFlight.shift()!(0);
    await flush();
    syncState.syncBooks.mockClear();

    // Import: the new book (no syncedAt yet) is pushed, and that sync now
    // stays in flight.
    const imported = makeBook();
    act(() => useLibraryStore.getState().setLibrary([imported]));
    await flush();
    expect(inFlight).toHaveLength(1);
    const firstPush = syncState.syncBooks.mock.calls[0]!;
    expect(firstPush[1]).toBe('both');
    expect(firstPush[0]?.map((b) => b.hash)).toEqual(['abc123']);

    // The upload finishes while that sync is still running: uploadedAt is
    // stamped and the library is replaced (transferManager -> updateBook).
    act(() =>
      useLibraryStore.getState().setLibrary([makeBook({ uploadedAt: 3000, updatedAt: 3000 })]),
    );
    await flush();

    // The in-flight sync completes.
    inFlight.shift()!(0);
    await flush();

    // A follow-up sync must carry the uploaded book to the cloud.
    const followUp = syncState.syncBooks.mock.calls
      .slice(1)
      .find((call) => call[0]?.some((b) => b.hash === 'abc123' && !!b.uploadedAt));
    expect(followUp).toBeDefined();
  });

  it('keeps and pushes an upload that finished before the in-flight push reached the server', async () => {
    // Every 'both' sync stays in flight until the test resolves it. useSync
    // hands out a new syncBooks whenever the pull cursor moves, so the
    // auto-sync re-reads the cursor; each instance records into `calls`.
    const inFlight: Array<(n: number) => void> = [];
    const calls: Array<[Book[] | undefined, string | undefined]> = [];
    const makeSyncBooks = () =>
      vi.fn(async (books?: Book[], op?: string) => {
        calls.push([books, op]);
        return op === 'both' ? new Promise<number>((resolve) => inFlight.push(resolve)) : 0;
      });
    syncState.syncBooks = makeSyncBooks();

    const { rerender } = renderHook(() => useBooksSync());
    await flush();
    while (inFlight.length) inFlight.shift()!(0);
    await flush();
    calls.length = 0;

    // Import: the book's row goes out in a push that stays in flight.
    act(() => useLibraryStore.getState().setLibrary([makeBook()]));
    await flush();
    expect(calls[0]?.[0]?.map((b) => b.hash)).toEqual(['abc123']);

    // The upload finishes before the server has written that row.
    act(() =>
      useLibraryStore.getState().setLibrary([makeBook({ uploadedAt: 3000, updatedAt: 3000 })]),
    );
    await flush();

    // The sync comes back with the row as pushed (no uploadedAt) and a pull
    // cursor that is server time, already past the device's upload stamp.
    syncState.syncedBooks = [makeBook()];
    syncState.lastSyncedAtBooks = 3500;
    syncState.syncBooks = makeSyncBooks();
    rerender();
    await flush();
    inFlight.shift()!(0);
    await flush();
    while (inFlight.length) {
      inFlight.shift()!(0);
      await flush();
    }

    const local = useLibraryStore.getState().library.find((b) => b.hash === 'abc123');
    expect(local?.uploadedAt).toBe(3000);
    const followUp = calls
      .slice(1)
      .find((call) => call[0]?.some((b) => b.hash === 'abc123' && b.uploadedAt === 3000));
    expect(followUp, 'a later push carries the upload stamp').toBeDefined();
  });
});
