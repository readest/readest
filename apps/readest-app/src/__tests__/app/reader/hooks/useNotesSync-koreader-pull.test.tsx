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
    getView: vi.fn(),
    state: {
      syncedNotes: null as unknown[] | null,
      config: { location: 'epubcfi(/6/2!/2/2/1:0)', booknotes: [] as unknown[] },
    },
    setConfigMock: vi.fn(),
    syncNotesMock: vi.fn(async () => {}),
  };
});

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));

vi.mock('@/hooks/useSync', () => ({
  useSync: () => ({
    syncedNotes: h.state.syncedNotes,
    syncNotes: h.syncNotesMock,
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
  useReaderStore: h.makeStore({ getView: h.getView, getViewsById: () => [] }),
}));

vi.mock('@/app/reader/hooks/useWindowActiveChanged', () => ({ useWindowActiveChanged: () => {} }));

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

// Issue #9073: so did every CrossPoint clipping, in both directions.
describe('useNotesSync with CrossPoint clippings', () => {
  const clipping = (id: string, spine: number, start: number, end: number, text: string) => ({
    id,
    type: 'annotation',
    bookHash: 'r',
    metaHash: 'm1',
    cfi: '',
    text,
    note: '',
    crosspoint: { spine, start_offset: start, end_offset: end },
    createdAt: 1000,
    updatedAt: 3000,
  });
  const clippings = [
    clipping('a', 0, 0, 5, 'first'),
    clipping('b', 0, 15, 18, 'two'),
    clipping('c', 1, 7, 10, 'one'),
  ];
  const cfis: Record<string, string> = {
    a: 'epubcfi(/6/2!/2/2,/1:0,/1:5)',
    b: 'epubcfi(/6/2!/2/4,/1:6,/1:9)',
    c: 'epubcfi(/6/4!/2/2,/1:7,/1:10)',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    h.state.syncedNotes = null;
  });

  afterEach(() => {
    cleanup();
    h.getView.mockReset();
    h.state.config.booknotes = [];
  });

  test('parses a chapter once per pull, and places each clipping in its own chapter', async () => {
    h.state.syncedNotes = clippings;
    renderHook(() => useNotesSync('r-1'));

    await waitFor(() => expect(h.setConfigMock).toHaveBeenCalledTimes(1));
    expect(savedCfis()).toEqual(cfis);
    expect(parses()).toEqual([1, 1]);
  });

  test.each([
    false,
    true,
  ])('parses each chapter once per push with the reader open: %s', async (open) => {
    if (open)
      h.getView.mockReturnValue({ renderer: { getContents: () => [{ index: 2, doc: document }] } });
    h.state.config.booknotes = clippings.map((note) => ({
      ...note,
      cfi: cfis[note.id],
      crosspoint: undefined,
    }));
    renderHook(() => useNotesSync('r-1'));

    await waitFor(() => expect(h.syncNotesMock).toHaveBeenCalledTimes(1));
    const [notes] = h.syncNotesMock.mock.calls[0] as unknown as [BookNote[]];
    expect(notes.map((note) => note.crosspoint)).toEqual(clippings.map((note) => note.crosspoint));
    if (open)
      expect(notes.map((note) => note.xpointer0)).toEqual([
        '/body/DocFragment[1]/body/p[1]/text().0',
        '/body/DocFragment[1]/body/p[2]/text().6',
        '/body/DocFragment[2]/body/p[1]/text().7',
      ]);
    expect(parses()).toEqual([1, 1]);
  });
});

// Issue #10121: placing a note in the book stamped it now, so an old one from another
// app beat what was done here since.
describe('useNotesSync pulling a note older than what was done here', () => {
  const anchors = {
    KOReader: {
      xpointer0: '/body/DocFragment[1]/body/p[1]/text().0',
      xpointer1: '/body/DocFragment[1]/body/p[1]/text().5',
    },
    CrossPoint: { crosspoint: { spine: 0, start_offset: 0, end_offset: 5 } },
  };
  const cfi = 'epubcfi(/6/2!/2/2,/1:0,/1:5)';
  const pulled = (app: keyof typeof anchors) => ({
    id: 'a',
    type: 'annotation',
    bookHash: 'r',
    metaHash: 'm1',
    cfi: '',
    text: 'first',
    note: 'from the other app',
    createdAt: 1000,
    updatedAt: 3000,
    ...anchors[app],
  });
  const saved = () => {
    const { booknotes } = h.setConfigMock.mock.calls.at(-1)![1] as { booknotes: BookNote[] };
    return booknotes;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    h.state.syncedNotes = null;
    h.state.config.booknotes = [];
  });

  afterEach(() => {
    cleanup();
    h.state.config.booknotes = [];
  });

  test.each([
    'KOReader',
    'CrossPoint',
  ] as const)('a new one from %s keeps its date', async (app) => {
    h.state.syncedNotes = [pulled(app)];
    renderHook(() => useNotesSync('r-1'));

    await waitFor(() => expect(h.setConfigMock).toHaveBeenCalledTimes(1));
    expect(saved()).toMatchObject([{ id: 'a', cfi, updatedAt: 3000 }]);
  });

  test.each(['KOReader', 'CrossPoint'] as const)('an edit here since stays, %s', async (app) => {
    h.state.config.booknotes = [{ ...pulled(app), cfi, note: 'edited here', updatedAt: 5000 }];
    h.state.syncedNotes = [pulled(app)];
    renderHook(() => useNotesSync('r-1'));

    await waitFor(() => expect(h.setConfigMock).toHaveBeenCalledTimes(1));
    expect(saved()).toMatchObject([{ id: 'a', note: 'edited here', updatedAt: 5000 }]);
  });

  test.each([
    'KOReader',
    'CrossPoint',
  ] as const)('one deleted here since stays deleted, %s', async (app) => {
    h.state.config.booknotes = [{ ...pulled(app), cfi, deletedAt: 5000 }];
    h.state.syncedNotes = [pulled(app)];
    renderHook(() => useNotesSync('r-1'));

    await waitFor(() => expect(h.setConfigMock).toHaveBeenCalledTimes(1));
    expect(saved()).toMatchObject([{ id: 'a', deletedAt: 5000 }]);
  });

  // The server never gets the place worked out here, so each pull brings the note without it.
  test('one placed here before is not looked up again', async () => {
    const placed = { ...pulled('KOReader'), ...anchors.CrossPoint, cfi, page: 7, updatedAt: 2500 };
    h.state.config.booknotes = [placed];
    h.state.syncedNotes = [{ ...pulled('KOReader'), note: 'edited there' }];
    renderHook(() => useNotesSync('r-1'));

    await waitFor(() => expect(h.setConfigMock).toHaveBeenCalledTimes(1));
    expect(saved()).toMatchObject([{ cfi, page: 7, note: 'edited there', updatedAt: 3000 }]);
    expect(parses()).toEqual([0, 0]);
  });
});
