// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { bookOrbitNoteId } from '@/services/bookorbit/noteMapping';
import type { BookNote, ReadingStatus } from '@/types/book';
import { NOTE_PREFIX } from '@/types/view';

const HASH = 'a'.repeat(32);
const BOOK_KEY = `${HASH}-0`;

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

  const makeInitialState = () => ({
    config: {
      location: 'epubcfi(/6/4!/4/2/1:0)',
      booknotes: [] as BookNote[],
      updatedAt: 1000,
    } as { location: string; booknotes: BookNote[]; updatedAt: number } | null,
    libraryBook: {
      hash: 'a'.repeat(32),
      title: 'Test Book',
      author: 'Author',
      readingStatus: undefined as ReadingStatus | undefined,
      readingStatusUpdatedAt: undefined as number | undefined,
    } as {
      hash: string;
      title: string;
      author: string;
      readingStatus: ReadingStatus | undefined;
      readingStatusUpdatedAt: number | undefined;
    } | null,
    bookData: {
      book: {
        hash: 'a'.repeat(32),
        title: 'Test Book',
        author: 'Author',
        format: 'EPUB',
        readingStatus: undefined as ReadingStatus | undefined,
        readingStatusUpdatedAt: undefined as number | undefined,
      },
      bookDoc: { toc: [] } as { toc: unknown[] } | null,
    },
    settings: {
      bookorbit: {
        enabled: true,
        serverUrl: 'https://bookorbit.example',
        username: 'alice',
        userkey: 'secret',
        syncProgress: false,
        syncNotes: true,
        syncStats: false,
        syncBookStates: true,
      },
    },
    hasView: true,
    renderedSectionIndices: [1] as number[],
  });

  const state = makeInitialState();

  const addAnnotationMock = vi.fn();
  const removeOverlaysMock = vi.fn();
  const saveConfigMock = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
  const runPassMock = vi.fn();
  const recordExchangeMock = vi.fn();
  const getIndexFromCfiMock = vi.fn<(...args: unknown[]) => number>(() => 1);
  const getXPointerFromCFIMock = vi.fn();
  const getCFIFromXPointerMock = vi.fn();
  const getCFIFromXPointerRangeMock = vi.fn();

  return {
    makeStore,
    makeInitialState,
    state,
    addAnnotationMock,
    removeOverlaysMock,
    saveConfigMock,
    runPassMock,
    recordExchangeMock,
    getIndexFromCfiMock,
    getXPointerFromCFIMock,
    getCFIFromXPointerMock,
    getCFIFromXPointerRangeMock,
  };
});

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({
    envConfig: { name: 'env' },
    appService: { openDatabase: vi.fn() },
  }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

vi.mock('@/app/reader/utils/annotatorUtil', () => ({
  removeBookNoteOverlays: (...args: unknown[]) => h.removeOverlaysMock(...args),
}));

vi.mock('@/utils/xcfi', () => ({
  getXPointerFromCFI: (...args: unknown[]) => h.getXPointerFromCFIMock(...args),
  getCFIFromXPointer: (...args: unknown[]) => h.getCFIFromXPointerMock(...args),
  getCFIFromXPointerRange: (...args: unknown[]) => h.getCFIFromXPointerRangeMock(...args),
}));

vi.mock('@/utils/cfi', () => ({
  getIndexFromCfi: (...args: unknown[]) => h.getIndexFromCfiMock(...args),
}));

vi.mock('@/services/nav', () => ({
  findTocItemBS: vi.fn(),
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: h.makeStore({
    get settings() {
      return h.state.settings;
    },
  }),
}));

vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: h.makeStore({
    getConfig: () => h.state.config,
    setConfig: (_bookKey: string, partial: Partial<NonNullable<typeof h.state.config>>) => {
      if (h.state.config) {
        const nextPartial = partial.booknotes
          ? { ...partial, booknotes: partial.booknotes.filter((n) => n.cfi) }
          : partial;
        h.state.config = { ...h.state.config, ...nextPartial };
      }
    },
    saveConfig: (...args: unknown[]) => h.saveConfigMock(...args),
    getBookData: () => h.state.bookData,
  }),
  useBookConfig: () => h.state.config,
}));

