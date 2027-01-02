// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { applyAnnotationResult } from '@/services/bookorbit/annotationExchange';
import { applyBookmarkResult } from '@/services/bookorbit/bookmarkExchange';
import type { NotesPassDeps } from '@/services/bookorbit/notesPass';
import { bookOrbitKey, bookOrbitNoteId } from '@/services/bookorbit/noteMapping';
import { eventDispatcher } from '@/utils/event';
import type { BookMetadata } from '@/libs/document';
import type { Book, BookNote } from '@/types/book';

const HASH = 'a'.repeat(32);
const BOOK_KEY = `${HASH}-0`;
const POS = '/body/DocFragment[7]/body/p[1]/text().0';
const POS_END = '/body/DocFragment[7]/body/p[1]/text().9';

const h = vi.hoisted(() => ({
  config: null as { location: string; booknotes: BookNote[]; replacedHashes?: string[] } | null,
  libraryStatus: undefined as
    | (Pick<Book, 'readingStatus' | 'readingStatusUpdatedAt'> & {
        metadata?: Partial<BookMetadata>;
      })
    | undefined,
  saveConfig: vi.fn(async (..._args: unknown[]) => {}),
  runPass: vi.fn(async (..._args: unknown[]) => {}),
  viewClosed: false,
  addAnnotation: vi.fn(),
  onWindowActive: null as ((isActive: boolean) => void) | null,
}));

const settings = {
  bookorbit: {
    enabled: true,
    serverUrl: 'https://bookorbit.example',
    username: 'alice',
    userkey: 'secret',
    syncProgress: false,
    syncNotes: true,
    syncStats: false,
    syncBookStates: true,
    strategy: 'prompt',
  },
};
const envConfig = { name: 'env' };
const bookData = {
  book: { hash: HASH, title: 'Book', author: 'Author', format: 'EPUB' },
  bookDoc: {
    toc: [],
    sections: [
      {
        createDocument: async () =>
          new DOMParser().parseFromString(
            '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>First words</p></body></html>',
            'application/xhtml+xml',
          ),
      },
    ],
  },
};

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig, appService: {} }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/app/reader/hooks/useWindowActiveChanged', () => ({
  useWindowActiveChanged: (onChange: (isActive: boolean) => void) => {
    h.onWindowActive = onChange;
  },
}));
vi.mock('@/services/sync/dataFlow/log', () => ({ recordExchange: vi.fn() }));
vi.mock('@/services/bookorbit/BookOrbitClient', () => ({ BookOrbitClient: class {} }));
vi.mock('@/services/bookorbit/BookOrbitSyncStore', () => ({ BookOrbitSyncStore: class {} }));
vi.mock('@/services/bookorbit/notesPass', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/bookorbit/notesPass')>()),
  runBookOrbitNotesPass: (...args: unknown[]) => h.runPass(...args),
}));
vi.mock('@/store/settingsStore', () => {
  const useSettingsStore = () => ({ settings });
  useSettingsStore.getState = () => ({ settings });
  return { useSettingsStore };
});
vi.mock('@/store/libraryStore', () => ({
  useLibraryStore: {
    getState: () => ({
      getBookByHash: (hash: string) =>
        hash === HASH && h.libraryStatus ? { ...bookData.book, ...h.libraryStatus } : undefined,
    }),
  },
}));
vi.mock('@/store/bookDataStore', () => {
  const state = {
    getConfig: () => h.config,
    setConfig: (_key: string, partial: { booknotes?: BookNote[] }) => {
      if (h.config) h.config = { ...h.config, ...partial };
    },
    saveConfig: (...args: unknown[]) => h.saveConfig(...args),
    getBookData: () => bookData,
  };
  return {
    useBookDataStore: <R,>(selector: (s: typeof state) => R) => selector(state),
    useBookConfig: () => h.config,
  };
});
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    // Closing the book drops the view before its last pass runs.
    getView: () =>
      h.viewClosed
        ? undefined
        : {
            renderer: { primaryIndex: 1, getContents: () => [{ index: 1 }, { index: 7 }] },
            addAnnotation: h.addAnnotation,
          },
  }),
}));

