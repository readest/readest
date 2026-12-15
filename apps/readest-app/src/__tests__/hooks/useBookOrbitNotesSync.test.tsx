// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { applyAnnotationResult } from '@/services/bookorbit/annotationExchange';
import { applyBookmarkResult } from '@/services/bookorbit/bookmarkExchange';
import type { NotesPassDeps } from '@/services/bookorbit/notesPass';
import { bookOrbitKey, bookOrbitNoteId } from '@/services/bookorbit/noteMapping';
import type { BookNote, ReadingStatus } from '@/types/book';

const HASH = 'a'.repeat(32);
const BOOK_KEY = `${HASH}-0`;
const POS = '/body/DocFragment[7]/body/p[1]/text().0';
const POS_END = '/body/DocFragment[7]/body/p[1]/text().9';

const h = vi.hoisted(() => ({
  config: null as { location: string; booknotes: BookNote[] } | null,
  libraryStatus: undefined as
    | { readingStatus?: ReadingStatus; readingStatusUpdatedAt?: number }
    | undefined,
  saveConfig: vi.fn(async (..._args: unknown[]) => {}),
  runPass: vi.fn(async (..._args: unknown[]) => {}),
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
  },
};
const envConfig = { name: 'env' };
const bookData = {
  book: { hash: HASH, title: 'Book', author: 'Author', format: 'EPUB' },
  bookDoc: { toc: [] },
};

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig, appService: {} }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/app/reader/hooks/useWindowActiveChanged', () => ({ useWindowActiveChanged: vi.fn() }));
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
    getView: () => ({
      renderer: { primaryIndex: 1, getContents: () => [] },
      addAnnotation: vi.fn(),
    }),
  }),
}));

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
  h.saveConfig.mockReset();
  h.saveConfig.mockResolvedValue(undefined);
  h.runPass.mockClear();
});

afterEach(cleanup);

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

describe('useBookOrbitNotesSync reading status', () => {
  test('sends the status the library holds now, such as the finish at 100%', async () => {
    h.libraryStatus = { readingStatus: 'finished', readingStatusUpdatedAt: 1234 };
    const deps = await passDeps();
    expect(deps.book.readingStatus).toBe('finished');
    expect(deps.book.readingStatusUpdatedAt).toBe(1234);
  });
});
