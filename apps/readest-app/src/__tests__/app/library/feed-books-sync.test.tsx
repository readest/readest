// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';

import type { EnvConfigType } from '@/services/environment';
import type { Book } from '@/types/book';

/**
 * Issue #5307 — "RSS feeds are only showing in the original web browser where
 * they were added".
 *
 * A feed subscription is a fileless Book row: `url` is a `feed://` descriptor
 * and the content is rebuilt from `metadata.feedUrl` on whatever device opens
 * it. There is no blob to put in cloud storage, so `uploadedAt` stays null
 * forever. The row's metadata does reach the cloud, but the peer's
 * `updateLibrary` only adopts a cloud row once it is `uploadedAt` — a guard
 * that exists so peers never shelve a book whose file they cannot fetch.
 * A feed book needs no file, so that guard must not apply to it.
 */

const appService = vi.hoisted(() => ({
  saveLibraryBooks: vi.fn(async () => {}),
  generateCoverImageUrl: vi.fn(async () => 'blob:cover'),
  downloadBookCovers: vi.fn(async (_books: Book[]) => {}),
  deleteFile: vi.fn(async (_path: string, _base: string) => {}),
}));

// Rasterizing the generated SVG needs a real canvas, so the cover writer itself
// is covered by its own unit test; here we only assert the routing.
const ensureFeedBookCover = vi.hoisted(() =>
  vi.fn(async (_appService: unknown, _book: Book) => 'blob:feed-cover'),
);

const syncState = vi.hoisted(() => ({
  useSyncInited: true,
  syncedBooks: null as Book[] | null,
  syncBooks: vi.fn(async (_books?: Book[], _op?: string, _since?: number) => 0),
  lastSyncedAtBooks: 1000,
}));

// Stable across renders, as AuthContext and EnvContext keep them: fresh ones
// would make pullLibrary a new callback each render and re-run the mount pull.
const contexts = vi.hoisted(() => ({ auth: { user: { id: 'user-1' } }, envConfig: {} }));
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => contexts.auth,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: contexts.envConfig, appService }),
}));

vi.mock('@/context/SyncContext', () => ({
  useSyncContext: () => ({ syncClient: {} }),
}));

const translate = vi.hoisted(() => (text: string) => text);
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => translate,
}));

vi.mock('@/hooks/useSync', () => ({
  useSync: () => syncState,
}));

vi.mock('@/services/sync/cloudSyncProvider', () => ({
  isReadestCloudEnabled: () => true,
  getActiveFileSyncBackends: () => [],
}));

vi.mock('@/services/sync/file/runLibrarySync', () => ({
  runFileLibrarySyncPass: vi.fn(async () => ({ booksSynced: 0 })),
}));

vi.mock('@/services/rss/feedBook', () => ({ ensureFeedBookCover }));

const { useBooksSync } = await import('@/app/library/hooks/useBooksSync');
const { useLibraryStore } = await import('@/store/libraryStore');
const { buildFeedBookUrl } = await import('@/services/rss/feedBookUrl');
const { markBookDeleted } = await import('@/utils/book');
const { saveBookMetadataEdit } = await import('@/services/bookMetadataEdit');

const FEED_URL = 'https://www.saastr.com/feed/';

const makeBook = (over: Partial<Book> & Pick<Book, 'hash'>): Book => ({
  format: 'EPUB',
  title: 'Title',
  author: 'Author',
  createdAt: 1000,
  updatedAt: 1000,
  ...over,
});

const makeFeedBook = (over: Partial<Book> = {}): Book =>
  makeBook({
    hash: 'feed-1',
    title: 'SaaStr',
    url: buildFeedBookUrl(FEED_URL),
    metadata: { title: 'SaaStr', author: '', language: '', feedUrl: FEED_URL },
    uploadedAt: null,
    deletedAt: null,
    ...over,
  });

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
  syncState.syncedBooks = null;
  useLibraryStore.setState({ library: [], libraryLoaded: false, isSyncing: false });
});