import { useBookOrbitSyncStore } from '@/store/bookSyncStore';
import { useBookOrbitNotesSync } from '@/app/reader/hooks/useBookOrbitNotesSync';

const passDeps = async (): Promise<NotesPassDeps> => {
  renderHook(() => useBookOrbitNotesSync(BOOK_KEY));
  await vi.waitFor(() => expect(h.runPass).toHaveBeenCalled());
  return h.runPass.mock.calls[0]![0] as NotesPassDeps;
};

const resolveAt = async () => ({ cfi: 'epubcfi(/6/16!/4/2/1:0)', verified: true });

const pulledAnnotation = async (now: number, keyToNote = new Map<string, BookNote>()) =>
  applyAnnotationResult(
    HASH,
    {
      hash: HASH,
      bookId: 1,
      toApply: {
        add: [
          {
            serverId: 21,
            version: 1,
            datetime: '2026-12-14 09:00:00',
            datetimeUpdated: null,
            drawer: 'lighten',
            color: 'yellow',
            text: 'made again elsewhere',
            note: null,
            chapter: null,
            posFormat: 'xpointer',
            pos0: POS,
            pos1: POS_END,
            pageno: null,
          },
        ],
        edit: [],
        delete: [...keyToNote.keys()].map((key) => ({ serverId: 20, key, datetime: null })),
      },
      more: false,
      skippedNoPosition: 0,
    },
    keyToNote,
    resolveAt,
    now,
  );

const tombstone = (overrides: Partial<BookNote>): BookNote => ({
  id: 'x',
  type: 'annotation',
  cfi: 'epubcfi(/6/16!/4/2/1:0)',
  xpointer0: POS,
  xpointer1: POS_END,
  text: 'deleted here',
  note: '',
  createdAt: Date.UTC(2026, 11, 1),
  updatedAt: Date.UTC(2026, 11, 2),
  deletedAt: Date.UTC(2026, 11, 2),
  ...overrides,
});

const live = (id: string) => h.config?.booknotes.find((note) => note.id === id && !note.deletedAt);

beforeEach(() => {
  h.config = { location: 'epubcfi(/6/4!/4/2/1:0)', booknotes: [] };
  h.libraryStatus = undefined;
  settings.bookorbit.strategy = 'prompt';
  h.viewClosed = false;
  h.saveConfig.mockReset();
  h.saveConfig.mockResolvedValue(undefined);
  h.runPass.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useBookOrbitNotesSync resolvePosition', () => {
  test('parses a chapter once for the highlights one pass pulls from it', async () => {
    const parse = vi.spyOn(bookData.bookDoc.sections[0]!, 'createDocument');
    const { resolvePosition } = await passDeps();
    const at = (start: number, end: number) =>
      resolvePosition(
        `/body/DocFragment[1]/body/p/text().${start}`,
        `/body/DocFragment[1]/body/p/text().${end}`,
        null,
      );

    expect(await at(0, 5)).toMatchObject({ verified: true });
    expect(await at(6, 11)).toMatchObject({ verified: true });
    expect(parse).toHaveBeenCalledTimes(1);
    parse.mockRestore();
  });
});

