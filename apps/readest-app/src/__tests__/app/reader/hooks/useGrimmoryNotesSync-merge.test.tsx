// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { GrimmoryPassDeps } from '@/services/grimmory/notesPass';
import type { BookNote } from '@/types/book';

// An excerpt is never drawn, and overlays are keyed by CFI: removing one for
// a deleted excerpt would erase the highlight made on the same selection.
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
  const cfi = 'epubcfi(/6/8!/4/2/12,/1:0,/1:9)';
  const note = { cfi, text: 'Curiouser', note: '', createdAt: 1, updatedAt: 1 };
  return {
    makeStore,
    state: {
      config: {
        location: 'epubcfi(/6/8!/4/2/1:0)',
        booknotes: [
          { ...note, id: 'h1', type: 'annotation', style: 'highlight', color: 'yellow' },
          { ...note, id: 'e1', type: 'excerpt' },
        ],
      },
      upserts: [] as BookNote[],
      deleteIds: [] as string[],
      isUnmatched: false,
      file: null as File | null,
    },
    view: {
      renderer: { primaryIndex: 0, getContents: () => [{ index: 0 }, { index: 3 }] },
      addAnnotation: vi.fn(),
    },
  };
});

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {} }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: h.makeStore({
    settings: {
      grimmory: {
        enabled: true,
        serverUrl: 'http://grimmory',
        username: 'u',
        password: 'p',
        syncNotes: true,
        syncBookStates: false,
        syncStats: false,
      },
      globalReadSettings: { customHighlightColors: {} },
    },
  }),
}));
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(
    h.makeStore({
      getConfig: () => h.state.config,
      setConfig: (_key: string, update: { booknotes: unknown[] }) => {
        h.state.config = { ...h.state.config, ...update } as typeof h.state.config;
      },
      getBookData: () => ({
        book: { hash: 'b', title: 'Alice', format: 'EPUB' },
        bookDoc: { toc: [] },
        file: h.state.file,
      }),
    }),
  ),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: h.makeStore({ getView: () => h.view }),
}));
vi.mock('@/services/grimmory/GrimmoryClient', () => ({
  GrimmoryClient: class {},
  grimmoryAccountKey: () => 'account',
  grimmoryConnection: () => ({}),
}));
vi.mock('@/services/grimmory/GrimmorySyncStore', () => ({ GrimmorySyncStore: class {} }));
vi.mock('@/services/sync/dataFlow/log', () => ({ recordExchange: vi.fn() }));
vi.mock('@/services/grimmory/notesPass', () => ({
  runGrimmoryPass: async (deps: GrimmoryPassDeps) => {
    if (h.state.isUnmatched) deps.onUnmatched();
    else deps.mergeNotes(h.state.upserts, h.state.deleteIds);
  },
}));

import { eventDispatcher } from '@/utils/event';
import { useGrimmoryNotesSync } from '@/app/reader/hooks/useGrimmoryNotesSync';

const tombstoned = (id: string) =>
  h.state.config.booknotes.find((n) => n.id === id) as { deletedAt?: number };

describe('useGrimmoryNotesSync merging deletions', () => {
  afterEach(cleanup);

  test('a deleted excerpt leaves the highlight on its passage drawn', async () => {
    h.state.deleteIds = ['e1'];
    renderHook(() => useGrimmoryNotesSync('b-1'));
    await waitFor(() => expect(tombstoned('e1').deletedAt).toBeTruthy());
    expect(h.view.addAnnotation).not.toHaveBeenCalled();
  });

  test('a deleted highlight still has its overlay removed', async () => {
    h.view.addAnnotation.mockClear();
    h.state.deleteIds = ['h1'];
    renderHook(() => useGrimmoryNotesSync('b-1'));
    await waitFor(() => expect(tombstoned('h1').deletedAt).toBeTruthy());
    expect(h.view.addAnnotation).toHaveBeenCalledWith(expect.objectContaining({ id: 'h1' }), true);
  });

  // A page beside the primary one, as in a two-page spread (#10084).
  test('a new highlight is drawn on any page shown', async () => {
    h.view.addAnnotation.mockClear();
    const [note] = h.state.config.booknotes;
    h.state.deleteIds = [];
    h.state.upserts = [{ ...(note as BookNote), id: 'h2', deletedAt: null }];
    renderHook(() => useGrimmoryNotesSync('b-1'));
    await waitFor(() => expect(h.state.config.booknotes.some(({ id }) => id === 'h2')).toBe(true));
    expect(h.view.addAnnotation).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'h2' }));
  });
});

describe('a book Grimmory does not have (#10186)', () => {
  const toast = vi.fn();
  const upload = vi.fn();
  const openBook = async (file: File | null) => {
    h.state.isUnmatched = true;
    h.state.file = file;
    renderHook(() => useGrimmoryNotesSync('b-1'));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const { message, action } = toast.mock.calls[0]![0].detail;
    expect(message).toMatch(/^Book not found in Grimmory/);
    return action;
  };
  beforeEach(() => {
    vi.clearAllMocks();
    eventDispatcher.on('toast', toast);
    eventDispatcher.on('grimmory-upload-book', upload);
  });
  afterEach(() => {
    cleanup();
    eventDispatcher.off('toast', toast);
    eventDispatcher.off('grimmory-upload-book', upload);
  });

  test('can be uploaded from the message', async () => {
    const action = await openBook(new File(['text'], 'a.epub'));
    expect(action?.label).toBe('Upload Book');
    action.onClick();
    expect(upload.mock.calls[0]![0].detail).toEqual({ bookKey: 'b-1' });
  });

  test('is only reported when it is a feed, which has no file', async () => {
    expect(await openBook(null)).toBeUndefined();
  });
});
