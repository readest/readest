import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { BookNote } from '@/types/book';

// Issue #9067: a pull parsed the chapter again for every KOReader highlight in it.
const h = vi.hoisted(() => {
  const makeStore = <T,>(state: T) => {
    const fn = <R,>(selector?: (s: T) => R) => (selector ? selector(state) : state) as R | T;
    (fn as unknown as { getState: () => T }).getState = () => state;
    return fn as { (): T; <R>(selector: (s: T) => R): R; getState: () => T };
  };
  const chapter = (name: string) => ({
    createDocument: vi.fn(async () =>
      new DOMParser().parseFromString(
        `<html xmlns="http://www.w3.org/1999/xhtml"><body><p>${name} one</p><p>${name} two</p></body></html>`,
        'application/xhtml+xml',
      ),
    ),
  });
  return {
    makeStore,
    sections: [chapter('first'), chapter('second')],
    state: {
      syncedNotes: null as unknown[] | null,
      config: { location: 'epubcfi(/6/2!/2/2/1:0)', booknotes: [] as unknown[] },
    },
    setConfigMock: vi.fn(),
  };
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

vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(
    h.makeStore({
      getConfig: () => h.state.config,
      setConfig: h.setConfigMock,
      getBookData: () => ({
        book: { hash: 'r', format: 'EPUB', metaHash: 'm1' },
        bookDoc: { sections: h.sections },
      }),
    }),
  ),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: h.makeStore({ getView: () => null, getViewsById: () => [] }),
}));

import { useNotesSync } from '@/app/reader/hooks/useNotesSync';

const highlight = (id: string, chapter: number, paragraph: number) => ({
  id,
  type: 'annotation',
  bookHash: 'r',
  metaHash: 'm1',
  cfi: '',
  xpointer0: `/body/DocFragment[${chapter}]/body/p[${paragraph}]/text().0`,
  xpointer1: `/body/DocFragment[${chapter}]/body/p[${paragraph}]/text().5`,
  note: '',
  createdAt: 1000,
  updatedAt: 3000,
});

const savedCfis = () => {
  const { booknotes } = h.setConfigMock.mock.calls.at(-1)![1] as { booknotes: BookNote[] };
  return Object.fromEntries(booknotes.map((note) => [note.id, note.cfi]));
};

const parses = () => h.sections.map((section) => section.createDocument.mock.calls.length);

describe('useNotesSync pulling KOReader highlights', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  test('parses a chapter once per pull, and places each highlight in its own chapter', async () => {
    h.state.syncedNotes = [highlight('a', 1, 1), highlight('b', 1, 2), highlight('c', 2, 1)];
    const { rerender } = renderHook(() => useNotesSync('r-1'));

    await waitFor(() => expect(h.setConfigMock).toHaveBeenCalledTimes(1));
    expect(savedCfis()).toEqual({
      a: 'epubcfi(/6/2!/2/2,/1:0,/1:5)',
      b: 'epubcfi(/6/2!/2/4,/1:0,/1:5)',
      c: 'epubcfi(/6/4!/2/2,/1:0,/1:5)',
    });
    expect(parses()).toEqual([1, 1]);

    // The chapter is released with the pull.
    h.state.syncedNotes = [highlight('d', 2, 2)];
    rerender();
    await waitFor(() => expect(h.setConfigMock).toHaveBeenCalledTimes(2));
    expect(savedCfis()).toMatchObject({ d: 'epubcfi(/6/4!/2/4,/1:0,/1:5)' });
    expect(parses()).toEqual([1, 2]);
  });
});