describe('useBookOrbitNotesSync mergeNotes', () => {
  test('saves pulled notes to disk before it returns, and fails when it cannot', async () => {
    const deps = await passDeps();
    const plan = await pulledAnnotation(Date.now());

    await deps.mergeNotes(plan.upserts, plan.deleteNoteIds);
    expect(h.saveConfig).toHaveBeenCalledTimes(1);
    const [env, key, saved] = h.saveConfig.mock.calls[0]!;
    expect(env).toBe(envConfig);
    expect(key).toBe(BOOK_KEY);
    expect((saved as { booknotes: BookNote[] }).booknotes.map((note) => note.id)).toEqual([
      plan.upserts[0]!.id,
    ]);

    h.saveConfig.mockRejectedValueOnce(new Error('disk full'));
    await expect(deps.mergeNotes(plan.upserts, [])).rejects.toThrow('disk full');
  });

  // A page beside the primary one, as in a two-page spread (#10084).
  test('draws a pulled highlight on any page shown', async () => {
    h.addAnnotation.mockClear();
    const deps = await passDeps();
    const plan = await pulledAnnotation(Date.now());
    await deps.mergeNotes(plan.upserts, []);
    expect(h.addAnnotation).toHaveBeenCalledWith(
      expect.objectContaining({ id: plan.upserts[0]!.id }),
    );
  });

  test('refuses to merge once the book config is gone, so the pass never acks it', async () => {
    const deps = await passDeps();
    const plan = await pulledAnnotation(Date.now());
    h.config = null;
    await expect(
      Promise.resolve(deps.mergeNotes(plan.upserts, plan.deleteNoteIds)),
    ).rejects.toThrow();
  });

  test('revives a local tombstone when the server adds a highlight or bookmark at its position', async () => {
    const annotationId = bookOrbitNoteId(HASH, 'annotation', POS, POS_END);
    const bookmarkId = bookOrbitNoteId(HASH, 'bookmark', POS);
    h.config!.booknotes = [
      tombstone({ id: annotationId }),
      tombstone({ id: bookmarkId, type: 'bookmark', xpointer1: undefined }),
    ];
    const deps = await passDeps();
    const now = Date.now();
    const annotations = await pulledAnnotation(now);
    const bookmarks = await applyBookmarkResult(
      HASH,
      {
        hash: HASH,
        bookId: 1,
        toApply: { add: [{ serverId: 5, pos: POS, pageno: null, title: 'Page 7' }], delete: [] },
        more: false,
      },
      new Map(),
      resolveAt,
      now,
    );

    await deps.mergeNotes(annotations.upserts, annotations.deleteNoteIds);
    await deps.mergeNotes(bookmarks.upserts, bookmarks.deleteNoteIds);

    expect(live(annotationId)?.text).toBe('made again elsewhere');
    expect(live(bookmarkId)?.text).toBe('Page 7');
  });

  test('keeps a highlight deleted and made again at the same position within one response', async () => {
    const id = bookOrbitNoteId(HASH, 'annotation', POS, POS_END);
    const old = tombstone({ id, deletedAt: undefined, text: 'old highlight' });
    h.config!.booknotes = [old];
    const deps = await passDeps();
    const keyToNote = new Map([[bookOrbitKey('2026-12-01 08:00:00', POS), old]]);
    const plan = await pulledAnnotation(Date.now(), keyToNote);
    expect(plan.deleteNoteIds).toEqual([id]);

    await deps.mergeNotes(plan.upserts, plan.deleteNoteIds);

    expect(live(id)?.text).toBe('made again elsewhere');
  });
});

describe('useBookOrbitNotesSync replaced book', () => {
  test('tells the pass which versions this one replaced', async () => {
    h.config!.replacedHashes = ['c'.repeat(32)];
    expect((await passDeps()).book.replacedHashes).toEqual(['c'.repeat(32)]);
  });
});

describe('useBookOrbitNotesSync reading status', () => {
  test('sends the status the library holds now, such as the finish at 100%', async () => {
    h.libraryStatus = { readingStatus: 'finished', readingStatusUpdatedAt: 1234 };
    const deps = await passDeps();
    expect(deps.book.readingStatus).toBe('finished');
    expect(deps.book.readingStatusUpdatedAt).toBe(1234);
    expect(deps.syncBookStates).toBe(true);
  });

  test('sends none with Receive only', async () => {
    settings.bookorbit.strategy = 'receive';
    h.libraryStatus = { readingStatus: 'reading', readingStatusUpdatedAt: 1234 };
    expect((await passDeps()).syncBookStates).toBe(false);
  });

  test('sends one changed here since the library sync, not the one it saw or took over', async () => {
    const metadata = { bookOrbitSeen: { status: 'reading' as const, statusAt: 1234 } };
    h.libraryStatus = { readingStatus: 'reading', readingStatusUpdatedAt: 1234, metadata };
    expect((await passDeps()).syncBookStates).toBe(false);

    cleanup();
    h.runPass.mockClear();
    h.libraryStatus = { readingStatus: 'finished', readingStatusUpdatedAt: 5678, metadata };
    expect((await passDeps()).syncBookStates).toBe(true);
  });

  test('sends one from before the first library sync, which found another one there', async () => {
    const metadata = { bookOrbitSeen: { status: 'reading' as const, statusAt: 1234 } };
    h.libraryStatus = { readingStatus: 'finished', readingStatusUpdatedAt: 1234, metadata };
    expect((await passDeps()).syncBookStates).toBe(true);
  });
});

