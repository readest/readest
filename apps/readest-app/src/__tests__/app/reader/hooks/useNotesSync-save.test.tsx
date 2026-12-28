import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';

// Highlights from another device stayed in memory until a page was turned or the book was closed:
// an app that ended before that lost them.
const h = vi.hoisted(() => {
  const makeStore = <T,>(state: T) => {
    const fn = <R,>(selector?: (s: T) => R) => (selector ? selector(state) : state) as R | T;
    (fn as unknown as { getState: () => T }).getState = () => state;
    return fn as { (): T; <R>(selector: (s: T) => R): R; getState: () => T };
  };
  const state = {
    syncedNotes: null as unknown[] | null,
    config: {} as Record<string, unknown>,
    previewMode: false,
  };
  const book = { hash: 'r', format: 'EPUB', metaHash: 'm1' };
  const settings = { globalViewSettings: {} };
  return { makeStore, state, book, settings, saveBookConfig: vi.fn(async () => {}) };
});

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
vi.mock('@/hooks/useSync', () => ({
  useSync: () => ({
    syncedNotes: h.state.syncedNotes,
    syncNotes: vi.fn(async () => {}),
    lastSyncedAtNotes: 2000,
    useSyncInited: true,
  }),
}));
vi.mock('@/services/environment', async (original) => ({
  ...(await original<object>()),
  getInitializedAppService: () => ({ saveBookConfig: h.saveBookConfig }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: h.makeStore({ settings: h.settings }),
}));
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(
    h.makeStore({
      getConfig: () => h.state.config,
      setConfig: (_key: string, change: object) => {
        h.state.config = { ...h.state.config, ...change };
      },
      getBookData: () => ({ book: h.book, bookDoc: { sections: [] } }),
    }),
  ),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: h.makeStore({
    getView: () => null,
    getViewsById: () => [],
    getViewState: () => ({ previewMode: h.state.previewMode }),
  }),
}));
vi.mock('@/app/reader/hooks/useWindowActiveChanged', () => ({ useWindowActiveChanged: () => {} }));

import { useNotesSync } from '@/app/reader/hooks/useNotesSync';

const cfi = 'epubcfi(/6/2!/2/2,/1:0,/1:5)';
const pulled = {
  id: 'a',
  type: 'annotation',
  bookHash: 'r',
  metaHash: 'm1',
  cfi,
  note: '',
  createdAt: 1000,
  updatedAt: 3000,
};
const location = 'epubcfi(/6/2!/2/2/1:0)';

beforeEach(() => {
  vi.clearAllMocks();
  h.state.config = { location, booknotes: [], updatedAt: 1500 };
  h.state.syncedNotes = [pulled];
  h.state.previewMode = false;
});
afterEach(cleanup);

test('saves highlights as they arrive, and leaves the reading position its time', async () => {
  renderHook(() => useNotesSync('r-1'));

  await waitFor(() => expect(h.saveBookConfig).toHaveBeenCalledTimes(1));
  // A new updatedAt would let this device's position win over a newer one (#4222).
  const saved = {
    location,
    updatedAt: 1500,
    booknotes: [expect.objectContaining({ id: 'a', cfi })],
  };
  expect(h.saveBookConfig).toHaveBeenCalledWith(h.book, saved, h.settings);
});

test('does not save the place of a preview', async () => {
  h.state.previewMode = true;
  renderHook(() => useNotesSync('r-1'));

  await waitFor(() => expect(h.state.config['booknotes']).toHaveLength(1));
  expect(h.saveBookConfig).not.toHaveBeenCalled();
});
