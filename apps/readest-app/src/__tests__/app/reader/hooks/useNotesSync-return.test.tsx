// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

const h = vi.hoisted(() => {
  const makeStore = <T,>(state: T) => {
    const fn = <R,>(selector?: (s: T) => R) => (selector ? selector(state) : state) as R | T;
    return Object.assign(fn, { getState: () => state }) as {
      (): T;
      <R>(selector: (s: T) => R): R;
      getState: () => T;
    };
  };
  return {
    makeStore,
    user: { id: 'u1' } as { id: string } | null,
    config: { location: 'epubcfi(/6/4!/4/2/1:0)', booknotes: [] },
    syncNotes: vi.fn(async () => {}),
    setActive: (_isActive: boolean) => {},
  };
});

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: h.user }) }));
vi.mock('@/app/reader/hooks/useWindowActiveChanged', () => ({
  useWindowActiveChanged: (onChange: (isActive: boolean) => void) => void (h.setActive = onChange),
}));
vi.mock('@/hooks/useSync', () => ({
  useSync: () => ({
    syncedNotes: null,
    syncNotes: h.syncNotes,
    lastSyncedAtNotes: 2000,
    useSyncInited: true,
  }),
}));
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(
    h.makeStore({
      getConfig: () => h.config,
      setConfig: vi.fn(),
      getBookData: () => ({ book: { hash: 'h1', format: 'EPUB', metaHash: 'm1' } }),
    }),
  ),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: h.makeStore({ getView: () => null, getViewsById: () => [] }),
}));

import { useNotesSync } from '@/app/reader/hooks/useNotesSync';
import { eventDispatcher } from '@/utils/event';

const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

describe('highlights made on another device while the app was in the background', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    h.user = { id: 'u1' };
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  const openAndLeave = async () => {
    renderHook(() => useNotesSync('h1-key'));
    await advance(60_000);
    h.syncNotes.mockClear();
    h.setActive(false);
    await advance(60_000);
  };

  test('are fetched on return', async () => {
    await openAndLeave();
    expect(h.syncNotes).not.toHaveBeenCalled();
    h.setActive(true);
    await advance(0);
    expect(h.syncNotes).toHaveBeenCalledExactlyOnceWith([], 'h1', 'm1', 'both');
  });

  test('are not asked for without an account', async () => {
    h.user = null;
    await openAndLeave();
    h.setActive(true);
    await advance(0);
    expect(h.syncNotes).not.toHaveBeenCalled();
  });

  // The sync row of the book's menu asked for the reading position only, so
  // these waited for a highlight made on this device (#10084).
  test('are fetched by a manual sync of this book', async () => {
    await openAndLeave();
    await eventDispatcher.dispatch('sync-book-notes', { bookKey: 'another-key' });
    await advance(0);
    expect(h.syncNotes).not.toHaveBeenCalled();
    await eventDispatcher.dispatch('sync-book-notes', { bookKey: 'h1-key' });
    await advance(0);
    expect(h.syncNotes).toHaveBeenCalledExactlyOnceWith([], 'h1', 'm1', 'both');
  });
});
