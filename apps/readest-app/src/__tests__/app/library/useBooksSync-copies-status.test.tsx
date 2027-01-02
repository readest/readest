// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';

/**
 * A catalog such as calibre's repacks a book on every download, so each device has a file, and
 * a row in the cloud, of its own. The reading position finds its way between them by the book's
 * metadata; Finished stayed with the file it was set on (#10256).
 */

const appService = vi.hoisted(() => ({
  saveLibraryBooks: vi.fn(async (_books: Book[]) => {}),
  generateCoverImageUrl: vi.fn(async () => 'blob:cover'),
  downloadBookCovers: vi.fn(async () => {}),
}));
const syncState = vi.hoisted(() => ({
  useSyncInited: true,
  syncedBooks: null as Book[] | null,
  syncBooks: vi.fn(async (_books?: Book[], _op?: string, _since?: number) => 0),
  lastSyncedAtBooks: 1000,
}));

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'user-1' } }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService }) }));
vi.mock('@/context/SyncContext', () => ({ useSyncContext: () => ({ syncClient: {} }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/hooks/useSync', () => ({ useSync: () => syncState }));
vi.mock('@/services/sync/cloudSyncProvider', () => ({
  isReadestCloudEnabled: () => true,
  getActiveFileSyncBackends: () => [],
}));
vi.mock('@/services/sync/file/runLibrarySync', () => ({
  runFileLibrarySyncPass: vi.fn(async () => null),
}));
vi.mock('@/services/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/constants')>()),
  SYNC_BOOKS_INTERVAL_SEC: 0,
}));

const { useBooksSync } = await import('@/app/library/hooks/useBooksSync');
const { useLibraryStore } = await import('@/store/libraryStore');

const makeBook = (overrides: Partial<Book>): Book => ({
  hash: 'own',
  metaHash: 'same-book',
  format: 'EPUB',
  title: 'Lantern',
  author: 'Mara Ellison',
  createdAt: 2000,
  updatedAt: 2000,
  syncedAt: 2000,
  pageCount: 120,
  ...overrides,
});
/** The other device's file, which was never uploaded and so isn't on this shelf. */
const makeCopy = (overrides: Partial<Book> = {}): Book =>
  makeBook({
    hash: 'copy',
    createdAt: 1500,
    updatedAt: 3000,
    syncedAt: undefined,
    readingStatus: 'finished',
    readingStatusUpdatedAt: 3000,
    ...overrides,
  });

const pull = async (own: Book, ...rows: Book[]) => {
  useLibraryStore.getState().setLibrary([own]);
  syncState.syncedBooks = rows;
  renderHook(() => useBooksSync());
  await waitFor(() => expect(appService.saveLibraryBooks).toHaveBeenCalled());
  await act(async () => {});
  return useLibraryStore.getState().library;
};

describe('useBooksSync with another copy of a book', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLibraryStore.setState({ library: [], libraryLoaded: true, isSyncing: false });
  });
  afterEach(cleanup);

  it.each(['finished', 'abandoned'] as const)('takes over %s, and sends it on', async (status) => {
    const library = await pull(makeBook({}), makeCopy({ readingStatus: status }));
    expect(library).toMatchObject([
      // A row that isn't synced goes up with the next push, for a third device.
      { hash: 'own', readingStatus: status, readingStatusUpdatedAt: 3000, syncedAt: null },
    ]);
  });

  it('takes the newest of several', async () => {
    const library = await pull(
      makeBook({}),
      makeCopy({ hash: 'third', readingStatus: 'abandoned', readingStatusUpdatedAt: 4000 }),
      makeCopy(),
    );
    expect(library).toMatchObject([{ readingStatus: 'abandoned', readingStatusUpdatedAt: 4000 }]);
  });

  // KOReader sends no page count.
  it('takes it from a copy whose pages were never counted', async () => {
    const library = await pull(makeBook({}), makeCopy({ pageCount: undefined }));
    expect(library).toMatchObject([{ hash: 'own', readingStatus: 'finished' }]);
  });

  it.each<[string, Partial<Book>, Partial<Book>]>([
    ['of another book', {}, { metaHash: 'another-book' }],
    ['without metadata to go by', { metaHash: undefined }, { metaHash: undefined }],
    ['in another format', {}, { format: 'PDF' }],
    ['of another edition', {}, { pageCount: 131 }],
    ['that was deleted', {}, { deletedAt: 3500 }],
    ['finished before this one was added', { createdAt: 3500 }, {}],
    // An updated file of a finished book starts as unread (#6871), and so says nothing here.
    [
      'that is unread',
      { readingStatus: 'finished', readingStatusUpdatedAt: 2500 },
      { readingStatus: 'unread' },
    ],
    ['with an older status', { readingStatus: 'reading', readingStatusUpdatedAt: 3500 }, {}],
    ['while this one is deleted', { deletedAt: 2500 }, {}],
  ])('takes nothing from a copy %s', async (_name, own, copy) => {
    const book = makeBook(own);
    const [after] = await pull(book, makeCopy(copy));
    expect(after).toEqual(book);
  });
});