describe('feed books and the cloud book channel (issue #5307)', () => {
  it('shelves a synced feed book even though it has no uploadedAt', async () => {
    useLibraryStore.getState().setLibrary([]);
    useLibraryStore.setState({ libraryLoaded: true });
    syncState.syncedBooks = [makeFeedBook()];

    renderHook(() => useBooksSync());

    await waitFor(() => {
      const hashes = useLibraryStore.getState().library.map((book) => book.hash);
      expect(hashes).toContain('feed-1');
    });
  });

  it('regenerates the feed cover locally instead of expecting one in the cloud', async () => {
    useLibraryStore.getState().setLibrary([]);
    useLibraryStore.setState({ libraryLoaded: true });
    syncState.syncedBooks = [makeFeedBook()];

    renderHook(() => useBooksSync());

    await waitFor(() => expect(ensureFeedBookCover).toHaveBeenCalled());
    expect(ensureFeedBookCover.mock.calls[0]?.[1]?.hash).toBe('feed-1');
    expect(useLibraryStore.getState().library[0]?.coverImageUrl).toBe('blob:feed-cover');
  });

  it.each([
    2000,
    null,
  ])('refreshes an existing feed cover with stamp %s (#9096)', async (coverUpdatedAt) => {
    const feed = makeFeedBook();
    appService.downloadBookCovers.mockImplementationOnce(async ([book]) => {
      // A second edit can replace the image after the row was pulled.
      book!.coverHash = 'replacement';
      book!.coverDownloadedAt = 2000;
    });
    useLibraryStore.getState().setLibrary([feed]);
    useLibraryStore.setState({ libraryLoaded: true });
    syncState.syncedBooks = [makeFeedBook({ coverHash: 'custom', coverUpdatedAt })];

    renderHook(() => useBooksSync());

    await waitFor(() =>
      expect(useLibraryStore.getState().library[0]?.coverImageUrl).toBe('blob:cover'),
    );
    expect(useLibraryStore.getState().library[0]).toMatchObject({
      coverHash: 'replacement',
      coverUpdatedAt,
    });
    expect(feed.coverDownloadedAt).toBeUndefined();
  });

  it.each([
    ['existing', makeFeedBook({ coverHash: 'previous', coverUpdatedAt: 1000 })],
    ['new', null],
  ] as const)('keeps the local thumbnail key until the cover arrives (%s subscription)', async (_, local) => {
    useLibraryStore.getState().setLibrary(local ? [local] : []);
    useLibraryStore.setState({ libraryLoaded: true });
    syncState.syncedBooks = [makeFeedBook({ coverHash: 'custom', coverUpdatedAt: 2000 })];

    renderHook(() => useBooksSync());

    await waitFor(() => expect(useLibraryStore.getState().library[0]?.syncedAt).toBeTruthy());
    const [feed] = useLibraryStore.getState().library;
    expect(feed?.coverHash).toBe(local?.coverHash ?? null);
    expect(feed?.coverUpdatedAt).toBe(local?.coverUpdatedAt ?? null);
  });

  it('drops the old custom cover of a feed purged on another device (#9348)', async () => {
    const custom = { coverHash: 'custom', coverUpdatedAt: 1500, coverDownloadedAt: 1500 };
    useLibraryStore.getState().setLibrary([makeFeedBook(custom)]);
    useLibraryStore.setState({ libraryLoaded: true });
    const cleared = { coverHash: null, coverUpdatedAt: 2000, updatedAt: 2000 };
    syncState.syncedBooks = [makeFeedBook({ ...cleared, deletedAt: 2000 })];
    const { rerender } = renderHook(() => useBooksSync());
    await waitFor(() =>
      expect(appService.deleteFile.mock.calls).toEqual([['feed-1/cover.png', 'Books']]),
    );
    expect(ensureFeedBookCover).not.toHaveBeenCalled();

    // Subscribed to again there.
    syncState.syncedBooks = [makeFeedBook({ ...cleared, updatedAt: 3000 })];
    rerender();
    await waitFor(() =>
      expect(useLibraryStore.getState().library[0]).toMatchObject({
        deletedAt: null,
        coverHash: null,
        coverImageUrl: 'blob:feed-cover',
      }),
    );
  });

  it('keeps the custom cover of a feed deleted without a purge', async () => {
    const custom = { coverHash: 'custom', coverUpdatedAt: 1500, coverDownloadedAt: 1500 };
    useLibraryStore.getState().setLibrary([makeFeedBook(custom)]);
    useLibraryStore.setState({ libraryLoaded: true });
    syncState.syncedBooks = [makeFeedBook({ ...custom, updatedAt: 2000, deletedAt: 2000 })];
    renderHook(() => useBooksSync());
    await waitFor(() => expect(useLibraryStore.getState().library[0]?.deletedAt).toBe(2000));
    expect(appService.deleteFile).not.toHaveBeenCalled();
  });

  it('leaves ordinary books on the cloud cover path', async () => {
    useLibraryStore.getState().setLibrary([]);
    useLibraryStore.setState({ libraryLoaded: true });
    syncState.syncedBooks = [makeBook({ hash: 'plain-1', uploadedAt: 2000 })];

    renderHook(() => useBooksSync());

    await waitFor(() => expect(appService.generateCoverImageUrl).toHaveBeenCalled());
    expect(ensureFeedBookCover).not.toHaveBeenCalled();
  });

  it('still skips an ordinary cloud row whose file was never uploaded', async () => {
    useLibraryStore.getState().setLibrary([]);
    useLibraryStore.setState({ libraryLoaded: true });
    syncState.syncedBooks = [makeBook({ hash: 'plain-1', uploadedAt: null })];

    renderHook(() => useBooksSync());

    await waitFor(() => expect(appService.saveLibraryBooks).toHaveBeenCalled());
    expect(useLibraryStore.getState().library.map((book) => book.hash)).toEqual([]);
  });

  it('pushes the subscription without advertising a local cover that never uploaded', async () => {
    const feed = { ...makeFeedBook(), coverHash: 'local', coverUpdatedAt: 1000 };
    useLibraryStore.getState().setLibrary([feed]);
    useLibraryStore.setState({ libraryLoaded: true });

    const { result } = renderHook(() => useBooksSync());
    await result.current.pushLibrary();

    const pushed = syncState.syncBooks.mock.calls
      .flatMap((call) => (call[0] ?? []) as Book[])
      .find((book) => book.hash === feed.hash);
    expect(pushed).toBeDefined();
    expect(pushed?.coverHash).toBeUndefined();
    expect(pushed?.coverUpdatedAt).toBeUndefined();
    expect(feed.coverHash).toBe('local');
  });

  it("doesn't push a removed cover as one a purge cleared (#10260)", async () => {
    // Picked while signed out: no other device has this cover or its stamp.
    const feed = makeFeedBook({ coverHash: 'local', coverUpdatedAt: 2000 });
    useLibraryStore.getState().setLibrary([feed]);
    useLibraryStore.setState({ libraryLoaded: true });
    const env = {
      getAppService: async () => ({
        ...appService,
        updateCoverImage: async () => {},
        computeCoverHash: async () => null,
      }),
    } as unknown as EnvConfigType;
    await saveBookMetadataEdit(env, feed, { ...feed.metadata!, coverImageUrl: '_blank' }, [], true);

    const { result } = renderHook(() => useBooksSync());
    await result.current.pushLibrary();

    const pushed = syncState.syncBooks.mock.calls
      .flatMap((call) => (call[0] ?? []) as Book[])
      .find((book) => book.hash === feed.hash);
    expect(pushed).toBeDefined();
    // A newer stamp without a hash makes other devices delete their own cover.
    expect(pushed?.coverHash).toBeUndefined();
    expect(pushed?.coverUpdatedAt).toBeUndefined();
  });

  it('pushes the cover a purge cleared (#9348)', async () => {
    const feed = makeFeedBook({ coverHash: 'custom', coverUpdatedAt: 1000, coverDownloadedAt: 1 });
    markBookDeleted(feed, 2000, true);
    useLibraryStore.getState().setLibrary([feed]);
    useLibraryStore.setState({ libraryLoaded: true });

    const { result } = renderHook(() => useBooksSync());
    await result.current.pushLibrary();

    const pushed = syncState.syncBooks.mock.calls
      .flatMap((call) => (call[0] ?? []) as Book[])
      .find((book) => book.hash === feed.hash);
    expect(pushed).toMatchObject({ coverHash: null, coverUpdatedAt: 2000 });
  });
});