vi.mock('@/store/libraryStore', () => ({
  useLibraryStore: h.makeStore({
    getBookByHash: (hash: string) =>
      h.state.libraryBook && hash === h.state.libraryBook.hash ? h.state.libraryBook : undefined,
  }),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () =>
      h.state.hasView
        ? {
            renderer: {
              primaryIndex: 1,
              getContents: () =>
                h.state.renderedSectionIndices.map((index) => ({ index, doc: document })),
            },
            addAnnotation: h.addAnnotationMock,
            getCFIProgress: vi.fn(async () => ({ location: { current: 2 } })),
          }
        : null,
  }),
}));

vi.mock('@/app/reader/hooks/useWindowActiveChanged', () => ({
  useWindowActiveChanged: vi.fn(),
}));

vi.mock('@/services/sync/dataFlow/log', () => ({
  recordExchange: (...args: unknown[]) => h.recordExchangeMock(...args),
}));

vi.mock('@/services/bookorbit/BookOrbitClient', () => ({
  BookOrbitClient: class {},
}));

vi.mock('@/services/bookorbit/BookOrbitSyncStore', () => ({
  BookOrbitSyncStore: class {},
}));

vi.mock('@/services/bookorbit/notesPass', async () => {
  const actual = await vi.importActual<typeof import('@/services/bookorbit/notesPass')>(
    '@/services/bookorbit/notesPass',
  );
  return {
    ...actual,
    runBookOrbitNotesPass: (...args: unknown[]) => h.runPassMock(...args),
  };
});

import { useBookOrbitNotesSync } from '@/app/reader/hooks/useBookOrbitNotesSync';

const flushMicrotasks = async () => {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
};

