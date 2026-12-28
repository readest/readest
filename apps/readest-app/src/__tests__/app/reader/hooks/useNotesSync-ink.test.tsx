// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => {
  const makeStore = <T,>(state: T) => {
    const fn = <R,>(selector?: (s: T) => R) => (selector ? selector(state) : state) as R | T;
    (fn as unknown as { getState: () => T }).getState = () => state;
    return fn as {
      (): T;
      <R>(selector: (s: T) => R): R;
      getState: () => T;
    };
  };

  const note = {
    id: 'n1',
    type: 'annotation',
    cfi: 'epubcfi(/6/4!/4/2/1:0)',
    text: 'hello',
    note: '',
    createdAt: 1000,
    updatedAt: 1000,
  };
  const drawing = (updatedAt: number) => ({
    id: 'ink-1',
    type: 'ink',
    cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:5)',
    text: 'hello',
    note: '',
    ink: [{ id: 's', color: '#000', width: 0.004, points: [[0, 0]] }],
    createdAt: 1000,
    updatedAt,
  });
  const booknotes = [note, drawing(3000)];

  return {
    makeStore,
    booknotes,
    state: { config: { location: undefined as string | undefined, booknotes } },
    note,
    drawing,
    syncNotesMock: vi.fn(async () => {}),
    view: {
      renderer: { getContents: () => [{ doc: {}, index: 0 }], primaryIndex: 0 },
    } as unknown,
  };
});

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1' } }),
}));

vi.mock('@/hooks/useSync', () => ({
  useSync: () => ({
    syncedNotes: null,
    syncNotes: h.syncNotesMock,
    lastSyncedAtNotes: 2000,
    useSyncInited: true,
  }),
}));

vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(
    h.makeStore({
      getConfig: () => h.state.config,
      setConfig: vi.fn(),
      getBookData: () => ({ book: { hash: 'h1', format: 'EPUB', metaHash: 'm1' } }),
    }),
  ),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: h.makeStore({ getView: () => h.view, getViewsById: () => [] }),
}));

vi.mock('@/utils/xcfi', () => ({
  getXPointerFromCFI: async () => ({ pos0: '/body/p[1]/text().0', pos1: '/body/p[1]/text().5' }),
  getCFIFromXPointer: async () => undefined,
  XCFI: class {},
}));

vi.mock('@/app/reader/hooks/useWindowActiveChanged', () => ({ useWindowActiveChanged: () => {} }));

import { useNotesSync } from '@/app/reader/hooks/useNotesSync';

describe('useNotesSync with handwriting', () => {
  afterEach(() => {
    cleanup();
  });

  const pushed = () => (h.syncNotesMock.mock.calls.at(-1) as unknown as [{ id: string }[]])[0];

  test('pushes a changed drawing with its strokes, but no xpointer', async () => {
    const { rerender } = renderHook(() => useNotesSync('h1-key'));
    h.state.config = {
      location: 'epubcfi(/6/4!/4/2/1:0)',
      booknotes: [h.note, h.drawing(3000)],
    };
    rerender();

    await waitFor(() => expect(h.syncNotesMock).toHaveBeenCalled());
    const notes = pushed() as unknown as {
      id: string;
      ink?: unknown[];
      xpointer0?: string;
    }[];
    const ink = notes.find((n) => n.id === 'ink-1')!;
    expect(ink.ink).toHaveLength(1);
    // KOReader turns any pulled note with an xpointer into a highlight.
    expect(ink.xpointer0).toBeUndefined();
    expect(notes.find((n) => n.id === 'n1')!.xpointer0).toBe('/body/p[1]/text().0');
  });

  test('does not push an unchanged drawing again', async () => {
    h.syncNotesMock.mockClear();
    h.state.config = { location: undefined, booknotes: [] };
    const { rerender } = renderHook(() => useNotesSync('h1-key'));
    h.state.config = {
      location: 'epubcfi(/6/4!/4/2/1:0)',
      booknotes: [h.note, h.drawing(1000)],
    };
    rerender();

    await waitFor(() => expect(h.syncNotesMock).toHaveBeenCalled());
    expect(pushed().map((n) => n.id)).toEqual(['n1']);
  });

  // An answer typed into a book's form field is a note too (#8863).
  test('pushes a form answer with its value, but no xpointer', async () => {
    h.syncNotesMock.mockClear();
    h.state.config = { location: undefined, booknotes: [] };
    const { rerender } = renderHook(() => useNotesSync('h1-key'));
    const answer = {
      id: 'form-1',
      type: 'form',
      cfi: 'epubcfi(/6/4!/4/2,/3,/4)',
      note: 'Saturn V',
      createdAt: 3000,
      updatedAt: 3000,
    };
    h.state.config = {
      location: 'epubcfi(/6/4!/4/2/1:0)',
      booknotes: [h.note, answer] as typeof h.booknotes,
    };
    rerender();

    await waitFor(() => expect(h.syncNotesMock).toHaveBeenCalled());
    const form = (pushed() as unknown as { id: string; note: string; xpointer0?: string }[]).find(
      (n) => n.id === 'form-1',
    )!;
    expect(form.note).toBe('Saturn V');
    expect(form.xpointer0).toBeUndefined();
  });
});
