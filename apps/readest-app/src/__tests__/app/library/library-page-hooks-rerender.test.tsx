// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { Book } from '@/types/book';
import { useLibraryStore } from '@/store/libraryStore';
import { useTransferStore } from '@/store/transferStore';
import { useBooksSync } from '@/app/library/hooks/useBooksSync';
import { useOPDSSubscriptions } from '@/hooks/useOPDSSubscriptions';
import { useTransferManager } from '@/hooks/useTransferQueue';

// The library page runs these hooks, so a hook that re-renders on a background
// write re-renders the page and every card on the shelf with it (#8489).

const mocks = vi.hoisted(() => ({
  env: { envConfig: {}, appService: null },
  sync: { useSyncInited: false, syncedBooks: null, syncBooks: async () => 0, lastSyncedAtBooks: 0 },
  translate: (s: string) => s,
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => mocks.env }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => mocks.translate }));
vi.mock('@/hooks/useSync', () => ({ useSync: () => mocks.sync }));

const books: Book[] = Array.from({ length: 8 }, (_, index) => ({
  hash: `${index}`,
  title: `Book ${index}`,
  author: 'Writer',
  format: 'EPUB',
  createdAt: index,
  updatedAt: index,
}));

beforeEach(() => {
  useTransferStore.setState({ transfers: {}, isQueuePaused: false, activeCount: 0 });
  useLibraryStore.getState().setLibrary(books);
  useLibraryStore.setState({ libraryLoaded: true, syncProgress: 0 });
});
afterEach(cleanup);

describe('library page hooks during background work (#8489)', () => {
  it('do not re-render on cover thumbnails or sync progress', () => {
    let renders = 0;
    renderHook(() => {
      renders += 1;
      useBooksSync();
      useOPDSSubscriptions();
    });
    const before = renders;
    for (const book of books) {
      act(() =>
        useLibraryStore.getState().setBookCoverThumbnail(book.hash, null, `thumb://${book.hash}`),
      );
    }
    for (let i = 1; i <= 5; i += 1) act(() => useLibraryStore.getState().setSyncProgress(i / 5));
    expect(renders - before).toBe(0);
  });

  it('starting the transfer manager does not re-render on upload progress', () => {
    let renders = 0;
    renderHook(() => {
      renders += 1;
      useTransferManager(true);
    });
    const id = useTransferStore.getState().addTransfer('3', 'Book 3', 'upload');
    act(() => useTransferStore.getState().setTransferStatus(id, 'in_progress'));
    const before = renders;
    for (let p = 1; p <= 20; p += 1) {
      act(() => useTransferStore.getState().updateTransferProgress(id, p, p, 100, p));
    }
    expect(renders - before).toBe(0);
  });
});