describe('useBookOrbitNotesSync', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 7, 5, 12, 0, 0));
    vi.resetAllMocks();
    Object.assign(h.state, h.makeInitialState());
    h.saveConfigMock.mockResolvedValue(undefined);
    h.getIndexFromCfiMock.mockReturnValue(1);
    h.runPassMock.mockResolvedValue({ pushed: 0, pulled: 0 });
  });

  afterEach(async () => {
    await act(async () => {
      cleanup();
      await flushMicrotasks();
    });
    vi.useRealTimers();
  });

  test('persists pulled notes via saveConfig before committing state and draws highlight + note bubble overlays', async () => {
    const order: string[] = [];
    h.saveConfigMock.mockImplementationOnce(async (_env, _key, nextConfig) => {
      order.push(`save:${(nextConfig as { booknotes: BookNote[] }).booknotes.length}`);
      // Store has not yet been mutated before saveConfig resolves.
      expect(h.state.config!.booknotes).toHaveLength(0);
    });
    h.addAnnotationMock.mockImplementation(() => {
      order.push('overlay');
    });

    const pulled: BookNote = {
      id: bookOrbitNoteId(HASH, 'annotation', '/body/DocFragment[2]/body/p[1]/text().0'),
      type: 'annotation',
      cfi: 'epubcfi(/6/4!/4/2/1:0)',
      xpointer0: '/body/DocFragment[2]/body/p[1]/text().0',
      text: 'remote quote',
      note: 'hello',
      style: 'highlight',
      color: 'yellow',
      createdAt: 2000,
      updatedAt: 2000,
      deletedAt: undefined,
    };
    h.runPassMock.mockImplementationOnce(async (deps) => {
      await deps.mergeNotes([pulled], [], { reviveIds: new Set([pulled.id]), passStart: 3000 });
      order.push('ack');
      return { pushed: 0, pulled: 1 };
    });

    const { unmount } = renderHook(() => useBookOrbitNotesSync(BOOK_KEY));
    await act(async () => {
      await flushMicrotasks();
    });

    expect(order).toEqual(['save:1', 'overlay', 'overlay', 'ack']);
    expect(h.state.config!.booknotes).toHaveLength(1);
    expect(h.addAnnotationMock).toHaveBeenCalledWith(pulled);
    expect(h.addAnnotationMock).toHaveBeenCalledWith({
      ...pulled,
      value: `${NOTE_PREFIX}${pulled.cfi}`,
    });
    expect(h.recordExchangeMock).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'notes' }),
      expect.any(Object),
    );
    expect(h.recordExchangeMock.mock.calls[0]).toHaveLength(2);

    await act(async () => {
      unmount();
      await flushMicrotasks();
    });
  });

  test('propagates saveConfig failure without mutating state or overlays', async () => {
    h.saveConfigMock.mockRejectedValueOnce(new Error('disk full'));
    const pulled: BookNote = {
      id: bookOrbitNoteId(HASH, 'annotation', '/body/DocFragment[2]/body/p[1]/text().0'),
      type: 'annotation',
      cfi: 'epubcfi(/6/4!/4/2/1:0)',
      xpointer0: '/body/DocFragment[2]/body/p[1]/text().0',
      text: 'remote quote',
      note: 'hello',
      style: 'highlight',
      color: 'yellow',
      createdAt: 2000,
      updatedAt: 2000,
      deletedAt: undefined,
    };
    let acked = false;
    h.runPassMock.mockImplementationOnce(async (deps) => {
      await deps.mergeNotes([pulled], [], { reviveIds: new Set([pulled.id]), passStart: 3000 });
      acked = true;
      return { pushed: 0, pulled: 1 };
    });

    renderHook(() => useBookOrbitNotesSync(BOOK_KEY));
    await act(async () => {
      await flushMicrotasks();
    });

    expect(acked).toBe(false);
    expect(h.state.config!.booknotes).toHaveLength(0);
    expect(h.addAnnotationMock).not.toHaveBeenCalled();
    expect(h.recordExchangeMock).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'notes' }),
      expect.any(Object),
      'disk full',
    );
  });

  test('revives a pre-pass tombstoned annotation or bookmark on remote add, but not on edit or in-flight local delete', async () => {
    const annId = bookOrbitNoteId(HASH, 'annotation', '/body/DocFragment[2]/body/p[1]/text().0');
    const bmId = bookOrbitNoteId(HASH, 'bookmark', '/body/DocFragment[3]/body/p[1]/text().0');
    const inFlightId = bookOrbitNoteId(
      HASH,
      'annotation',
      '/body/DocFragment[4]/body/p[1]/text().0',
    );
    const editOnlyId = bookOrbitNoteId(
      HASH,
      'annotation',
      '/body/DocFragment[5]/body/p[1]/text().0',
    );
    h.state.config!.booknotes = [
      {
        id: annId,
        type: 'annotation',
        cfi: 'epubcfi(/6/4!/4/2/1:0)',
        xpointer0: '/body/DocFragment[2]/body/p[1]/text().0',
        text: 'old quote',
        note: '',
        style: 'highlight',
        color: 'yellow',
        createdAt: 1000,
        updatedAt: 5000,
        deletedAt: 5000,
      },
      {
        id: bmId,
        type: 'bookmark',
        cfi: 'epubcfi(/6/6!/4/2/1:0)',
        xpointer0: '/body/DocFragment[3]/body/p[1]/text().0',
        text: 'old bm',
        note: '',
        createdAt: 1000,
        updatedAt: 5000,
        deletedAt: 5000,
      },
      {
        id: inFlightId,
        type: 'annotation',
        cfi: 'epubcfi(/6/8!/4/2/1:0)',
        xpointer0: '/body/DocFragment[4]/body/p[1]/text().0',
        text: 'deleted during pass',
        note: '',
        style: 'highlight',
        color: 'yellow',
        createdAt: 1000,
        updatedAt: 6500,
        deletedAt: 6500,
      },
      {
        id: editOnlyId,
        type: 'annotation',
        cfi: 'epubcfi(/6/10!/4/2/1:0)',
        xpointer0: '/body/DocFragment[5]/body/p[1]/text().0',
        text: 'deleted before pass',
        note: '',
        style: 'highlight',
        color: 'yellow',
        createdAt: 1000,
        updatedAt: 5000,
        deletedAt: 5000,
      },
    ];

    const recreatedAnn: BookNote = {
      id: annId,
      type: 'annotation',
      cfi: 'epubcfi(/6/4!/4/2/1:0)',
      xpointer0: '/body/DocFragment[2]/body/p[1]/text().0',
      text: 'new quote',
      note: 'recreated',
      style: 'highlight',
      color: 'yellow',
      createdAt: 4000,
      updatedAt: 4000,
      deletedAt: undefined,
    };
    const recreatedBm: BookNote = {
      id: bmId,
      type: 'bookmark',
      cfi: 'epubcfi(/6/6!/4/2/1:0)',
      xpointer0: '/body/DocFragment[3]/body/p[1]/text().0',
      text: 'new bm',
      note: '',
      createdAt: 4000,
      updatedAt: 4000,
      deletedAt: undefined,
    };
    const staleForInFlight: BookNote = {
      id: inFlightId,
      type: 'annotation',
      cfi: 'epubcfi(/6/8!/4/2/1:0)',
      xpointer0: '/body/DocFragment[4]/body/p[1]/text().0',
      text: 'should stay deleted',
      note: '',
      style: 'highlight',
      color: 'yellow',
      createdAt: 4000,
      updatedAt: 4000,
      deletedAt: undefined,
    };

    const editForTombstone: BookNote = {
      id: editOnlyId,
      type: 'annotation',
      cfi: 'epubcfi(/6/10!/4/2/1:0)',
      xpointer0: '/body/DocFragment[5]/body/p[1]/text().0',
      text: 'edited remote should not revive',
      note: '',
      style: 'highlight',
      color: 'yellow',
      createdAt: 1000,
      updatedAt: 5500,
      deletedAt: undefined,
    };

    h.runPassMock.mockImplementationOnce(async (deps) => {
      await deps.mergeNotes([recreatedAnn, recreatedBm, staleForInFlight, editForTombstone], [], {
        reviveIds: new Set([annId, bmId, inFlightId]),
        passStart: 6000,
      });
      return { pushed: 0, pulled: 2 };
    });

    renderHook(() => useBookOrbitNotesSync(BOOK_KEY));
    await act(async () => {
      await flushMicrotasks();
    });

    const byId = new Map(h.state.config!.booknotes.map((n) => [n.id, n]));
    expect(byId.get(annId)!.deletedAt).toBeUndefined();
    expect(byId.get(annId)!.text).toBe('new quote');
    expect(byId.get(annId)!.updatedAt).toBe(5000);
    expect(byId.get(bmId)!.deletedAt).toBeUndefined();
    expect(byId.get(bmId)!.text).toBe('new bm');
    // Deleted during the in-flight pass (deletedAt 6500 >= passStart 6000) stays tombstoned.
    expect(byId.get(inFlightId)!.deletedAt).toBe(6500);
    // Remote edit (id absent from reviveIds) does not revive a pre-pass tombstone.
    expect(byId.get(editOnlyId)!.deletedAt).toBe(5000);
    expect(byId.get(editOnlyId)!.text).toBe('deleted before pass');
    // Bookmarks do not call view.addAnnotation.
    expect(h.addAnnotationMock).toHaveBeenCalledTimes(2);
  });

  test('processes deleteNoteIds before upserts for same-ID recreate and tears down prior overlays', async () => {
    const id = bookOrbitNoteId(HASH, 'annotation', '/body/DocFragment[2]/body/p[1]/text().0');
    const oldNote: BookNote = {
      id,
      type: 'annotation',
      cfi: 'epubcfi(/6/4!/4/2/1:0)',
      xpointer0: '/body/DocFragment[2]/body/p[1]/text().0',
      text: 'old quote',
      note: 'old note',
      style: 'highlight',
      color: 'yellow',
      createdAt: 1000,
      updatedAt: 1000,
    };
    h.state.config!.booknotes = [oldNote];
    const recreated: BookNote = {
      ...oldNote,
      text: 'new quote',
      note: '',
      color: 'blue',
      createdAt: 2000,
      updatedAt: 2000,
      deletedAt: undefined,
    };
    h.runPassMock.mockImplementationOnce(async (deps) => {
      await deps.mergeNotes([recreated], [id], { reviveIds: new Set([id]), passStart: 3000 });
      return { pushed: 0, pulled: 2 };
    });

    renderHook(() => useBookOrbitNotesSync(BOOK_KEY));
    await act(async () => {
      await flushMicrotasks();
    });

    expect(h.state.config!.booknotes[0]!.deletedAt).toBeUndefined();
    expect(h.state.config!.booknotes[0]!.color).toBe('blue');
    expect(h.removeOverlaysMock).toHaveBeenCalledWith(expect.anything(), oldNote);
    expect(h.addAnnotationMock).toHaveBeenCalledTimes(1);
    expect(h.addAnnotationMock).toHaveBeenCalledWith(
      expect.objectContaining({ id, color: 'blue', note: '' }),
    );
  });

  test('skips saveConfig when mergeNotes produces no changes', async () => {
    const existing: BookNote = {
      id: 'n1',
      type: 'annotation',
      cfi: 'epubcfi(/6/4!/4/2/1:0)',
      xpointer0: '/body/DocFragment[2]/body/p[1]/text().0',
      text: 'newer local',
      note: '',
      style: 'highlight',
      color: 'yellow',
      createdAt: 1000,
      updatedAt: 5000,
    };
    h.state.config!.booknotes = [existing];
    h.runPassMock.mockImplementationOnce(async (deps) => {
      await deps.mergeNotes([{ ...existing, text: 'older remote', updatedAt: 2000 }], ['missing']);
      return { pushed: 0, pulled: 0 };
    });

    renderHook(() => useBookOrbitNotesSync(BOOK_KEY));
    await act(async () => {
      await flushMicrotasks();
    });

    expect(h.saveConfigMock).not.toHaveBeenCalled();
    expect(h.state.config!.booknotes[0]!.text).toBe('newer local');
  });

  test('populateXPointers skips non-syncable/tombstoned, caches tried failures, and preserves concurrent edits', async () => {
    const ann: BookNote = {
      id: 'ann1',
      type: 'annotation',
      cfi: 'epubcfi(/6/4!/4/2/1:0)',
      text: 'initial',
      note: '',
      style: 'highlight',
      color: 'yellow',
      createdAt: 1000,
      updatedAt: 1000,
    };
    const failing: BookNote = {
      id: 'bad1',
      type: 'annotation',
      cfi: 'epubcfi(/6/99!/4/2/1:0)',
      text: 'broken',
      note: '',
      style: 'highlight',
      color: 'yellow',
      createdAt: 1000,
      updatedAt: 1000,
    };
    const tombstoned: BookNote = {
      id: 'tomb1',
      type: 'annotation',
      cfi: 'epubcfi(/6/4!/4/8/1:0)',
      text: 'deleted quote',
      note: '',
      style: 'highlight',
      color: 'yellow',
      createdAt: 1000,
      updatedAt: 2000,
      deletedAt: 2500,
    };
    const ink: BookNote = {
      id: 'ink1',
      type: 'ink',
      cfi: 'epubcfi(/6/4!/4/2/1:0)',
      text: '',
      note: '',
      createdAt: 1000,
      updatedAt: 1000,
    };
    h.state.config!.booknotes = [ann, failing, tombstoned, ink];
    h.getXPointerFromCFIMock.mockImplementation(async (cfi: string) => {
      if (cfi === failing.cfi) throw new Error('bad cfi');
      // Simulate concurrent local edit while getXPointerFromCFI was awaiting.
      h.state.config!.booknotes[0] = { ...ann, note: 'edited concurrently', updatedAt: 4000 };
      return { pos0: '/body/DocFragment[2]/body/p[1]/text().0', pos1: undefined };
    });

    let firstResult: BookNote[] = [];
    let secondResult: BookNote[] = [];
    h.runPassMock.mockImplementationOnce(async (deps) => {
      firstResult = await deps.populateXPointers([ann, failing, tombstoned, ink]);
      secondResult = await deps.populateXPointers([failing]);
      return { pushed: 0, pulled: 0 };
    });

    renderHook(() => useBookOrbitNotesSync(BOOK_KEY));
    await act(async () => {
      await flushMicrotasks();
    });

    expect(firstResult).toHaveLength(1);
    expect(firstResult[0]!.note).toBe('edited concurrently');
    expect(firstResult[0]!.xpointer0).toBe('/body/DocFragment[2]/body/p[1]/text().0');
    // Tombstoned notes must never be sent to CFI->XPointer conversion.
    expect(h.getXPointerFromCFIMock).not.toHaveBeenCalledWith(
      tombstoned.cfi,
      expect.anything(),
      expect.anything(),
    );
    // Second attempt for the already-failed CFI is skipped via xpointerTriedRef.
    expect(secondResult).toEqual([]);
    expect(h.getXPointerFromCFIMock).toHaveBeenCalledTimes(2);
  });

  test('reads latest readingStatus from libraryStore (including clearing to undefined), caches bookState, and flushes on pagehide & unmount', async () => {
    // Stale bookData has 'finished', but libraryStore cleared it to undefined.
    h.state.bookData.book.readingStatus = 'finished';
    h.state.libraryBook!.readingStatus = undefined;
    h.state.libraryBook!.readingStatusUpdatedAt = Date.UTC(2026, 7, 5, 12, 0, 0);

    const { unmount } = renderHook(() => useBookOrbitNotesSync(BOOK_KEY));
    await act(async () => {
      await flushMicrotasks();
    });

    expect(h.runPassMock).toHaveBeenCalledTimes(1);
    expect(h.runPassMock.mock.calls[0]![0].book.readingStatus).toBeUndefined();

    // Update libraryStore to finished and trigger pagehide flush.
    h.state.libraryBook!.readingStatus = 'finished';
    h.runPassMock.mockImplementationOnce(async (deps) => {
      deps.onBookStateSent?.({ status: 'complete', statusModified: '2026-08-05' });
      return { pushed: 0, pulled: 0 };
    });

    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
      await flushMicrotasks();
    });

    expect(h.runPassMock).toHaveBeenCalledTimes(2);
    expect(h.runPassMock.mock.calls[1]![0].book.readingStatus).toBe('finished');

    // Unmount flushes once more and receives cached lastSentBookState.
    await act(async () => {
      unmount();
      await flushMicrotasks();
    });
    expect(h.runPassMock).toHaveBeenCalledTimes(3);
    expect(h.runPassMock.mock.calls[2]![0].lastSentBookState).toEqual({
      status: 'complete',
      statusModified: '2026-08-05',
    });

    // pagehide after unmount no longer triggers runPass.
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
      await flushMicrotasks();
    });
    expect(h.runPassMock).toHaveBeenCalledTimes(3);
  });

  test('schedules a new sync pass when libraryStore readingStatus changes without location or note edits', async () => {
    const { rerender } = renderHook(() => useBookOrbitNotesSync(BOOK_KEY));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(h.runPassMock).toHaveBeenCalledTimes(1);
    expect(h.runPassMock.mock.calls[0]![0].book.readingStatus).toBeUndefined();

    // Change only readingStatus + readingStatusUpdatedAt and rerender (no pagehide).
    h.state.libraryBook = {
      ...h.state.libraryBook!,
      readingStatus: 'finished',
      readingStatusUpdatedAt: Date.UTC(2026, 7, 5, 12, 1, 0),
    };
    rerender();
    await act(async () => {
      vi.advanceTimersByTime(5_100);
      await flushMicrotasks();
    });

    expect(h.runPassMock).toHaveBeenCalledTimes(2);
    expect(h.runPassMock.mock.calls[1]![0].book.readingStatus).toBe('finished');
  });

  test('drains pendingRerun when triggered while a pass is in flight and cancels trailing timer on unmount', async () => {
    let resolveFirst!: () => void;
    h.runPassMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = () => resolve({ pushed: 0, pulled: 0 });
        }),
    );

    const { unmount } = renderHook(() => useBookOrbitNotesSync(BOOK_KEY));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(h.runPassMock).toHaveBeenCalledTimes(1);

    // Trigger pagehide while first pass is still in flight -> sets pendingRerun.
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
      await flushMicrotasks();
    });
    expect(h.runPassMock).toHaveBeenCalledTimes(1);

    // Finish first pass -> pendingRerun immediately runs pass #2.
    await act(async () => {
      resolveFirst();
      await flushMicrotasks();
    });
    expect(h.runPassMock).toHaveBeenCalledTimes(2);

    // Unmount flushes once (#3) and cancels any trailing timer.
    await act(async () => {
      unmount();
      await flushMicrotasks();
    });
    expect(h.runPassMock).toHaveBeenCalledTimes(3);

    // Advancing timers past SYNC_NOTES_INTERVAL_SEC must not fire any leaked timer.
    await act(async () => {
      vi.advanceTimersByTime(10_000);
      await flushMicrotasks();
    });
    expect(h.runPassMock).toHaveBeenCalledTimes(3);
  });

  test('arms trailing throttle timer on rapid location updates, fires at interval, and cancels armed timer on unmount', async () => {
    const { rerender, unmount } = renderHook(() => useBookOrbitNotesSync(BOOK_KEY));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(h.runPassMock).toHaveBeenCalledTimes(1);

    // Rapid page turn within 5s arms trailingTimerRef.
    h.state.config = { ...h.state.config!, location: 'epubcfi(/6/6!/4/2/1:0)' };
    rerender();
    await act(async () => {
      vi.advanceTimersByTime(4_900);
      await flushMicrotasks();
    });
    expect(h.runPassMock).toHaveBeenCalledTimes(1);

    // At 5s, the armed trailing timer fires pass #2.
    await act(async () => {
      vi.advanceTimersByTime(200);
      await flushMicrotasks();
    });
    expect(h.runPassMock).toHaveBeenCalledTimes(2);

    // Arm trailingTimerRef again, then unmount before it fires -> unmount flushes (#3), timer cancelled.
    h.state.config = { ...h.state.config!, location: 'epubcfi(/6/8!/4/2/1:0)' };
    rerender();
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => {
      unmount();
      await flushMicrotasks();
    });
    expect(vi.getTimerCount()).toBe(0);
    expect(h.runPassMock).toHaveBeenCalledTimes(3);

    await act(async () => {
      vi.advanceTimersByTime(10_000);
      await flushMicrotasks();
    });
    expect(h.runPassMock).toHaveBeenCalledTimes(3);
  });

  test('suppresses self-triggered rerun after mergeNotes (even when setConfig filters booknotes) and preserves concurrent edits during saveConfig', async () => {
    const pulled: BookNote = {
      id: bookOrbitNoteId(HASH, 'annotation', '/body/DocFragment[2]/body/p[1]/text().0'),
      type: 'annotation',
      cfi: 'epubcfi(/6/4!/4/2/1:0)',
      xpointer0: '/body/DocFragment[2]/body/p[1]/text().0',
      text: 'pulled quote',
      note: '',
      style: 'highlight',
      color: 'yellow',
      createdAt: 2000,
      updatedAt: 2000,
      deletedAt: undefined,
    };
    const concurrentLocal: BookNote = {
      id: 'local-concurrent',
      type: 'annotation',
      cfi: 'epubcfi(/6/4!/4/4/1:0)',
      text: 'created during saveConfig',
      note: '',
      style: 'highlight',
      color: 'green',
      createdAt: 2500,
      updatedAt: 2500,
    };
    h.saveConfigMock.mockImplementationOnce(async () => {
      // Simulate user adding a note while first saveConfig is awaiting.
      h.state.config = { ...h.state.config!, booknotes: [concurrentLocal] };
    });
    h.runPassMock.mockImplementationOnce(async (deps) => {
      await deps.mergeNotes([pulled], [], { reviveIds: new Set([pulled.id]), passStart: 3000 });
      return { pushed: 0, pulled: 1 };
    });

    const { rerender } = renderHook(() => useBookOrbitNotesSync(BOOK_KEY));
    await act(async () => {
      await flushMicrotasks();
    });

    // Both pulled and concurrentLocal notes are preserved, and saveConfig retried with both.
    expect(h.saveConfigMock).toHaveBeenCalledTimes(2);
    const firstPayload = h.saveConfigMock.mock.calls[0]![2] as { booknotes: BookNote[] };
    const secondPayload = h.saveConfigMock.mock.calls[1]![2] as { booknotes: BookNote[] };
    expect(firstPayload.booknotes.map((n) => n.id)).toEqual([pulled.id]);
    expect(secondPayload.booknotes.map((n) => n.id).sort()).toEqual(
      [pulled.id, concurrentLocal.id].sort(),
    );
    expect(h.state.config!.booknotes.map((n) => n.id).sort()).toEqual(
      [pulled.id, concurrentLocal.id].sort(),
    );

    // Rerendering with the booknotes array written by mergeNotes must NOT self-trigger a pass.
    rerender();
    await act(async () => {
      vi.advanceTimersByTime(10_000);
      await flushMicrotasks();
    });
    expect(h.runPassMock).toHaveBeenCalledTimes(1);

    // An external booknotes change still triggers a new pass.
    h.state.config = { ...h.state.config!, booknotes: [...h.state.config!.booknotes] };
    rerender();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(h.runPassMock).toHaveBeenCalledTimes(2);
  });

  test('xpointersOnly merge updates only xpointer fields without clobbering edits or resurrecting removed notes', async () => {
    const updatedLive: BookNote = {
      id: 'note-edited',
      type: 'annotation',
      cfi: 'epubcfi(/6/4!/4/2/1:0)',
      text: 'quote',
      note: 'fresh remote edit',
      style: 'highlight',
      color: 'blue',
      createdAt: 1000,
      updatedAt: 2000,
    };
    const staleSnapshot: BookNote = {
      ...updatedLive,
      note: 'stale pre-pass note',
      color: 'yellow',
      xpointer0: '/body/DocFragment[2]/body/p[1]/text().0',
      xpointer1: '/body/DocFragment[2]/body/p[1]/text().5',
    };
    const removedNoteSnapshot: BookNote = {
      id: 'note-removed',
      type: 'annotation',
      cfi: 'epubcfi(/6/4!/4/6/1:0)',
      text: 'gone',
      note: '',
      style: 'highlight',
      color: 'yellow',
      xpointer0: '/body/DocFragment[2]/body/p[3]/text().0',
      createdAt: 1000,
      updatedAt: 2000,
    };
    h.state.config = { ...h.state.config!, booknotes: [updatedLive] };
    h.runPassMock.mockImplementationOnce(async (deps) => {
      await deps.mergeNotes([staleSnapshot, removedNoteSnapshot], [], { xpointersOnly: true });
      return { pushed: 0, pulled: 0 };
    });

    renderHook(() => useBookOrbitNotesSync(BOOK_KEY));
    await act(async () => {
      await flushMicrotasks();
    });

    expect(h.state.config!.booknotes).toHaveLength(1);
    expect(h.state.config!.booknotes[0]).toEqual({
      ...updatedLive,
      xpointer0: '/body/DocFragment[2]/body/p[1]/text().0',
      xpointer1: '/body/DocFragment[2]/body/p[1]/text().5',
    });
    expect(h.addAnnotationMock).not.toHaveBeenCalled();
  });

  test('redraws pulled highlight and note bubble overlays in non-primary rendered sections', async () => {
    h.state.renderedSectionIndices = [1, 2];
    h.getIndexFromCfiMock.mockReturnValue(2);
    const existing: BookNote = {
      id: 'sec2-note',
      type: 'annotation',
      cfi: 'epubcfi(/6/6!/4/2/1:0)',
      text: 'section 2 quote',
      note: 'old note',
      style: 'highlight',
      color: 'yellow',
      createdAt: 1000,
      updatedAt: 1000,
    };
    const updated: BookNote = {
      ...existing,
      note: 'updated note',
      color: 'blue',
      updatedAt: 2000,
    };
    h.state.config = { ...h.state.config!, booknotes: [existing] };
    h.runPassMock.mockImplementationOnce(async (deps) => {
      await deps.mergeNotes([updated], []);
      return { pushed: 0, pulled: 1 };
    });

    renderHook(() => useBookOrbitNotesSync(BOOK_KEY));
    await act(async () => {
      await flushMicrotasks();
    });

    expect(h.removeOverlaysMock).toHaveBeenCalledWith(expect.anything(), existing);
    expect(h.addAnnotationMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'sec2-note', color: 'blue' }),
    );
    expect(h.addAnnotationMock).toHaveBeenCalledWith(
      expect.objectContaining({ value: `${NOTE_PREFIX}${updated.cfi}` }),
    );
  });
});
