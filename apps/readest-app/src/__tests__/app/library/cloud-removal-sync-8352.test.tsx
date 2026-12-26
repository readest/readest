// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

import type { Book } from '@/types/book';
import type { FileSystem } from '@/types/system';

/**
 * Issue #8352 — "Remove from Cloud Only" deleted the files but left the
 * cloud `books` row saying `uploaded_at`. The cleared `uploadedAt` was never
 * pushed, and the next pull handed the old value back: the shelf showed the
 * book as uploaded again and peers kept listing a file that was gone (#8353).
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
  lastSyncedAtBooks: 0,
}));

vi.mock('@/libs/storage', () => ({
  deleteFile: vi.fn(async () => {}),
  listAllFiles: vi.fn(async () => []),
  purgeFiles: vi.fn(async () => ({ failedCount: 0 })),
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
  runFileLibrarySyncPass: vi.fn(async () => ({ booksSynced: 0 })),
}));

const { deleteBook } = await import('@/services/cloudService');
const { useBooksSync } = await import('@/app/library/hooks/useBooksSync');
const { useLibraryStore } = await import('@/store/libraryStore');

// uploadBook stamps updatedAt and uploadedAt with the same instant, and the
// pushed row was synced a few seconds later (the pull cursor is synced_at).
const UPLOADED = 1_000_000;
const SYNCED = UPLOADED + 5_000;

const uploadedBook = (): Book => ({
  hash: 'alice',
  format: 'EPUB',
  title: "Alice's Adventures in Wonderland",
  author: 'Lewis Carroll',
  createdAt: UPLOADED - 1_000,
  updatedAt: UPLOADED,
  uploadedAt: UPLOADED,
  downloadedAt: UPLOADED,
  coverDownloadedAt: UPLOADED,
  syncedAt: SYNCED,
});

const removeFromCloudOnly = async () => {
  const book = uploadedBook();
  await deleteBook({} as FileSystem, book, 'cloud');
  return book;
};

beforeEach(() => {
  vi.clearAllMocks();
  syncState.syncedBooks = null;
  syncState.lastSyncedAtBooks = SYNCED;
  useLibraryStore.setState({ library: [], libraryLoaded: false, isSyncing: false });
});

describe('Remove from Cloud Only reaches the cloud row (issue #8352)', () => {
  it('pushes the cleared uploadedAt with a stamp newer than the cloud row', async () => {
    const book = await removeFromCloudOnly();
    useLibraryStore.getState().setLibrary([book]);

    const { result } = renderHook(() => useBooksSync());
    await result.current.pushLibrary();

    // Mounting the hook runs an auto-sync too, so the row may go out twice.
    const pushed = syncState.syncBooks.mock.calls.flatMap((call) => (call[0] ?? []) as Book[]);
    expect(new Set(pushed.map((b) => b.hash))).toEqual(new Set(['alice']));
    for (const row of pushed) {
      expect(row.uploadedAt ?? null).toBeNull();
      // The server keeps its row unless the pushed one is strictly newer.
      expect(row.updatedAt).toBeGreaterThan(UPLOADED);
    }
  });

  it('keeps uploadedAt cleared when a pull returns the cloud row from before the removal', async () => {
    const book = await removeFromCloudOnly();
    useLibraryStore.getState().setLibrary([book]);
    useLibraryStore.setState({ libraryLoaded: true });
    // The start-up pull looks back a day, so it brings the row again.
    syncState.syncedBooks = [{ ...uploadedBook(), syncedAt: undefined }];

    renderHook(() => useBooksSync());

    await waitFor(() => expect(appService.saveLibraryBooks).toHaveBeenCalled());
    const merged = useLibraryStore.getState().library.find((b) => b.hash === 'alice');
    expect(merged?.uploadedAt ?? null).toBeNull();
  });
});