// #8871: a change made inside the 5 s interval, during a pass, or just before
// closing the book has to reach BookOrbit without waiting for another trigger.
describe('useBookOrbitNotesSync triggers', () => {
  const highlight = (id: string): BookNote => ({
    id,
    type: 'annotation',
    cfi: 'epubcfi(/6/2!/4/2/1:0)',
    text: 'First',
    note: '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  test('runs a pass when the interval ends for a highlight made inside it', async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(() => useBookOrbitNotesSync(BOOK_KEY));
    expect(h.runPass).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000);
    h.config = { ...h.config!, booknotes: [highlight('new')] };
    rerender();
    expect(h.runPass).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5000);
    expect(h.runPass).toHaveBeenCalledTimes(2);
  });

  test('runs again once the pass that was out when a change came in finishes', async () => {
    let finish = () => {};
    h.runPass.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    renderHook(() => useBookOrbitNotesSync(BOOK_KEY));
    expect(h.runPass).toHaveBeenCalledTimes(1);

    h.onWindowActive!(false);
    expect(h.runPass).toHaveBeenCalledTimes(1);

    finish();
    await vi.waitFor(() => expect(h.runPass).toHaveBeenCalledTimes(2));
  });

  test('runs a pass when the book closes or the Sync row is tapped, for this book only', async () => {
    renderHook(() => useBookOrbitNotesSync(BOOK_KEY));
    await vi.waitFor(() => expect(h.runPass).toHaveBeenCalledTimes(1));

    await eventDispatcher.dispatch('sync-book-progress', { bookKey: `${'b'.repeat(32)}-0` });
    expect(h.runPass).toHaveBeenCalledTimes(1);

    await eventDispatcher.dispatch('sync-book-progress', { bookKey: BOOK_KEY });
    await vi.waitFor(() => expect(h.runPass).toHaveBeenCalledTimes(2));
  });

  // #10319
  test('tells the sync row while a pass runs and when it fails', async () => {
    const sync = () => useBookOrbitSyncStore.getState().byBook[BOOK_KEY];
    let fail: (error: Error) => void = () => {};
    h.runPass.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)));
    renderHook(() => useBookOrbitNotesSync(BOOK_KEY));
    await vi.waitFor(() => expect(sync()).toEqual({ pending: 1, lastError: null }));
    fail(new Error('HTTP 502'));
    await vi.waitFor(() => expect(sync()).toEqual({ pending: 0, lastError: 'HTTP 502' }));
  });

  test('keeps the notes it saw last once a closed book drops its data', async () => {
    h.config = { ...h.config!, booknotes: [highlight('first')] };
    const { rerender } = renderHook(() => useBookOrbitNotesSync(BOOK_KEY));
    await vi.waitFor(() => expect(h.runPass).toHaveBeenCalled());
    const deps = h.runPass.mock.calls[0]![0] as NotesPassDeps;
    h.config = { ...h.config!, booknotes: [highlight('first'), highlight('second')] };
    rerender();

    // Closing a streamed Audiobookshelf ebook drops its data while the pass is
    // out; an empty list would go to BookOrbit as a complete key list.
    h.config = null;

    expect(deps.getNotes().map((note) => note.id)).toEqual(['first', 'second']);
  });

  test('reads a chapter once to fill xpointers after the view closes', async () => {
    const deps = await passDeps();
    h.viewClosed = true;

    const parse = vi.spyOn(bookData.bookDoc.sections[0]!, 'createDocument');
    const notes = await deps.populateXPointers([
      highlight('closing'),
      { ...highlight('next'), cfi: 'epubcfi(/6/2!/4/2/1:6)' },
    ]);

    expect(notes.map((note) => note.xpointer0)).toEqual([
      '/body/DocFragment[1]/body/p/text().0',
      '/body/DocFragment[1]/body/p/text().6',
    ]);
    expect(parse).toHaveBeenCalledTimes(1);
    parse.mockRestore();
  });
});
