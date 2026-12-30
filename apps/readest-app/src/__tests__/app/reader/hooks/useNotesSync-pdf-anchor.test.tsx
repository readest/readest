import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { BookNote } from '@/types/book';

// KOReader anchors a PDF highlight by page coordinates and can't build the
// pdf.js cfi Readest draws it by, so the KOReader plugin pushes PDF notes with
// only their page and text. The pull dropped every cfi-less note of a
// fixed-layout book, so highlights made in KOReader never showed in Readest.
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

  const pageDoc = (text: string) => {
    const doc = document.implementation.createHTMLDocument('');
    doc.body.innerHTML =
      '<div id="canvas"></div>' +
      `<div class="textLayer"><span>${text}</span></div>` +
      '<div class="annotationLayer"></div>';
    return doc;
  };

  return {
    makeStore,
    location: 'epubcfi(/6/2!)',
    book: { hash: 'r', format: 'PDF', metaHash: 'm1' },
    pages: [pageDoc('Cover'), pageDoc('Am Beginn des Wahlabends waren die Demokraten')],
    state: {
      syncedNotes: null as unknown[] | null,
      config: { location: 'epubcfi(/6/2!)', booknotes: [] as unknown[] },
    },
    setConfigMock: vi.fn(),
    syncNotesMock: vi.fn(async () => {}),
    view: {
      // The reader is on page 2 (section 1), where the pulled highlight is.
      renderer: { getContents: () => [{ index: 1 }], primaryIndex: 1 },
      addAnnotation: vi.fn(),
    },
  };
});

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1' } }),
}));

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
        book: h.book,
        bookDoc: {
          sections: h.pages.map((doc, id) => ({ id, createDocument: async () => doc })),
        },
      }),
    }),
  ),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: h.makeStore({ getView: () => h.view, getViewsById: () => [h.view] }),
}));

vi.mock('@/app/reader/utils/globalAnnotations', () => ({
  removeGlobalAnnotationOverlays: vi.fn(),
}));

vi.mock('@/app/reader/hooks/useWindowActiveChanged', () => ({ useWindowActiveChanged: () => {} }));

import { useNotesSync } from '@/app/reader/hooks/useNotesSync';

const savedNote = (id: string) => {
  const call = h.setConfigMock.mock.calls.at(-1);
  return (call?.[1] as { booknotes: BookNote[] } | undefined)?.booknotes.find((n) => n.id === id);
};

const koreaderNote = (overrides: Partial<BookNote>): BookNote => ({
  id: 'ko1',
  type: 'annotation',
  bookHash: 'r',
  metaHash: 'm1',
  cfi: '',
  page: 2,
  text: 'Beginn des Wahl­abends',
  style: 'highlight',
  color: 'yellow',
  note: '',
  createdAt: 1000,
  updatedAt: 3000,
  ...overrides,
});

describe('useNotesSync pulled KOReader PDF notes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.state.config = { location: h.location, booknotes: [] };
  });

  afterEach(() => {
    cleanup();
  });

  test('a cfi-less KOReader PDF highlight is anchored at its text on its page', async () => {
    h.state.syncedNotes = [koreaderNote({})];

    renderHook(() => useNotesSync('r-1'));

    await waitFor(() => expect(h.setConfigMock).toHaveBeenCalled());
    const saved = savedNote('ko1');
    // Page 2 is section 1 (/6/4); the text layer is <body>'s second child and
    // the match covers "Beginn des Wahlabends" in its span.
    expect(saved?.cfi).toBe('epubcfi(/6/4!/4/4/2,/1:3,/1:24)');
    expect(saved?.text).toBe('Beginn des Wahl­abends');
    // The cfi is derived, not an edit: the content keeps its own timestamp.
    expect(saved?.updatedAt).toBe(3000);
    expect(h.view.addAnnotation).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'ko1', cfi: saved?.cfi }),
    );
  });

  // Each page of a two-page spread is a section, and only one is the primary:
  // a highlight for the other was saved but not drawn (#10084).
  test('a highlight on the second page shown is drawn too, one on another page is not', async () => {
    const { renderer } = h.view;
    h.view.renderer = { getContents: () => [{ index: 0 }, { index: 1 }], primaryIndex: 0 };
    const cfi = 'epubcfi(/6/4!/4/4/2,/1:3,/1:24)';
    const elsewhere = { ...koreaderNote({}), id: 'far', cfi: 'epubcfi(/6/8!/4/4/2,/1:3,/1:24)' };
    h.state.syncedNotes = [{ ...koreaderNote({}), cfi }, elsewhere];

    renderHook(() => useNotesSync('r-1'));

    await waitFor(() => expect(h.setConfigMock).toHaveBeenCalled());
    h.view.renderer = renderer;
    expect(h.view.addAnnotation.mock.calls.map(([note]) => note.id)).toEqual(['ko1']);
  });

  test('anchoring keeps the incoming updatedAt, so it does not beat a newer local edit', async () => {
    const localEdit: BookNote = {
      ...koreaderNote({}),
      cfi: 'epubcfi(/6/4!/4/4/2,/1:3,/1:24)',
      note: 'edited here',
      color: 'red',
      updatedAt: 5000,
    };
    h.state.config = { location: h.location, booknotes: [localEdit] };
    h.state.syncedNotes = [koreaderNote({})]; // older content, updatedAt 3000

    renderHook(() => useNotesSync('r-1'));

    await waitFor(() => expect(h.setConfigMock).toHaveBeenCalled());
    const saved = savedNote('ko1');
    expect(saved?.note).toBe('edited here');
    expect(saved?.color).toBe('red');
    expect(saved?.updatedAt).toBe(5000);
  });

  // Not the first match of any of these texts, so a fresh search would move it.
  const LOCAL_CFI = 'epubcfi(/6/4!/4/4/2,/1:25,/1:30)';

  test.each([
    ['recolored', { color: 'green' as const }, LOCAL_CFI],
    ['its text corrected to words the page lacks', { text: 'Wahlabents' }, LOCAL_CFI],
    ['moved to other text', { text: 'Demokraten' }, 'epubcfi(/6/4!/4/4/2,/1:35,/1:45)'],
  ])('a highlight placed here and %s in KOReader', async (_name, edit, cfi) => {
    const local = koreaderNote({ cfi: LOCAL_CFI, updatedAt: 2500 });
    h.state.config = { location: h.location, booknotes: [local] };
    h.state.syncedNotes = [koreaderNote(edit)];

    renderHook(() => useNotesSync('r-1'));

    await waitFor(() => expect(h.setConfigMock).toHaveBeenCalled());
    expect(savedNote('ko1')).toMatchObject({ ...edit, cfi, updatedAt: 3000 });
  });

  test('a cfi-less KOReader PDF bookmark is anchored at the start of its page', async () => {
    h.state.syncedNotes = [koreaderNote({ id: 'ko2', type: 'bookmark', text: '' })];

    renderHook(() => useNotesSync('r-1'));

    await waitFor(() => expect(h.setConfigMock).toHaveBeenCalled());
    expect(savedNote('ko2')?.cfi).toBe('epubcfi(/6/4!)');
  });
});
