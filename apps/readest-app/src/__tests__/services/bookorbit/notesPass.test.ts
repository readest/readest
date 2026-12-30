// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { bookOrbitKey, bookOrbitNoteId, formatKoDatetime } from '@/services/bookorbit/noteMapping';
import {
  isBookOrbitPassEnabled,
  runBookOrbitNotesPass,
  type NotesPassDeps,
} from '@/services/bookorbit/notesPass';
import type { BookOrbitSettings } from '@/types/settings';
import type {
  BookmarkExchangeResponse,
  ExchangeResponse,
  KoAnnotation,
} from '@/services/bookorbit/types';
import type { BookNote } from '@/types/book';

const HASH = 'd'.repeat(32);
const NOW = Date.UTC(2026, 7, 5, 12, 0, 0);

const makeNote = (overrides: Partial<BookNote>): BookNote => ({
  id: 'n1',
  type: 'annotation',
  cfi: 'epubcfi(/6/8!/4/2/1:0)',
  xpointer0: '/body/DocFragment[4]/body/p[1]/text().0',
  text: 'quote',
  style: 'highlight',
  note: '',
  createdAt: Date.UTC(2026, 7, 1),
  updatedAt: Date.UTC(2026, 7, 1),
  ...overrides,
});

const emptyExchangeResponse = (): ExchangeResponse => ({
  results: [
    {
      hash: HASH,
      bookId: 1,
      toApply: { add: [], edit: [], delete: [] },
      more: false,
      skippedNoPosition: 0,
    },
  ],
  unmatched: [],
});

const emptyBookmarkResponse = (): BookmarkExchangeResponse => ({
  results: [{ hash: HASH, bookId: 1, toApply: { add: [], delete: [] }, more: false }],
  unmatched: [],
});

type FakeStore = NotesPassDeps['store'];

const makeStore = (): FakeStore & {
  identities: Map<string, { datetime: string; serverId: number | null }>;
  watermarks: Record<string, number>;
  flushed: number;
} => {
  const identities = new Map<string, { datetime: string; serverId: number | null }>();
  const watermarks: Record<string, number> = { annotations: 0, bookmarks: 0 };
  const store = {
    identities,
    watermarks,
    flushed: 0,
    getIdentities: vi.fn(async () => new Map(identities)),
    setIdentity: vi.fn(
      async (_hash: string, noteId: string, id: { datetime: string; serverId: number | null }) => {
        identities.set(noteId, id);
      },
    ),
    getWatermark: vi.fn(async (_hash: string, kind: 'annotations' | 'bookmarks') => {
      return watermarks[kind]!;
    }),
    setWatermark: vi.fn(async (_hash: string, kind: 'annotations' | 'bookmarks', value: number) => {
      watermarks[kind] = value;
    }),
    flush: vi.fn(async () => {
      store.flushed += 1;
    }),
  };
  return store;
};

const makeDeps = (overrides: Partial<NotesPassDeps> = {}): NotesPassDeps => ({
  client: {
    getVersion: vi.fn(async () => ({
      pluginVersion: '1',
      serverVersion: '1',
      capabilities: [] as string[],
    })),
    matchCheck: vi.fn(async () => ({
      matches: [{ hash: HASH, bookId: 1, bookFileId: 1 }],
      libraryVersion: 'v1',
    })),
    exchangeAnnotations: vi.fn(async () => emptyExchangeResponse()),
    ackAnnotations: vi.fn(async () => undefined),
    exchangeBookmarks: vi.fn(async () => emptyBookmarkResponse()),
    ackBookmarks: vi.fn(async () => undefined),
    uploadBookStates: vi.fn(async () => undefined),
  },
  store: makeStore(),
  book: { hash: HASH, title: 'A Book', author: 'An Author' },
  getNotes: () => [makeNote({})],
  mergeNotes: vi.fn(),
  resolvePosition: async () => ({ cfi: 'epubcfi(/6/10!/4/2/1:0)', verified: true }),
  populateXPointers: vi.fn(async (notes: BookNote[]) => notes),
  chapterForNote: () => null,
  syncNotes: true,
  syncBookStates: false,
  now: () => NOW,
  onUnmatched: vi.fn(),
  ...overrides,
});

describe('runBookOrbitNotesPass', () => {
  it('match-checks the open book as a current file so BookOrbit lists it for manual linking', async () => {
    const deps = makeDeps();
    await runBookOrbitNotesPass(deps);
    expect(deps.client.matchCheck).toHaveBeenCalledWith([
      {
        hash: HASH,
        title: 'A Book',
        authors: 'An Author',
        lastOpen: Math.floor(NOW / 1000),
        source: 'current_file',
      },
    ]);
  });

  it('floors lastOpen to whole unix seconds', async () => {
    const deps = makeDeps({ now: () => NOW + 999 });
    await runBookOrbitNotesPass(deps);
    const [books] = (deps.client.matchCheck as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(books[0].lastOpen).toBe(NOW / 1000);
    expect(Number.isInteger(books[0].lastOpen)).toBe(true);
  });

  it('still registers a current file when the book has no author', async () => {
    const deps = makeDeps({ book: { hash: HASH, title: 'A Book' } });
    await runBookOrbitNotesPass(deps);
    const [books] = (deps.client.matchCheck as ReturnType<typeof vi.fn>).mock.calls[0]!;
    // The client JSON-encodes the body, so an absent author drops off the wire
    // while the fields that get the book listed stay.
    expect(JSON.parse(JSON.stringify(books[0]))).toEqual({
      hash: HASH,
      title: 'A Book',
      lastOpen: NOW / 1000,
      source: 'current_file',
    });
  });

  it('skips the exchange and hints when the book is unmatched', async () => {
    const deps = makeDeps();
    (deps.client.matchCheck as ReturnType<typeof vi.fn>).mockResolvedValue({
      matches: [],
      libraryVersion: 'v1',
    });
    await runBookOrbitNotesPass(deps);
    expect(deps.onUnmatched).toHaveBeenCalledTimes(1);
    expect(deps.client.exchangeAnnotations).not.toHaveBeenCalled();
  });

  it('treats a match for another hash as unmatched', async () => {
    const deps = makeDeps();
    (deps.client.matchCheck as ReturnType<typeof vi.fn>).mockResolvedValue({
      matches: [{ hash: 'e'.repeat(32), bookId: 2, bookFileId: 2 }],
      libraryVersion: 'v1',
    });
    await runBookOrbitNotesPass(deps);
    expect(deps.onUnmatched).toHaveBeenCalledTimes(1);
    expect(deps.client.exchangeAnnotations).not.toHaveBeenCalled();
  });

  it('populates missing xpointers before exchanging and advances the watermark', async () => {
    const withPointer = makeNote({ id: 'ok' });
    const withoutPointer = makeNote({ id: 'needs', xpointer0: undefined });
    const enriched = { ...withoutPointer, xpointer0: '/body/DocFragment[4]/body/p[9]/text().0' };
    const deps = makeDeps({
      getNotes: () => [withPointer, withoutPointer],
      populateXPointers: vi.fn(async () => [enriched]),
    });

    await runBookOrbitNotesPass(deps);

    expect(deps.populateXPointers).toHaveBeenCalledWith([withoutPointer]);
    expect(deps.mergeNotes).toHaveBeenCalledWith([enriched], []);
    const exchangeMock = deps.client.exchangeAnnotations as ReturnType<typeof vi.fn>;
    expect(exchangeMock).toHaveBeenCalledTimes(1);
    const books = exchangeMock.mock.calls[0]![0];
    expect(books[0].keys).toHaveLength(2);
    expect(books[0].keysComplete).toBe(true);
    expect(deps.store.setWatermark).toHaveBeenCalledWith(HASH, 'annotations', NOW);
    expect(deps.store.flush).toHaveBeenCalled();
    // Nothing pushed down and nothing applied — no ack round needed.
    expect(deps.client.ackAnnotations).not.toHaveBeenCalled();
  });

  // The KOReader plugin imports any note with an xpointer as a highlight, so
  // a form answer or a drawing must never get one (#8863).
  it('fills no xpointer for a form answer or a drawing', async () => {
    const answer = makeNote({ id: 'form-1', type: 'form', note: 'Saturn V', xpointer0: undefined });
    const drawing = makeNote({ id: 'ink-1', type: 'ink', xpointer0: undefined });
    const deps = makeDeps({ getNotes: () => [answer, drawing] });

    await runBookOrbitNotesPass(deps);

    expect(deps.populateXPointers).not.toHaveBeenCalled();
  });

  it('chunks more than 50 changes and drops keys from follow-up requests', async () => {
    const notes = Array.from({ length: 51 }, (_, i) =>
      makeNote({
        id: `n${i}`,
        xpointer0: `/body/DocFragment[4]/body/p[${i + 1}]/text().0`,
        createdAt: Date.UTC(2026, 7, 3),
        updatedAt: Date.UTC(2026, 7, 3),
      }),
    );
    const deps = makeDeps({ getNotes: () => notes });
    await runBookOrbitNotesPass(deps);

    const exchangeMock = deps.client.exchangeAnnotations as ReturnType<typeof vi.fn>;
    expect(exchangeMock).toHaveBeenCalledTimes(2);
    const first = exchangeMock.mock.calls[0]![0][0];
    const second = exchangeMock.mock.calls[1]![0][0];
    expect(first.changes).toHaveLength(50);
    expect(first.keysComplete).toBe(true);
    expect(second.changes).toHaveLength(1);
    expect(second.keys).toHaveLength(0);
    expect(second.keysComplete).toBe(false);
  });

  it('keeps exchanging while the server reports more push-down pages', async () => {
    const deps = makeDeps();
    const exchangeMock = deps.client.exchangeAnnotations as ReturnType<typeof vi.fn>;
    const moreResponse = emptyExchangeResponse();
    moreResponse.results[0]!.more = true;
    exchangeMock.mockResolvedValueOnce(moreResponse);
    exchangeMock.mockResolvedValueOnce(emptyExchangeResponse());

    await runBookOrbitNotesPass(deps);
    expect(exchangeMock).toHaveBeenCalledTimes(2);
    const followUp = exchangeMock.mock.calls[1]![0][0];
    expect(followUp.changes).toHaveLength(0);
    expect(followUp.keysComplete).toBe(false);
  });

  it('returns how many notes went out', async () => {
    const notes = [
      makeNote({ id: 'n1', xpointer0: '/body/DocFragment[4]/body/p[1]/text().0' }),
      makeNote({ id: 'n2', xpointer0: '/body/DocFragment[4]/body/p[2]/text().0' }),
    ];

    const counts = await runBookOrbitNotesPass(makeDeps({ getNotes: () => notes }));

    expect(counts).toEqual({ pushed: 2, pulled: 0 });
  });

  it('counts nothing for a book BookOrbit does not know', async () => {
    const deps = makeDeps();
    (deps.client.matchCheck as ReturnType<typeof vi.fn>).mockResolvedValue({ matches: [] });

    expect(await runBookOrbitNotesPass(deps)).toMatchObject({
      pushed: 0,
      pulled: 0,
      unmatched: true,
    });
  });

  it('counts the chunks the server took before a later chunk failed', async () => {
    const notes = Array.from({ length: 51 }, (_, i) =>
      makeNote({
        id: `n${i}`,
        cfi: `epubcfi(/6/8!/4/2/${i}:0)`,
        createdAt: NOW + i,
        updatedAt: NOW,
      }),
    );
    const deps = makeDeps({ getNotes: () => notes });
    (deps.client.exchangeAnnotations as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(emptyExchangeResponse())
      .mockRejectedValueOnce(new Error('HTTP 503'));
    const counts = { pushed: 0, pulled: 0 };

    await expect(runBookOrbitNotesPass(deps, counts)).rejects.toThrow('HTTP 503');

    expect(counts.pushed).toBeGreaterThan(0);
    expect(counts.pushed).toBeLessThan(51);
  });

  it('applies pushed-down adds, acks them, and persists identities', async () => {
    const deps = makeDeps();
    const response = emptyExchangeResponse();
    response.results[0]!.toApply.add = [
      {
        serverId: 12,
        version: 1,
        datetime: '2026-08-02 09:00:00',
        datetimeUpdated: null,
        drawer: 'lighten',
        color: 'yellow',
        text: 'from server',
        note: null,
        chapter: null,
        posFormat: 'xpointer',
        pos0: '/body/DocFragment[7]/body/p[1]/text().0',
        pos1: null,
        pageno: null,
      },
    ];
    (deps.client.exchangeAnnotations as ReturnType<typeof vi.fn>).mockResolvedValue(response);

    expect((await runBookOrbitNotesPass(deps)).pulled).toBe(1);

    const merged = (deps.mergeNotes as ReturnType<typeof vi.fn>).mock.calls.find(
      (call) => (call[0] as BookNote[]).length > 0,
    );
    expect(merged?.[0][0]).toMatchObject({ text: 'from server', type: 'annotation' });
    const ackMock = deps.client.ackAnnotations as ReturnType<typeof vi.fn>;
    expect(ackMock).toHaveBeenCalledTimes(1);
    expect(ackMock.mock.calls[0]![0][0].applied[0]).toMatchObject({
      serverId: 12,
      status: 'applied',
    });
    expect(deps.store.setIdentity).toHaveBeenCalledWith(HASH, expect.any(String), {
      datetime: '2026-08-02 09:00:00',
      serverId: 12,
    });
  });

  it('does not advance the watermark when the exchange fails', async () => {
    const deps = makeDeps();
    (deps.client.exchangeAnnotations as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('network down'),
    );
    await expect(runBookOrbitNotesPass(deps)).rejects.toThrow('network down');
    expect(deps.store.setWatermark).not.toHaveBeenCalled();
  });

  it('sends each change with the chapter the resolver reports', async () => {
    const deps = makeDeps({
      getNotes: () => [makeNote({ id: 'hl' }), makeNote({ id: 'bm', type: 'bookmark' })],
      chapterForNote: (note) => (note.type === 'bookmark' ? 'Chapter 5' : 'Chapter 4'),
    });
    (deps.client.getVersion as ReturnType<typeof vi.fn>).mockResolvedValue({
      pluginVersion: '1',
      serverVersion: '1',
      capabilities: ['bookmarkSync'],
    });

    await runBookOrbitNotesPass(deps);

    const annotations = (deps.client.exchangeAnnotations as ReturnType<typeof vi.fn>).mock
      .calls[0]![0][0];
    const bookmarks = (deps.client.exchangeBookmarks as ReturnType<typeof vi.fn>).mock
      .calls[0]![0][0];
    expect(annotations.changes[0].chapter).toBe('Chapter 4');
    expect(bookmarks.changes[0].chapter).toBe('Chapter 5');
  });

  it('exchanges bookmarks only when the server advertises bookmarkSync', async () => {
    const withoutCap = makeDeps({
      getNotes: () => [makeNote({ id: 'bm', type: 'bookmark' })],
    });
    await runBookOrbitNotesPass(withoutCap);
    expect(withoutCap.client.exchangeBookmarks).not.toHaveBeenCalled();

    const withCap = makeDeps({
      getNotes: () => [makeNote({ id: 'bm', type: 'bookmark' })],
    });
    (withCap.client.getVersion as ReturnType<typeof vi.fn>).mockResolvedValue({
      pluginVersion: '1',
      serverVersion: '1',
      capabilities: ['bookmarkSync'],
    });
    await runBookOrbitNotesPass(withCap);
    expect(withCap.client.exchangeBookmarks).toHaveBeenCalledTimes(1);
    expect(withCap.store.setWatermark).toHaveBeenCalledWith(HASH, 'bookmarks', NOW);
  });

  it('match-checks but skips the note exchange when highlight sync is off', async () => {
    const deps = makeDeps({ syncNotes: false });
    await runBookOrbitNotesPass(deps);
    expect(deps.client.matchCheck).toHaveBeenCalledTimes(1);
    expect(deps.populateXPointers).not.toHaveBeenCalled();
    expect(deps.client.getVersion).not.toHaveBeenCalled();
    expect(deps.client.exchangeAnnotations).not.toHaveBeenCalled();
    expect(deps.client.exchangeBookmarks).not.toHaveBeenCalled();
  });

  it('reports an unmatched book when highlight sync is off', async () => {
    const deps = makeDeps({ syncNotes: false });
    (deps.client.matchCheck as ReturnType<typeof vi.fn>).mockResolvedValue({
      matches: [],
      libraryVersion: 'v1',
    });
    await runBookOrbitNotesPass(deps);
    expect(deps.onUnmatched).toHaveBeenCalledTimes(1);
  });

  it('pushes the reading status when highlight sync is off', async () => {
    const deps = makeDeps({
      syncNotes: false,
      syncBookStates: true,
      book: {
        hash: HASH,
        title: 'A Book',
        readingStatus: 'finished',
        readingStatusUpdatedAt: Date.UTC(2026, 7, 4, 6, 0, 0),
      },
    });
    await runBookOrbitNotesPass(deps);
    expect(deps.client.uploadBookStates).toHaveBeenCalledWith([
      { hash: HASH, status: 'complete', statusModified: '2026-08-04' },
    ]);
  });

  it('pushes the mapped reading status when enabled', async () => {
    const deps = makeDeps({
      syncBookStates: true,
      book: {
        hash: HASH,
        title: 'A Book',
        readingStatus: 'finished',
        readingStatusUpdatedAt: Date.UTC(2026, 7, 4, 6, 0, 0),
      },
    });
    await runBookOrbitNotesPass(deps);
    expect(deps.client.uploadBookStates).toHaveBeenCalledWith([
      { hash: HASH, status: 'complete', statusModified: '2026-08-04' },
    ]);

    const unread = makeDeps({
      syncBookStates: true,
      book: { hash: HASH, title: 'A Book', readingStatus: 'unread' },
    });
    await runBookOrbitNotesPass(unread);
    expect(unread.client.uploadBookStates).not.toHaveBeenCalled();
  });

  it('leaves out a reading status without a time, which would go under the date of today', async () => {
    const deps = makeDeps({
      syncBookStates: true,
      book: { hash: HASH, title: 'A Book', readingStatus: 'reading' },
    });
    await runBookOrbitNotesPass(deps);
    expect(deps.client.uploadBookStates).not.toHaveBeenCalled();
  });

  it('uses stored identities for remote-born notes when building keys', async () => {
    const remoteBorn = makeNote({ id: 'remote', createdAt: Date.UTC(2026, 7, 1, 5, 0, 0) });
    const deps = makeDeps({ getNotes: () => [remoteBorn] });
    const stored = { datetime: '2026-07-30 01:02:03', serverId: 44 };
    (deps.store.getIdentities as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Map([['remote', stored]]),
    );

    await runBookOrbitNotesPass(deps);
    const exchangeMock = deps.client.exchangeAnnotations as ReturnType<typeof vi.fn>;
    const request = exchangeMock.mock.calls[0]![0][0];
    expect(request.keys[0].dt).toBe('2026-07-30 01:02:03');
    expect(request.keys[0].dt).not.toBe(formatKoDatetime(remoteBorn.createdAt));
  });

  // BookOrbit deletes an acked note that a later complete key list leaves out,
  // so a pull lost to a kill before it was saved is deleted on every device.
  // BookOrbit up to 3.13 answers 400 to the whole request over one long note,
  // and the pass repeated it forever (#9373).
  describe('a highlight or note longer than BookOrbit takes', () => {
    const pushing = (capabilities: string[] | null) => {
      const deps = makeDeps({
        getNotes: () => [
          makeNote({ id: 'long', text: 't'.repeat(10_001), note: `${'n'.repeat(4_999)}😀 end` }),
          makeNote({ id: 'short', xpointer0: '/body/DocFragment[4]/body/p[2]/text().0' }),
        ],
      });
      const getVersion = deps.client.getVersion as ReturnType<typeof vi.fn>;
      if (capabilities) {
        getVersion.mockResolvedValue({ pluginVersion: '1', serverVersion: '1', capabilities });
      } else {
        getVersion.mockRejectedValue(new Error('offline'));
      }
      const sent = () =>
        (deps.client.exchangeAnnotations as ReturnType<typeof vi.fn>).mock.calls.flatMap(
          (call) => (call[0] as { changes: { text?: string; note?: string }[] }[])[0]!.changes,
        );
      return { deps, sent };
    };

    it('goes out shortened, with the others', async () => {
      const { deps, sent } = pushing(['bookmarkSync']);
      await runBookOrbitNotesPass(deps);
      expect(sent()).toHaveLength(2);
      expect(sent()[0]!.text).toHaveLength(10_000);
      // Not cut through the emoji.
      expect(sent()[0]!.note).toBe('n'.repeat(4_999));
      expect(sent()[1]!.text).toBe('quote');
    });

    it('goes out in full to a server that takes it', async () => {
      const { deps, sent } = pushing(['annotationExchangeLongText']);
      await runBookOrbitNotesPass(deps);
      expect(sent()[0]!.text).toHaveLength(10_001);
      expect(sent()[0]!.note).toContain('😀 end');
    });

    it('waits while the server has not said which it is', async () => {
      const { deps, sent } = pushing(null);
      await expect(runBookOrbitNotesPass(deps)).rejects.toThrow('long notes');
      expect(sent()).toEqual([]);
      expect(deps.store.setWatermark).not.toHaveBeenCalled();
    });
  });

  describe('acks a pull only once it is saved', () => {
    const annotationAdd = {
      serverId: 12,
      version: 1,
      datetime: '2026-08-02 09:00:00',
      datetimeUpdated: null,
      drawer: 'lighten',
      color: 'yellow',
      text: 'from server',
      note: null,
      chapter: null,
      posFormat: 'xpointer' as const,
      pos0: '/body/DocFragment[7]/body/p[1]/text().0',
      pos1: null,
      pageno: null,
    };
    const bookmarkAdd = {
      serverId: 3,
      pos: '/body/DocFragment[6]/body/p[1]/text().0',
      pageno: null,
      title: 'Chapter 2',
    };

    const pulling = (mergeNotes: NotesPassDeps['mergeNotes']) => {
      const deps = makeDeps({ mergeNotes });
      const annotations = emptyExchangeResponse();
      annotations.results[0]!.toApply.add = [annotationAdd];
      (deps.client.exchangeAnnotations as ReturnType<typeof vi.fn>).mockResolvedValue(annotations);
      const bookmarks = emptyBookmarkResponse();
      bookmarks.results[0]!.toApply.add = [bookmarkAdd];
      (deps.client.exchangeBookmarks as ReturnType<typeof vi.fn>).mockResolvedValue(bookmarks);
      (deps.client.getVersion as ReturnType<typeof vi.fn>).mockResolvedValue({
        pluginVersion: '1',
        serverVersion: '1',
        capabilities: ['bookmarkSync'],
      });
      return deps;
    };

    it('waits for mergeNotes to finish before acking annotations and bookmarks', async () => {
      const saves: (() => void)[] = [];
      const mergeNotes = vi.fn(() => new Promise<void>((resolve) => saves.push(resolve)));
      const deps = pulling(mergeNotes);
      const pass = runBookOrbitNotesPass(deps);

      await vi.waitFor(() => expect(saves.length).toBeGreaterThan(0));
      expect(deps.client.ackAnnotations).not.toHaveBeenCalled();
      saves[0]!();
      await vi.waitFor(() => expect(saves).toHaveLength(2));
      expect(deps.client.ackAnnotations).toHaveBeenCalledTimes(1);
      expect(deps.client.ackBookmarks).not.toHaveBeenCalled();
      saves[1]!();
      await pass;
      expect(deps.client.ackBookmarks).toHaveBeenCalledTimes(1);
    });

    it('does not ack or advance the watermark when saving the pull fails', async () => {
      const deps = pulling(vi.fn(async () => Promise.reject(new Error('disk full'))));
      await expect(runBookOrbitNotesPass(deps)).rejects.toThrow('disk full');
      expect(deps.client.ackAnnotations).not.toHaveBeenCalled();
      expect(deps.store.setWatermark).not.toHaveBeenCalled();
    });
  });

  // A watermark that passes a change the pass never read loses it for good:
  // BookOrbit takes new and edited notes only from `changes` (#8871).
  describe('sends what changed while the pass was out', () => {
    const changesSent = (mock: unknown) =>
      (mock as ReturnType<typeof vi.fn>).mock.calls.flatMap(
        (call) => (call[0] as { changes: { pos?: string; note?: string }[] }[])[0]!.changes,
      );

    it('a bookmark added during the highlight exchange', async () => {
      let clock = NOW;
      const notes = [makeNote({ id: 'hl' })];
      const deps = makeDeps({ getNotes: () => [...notes], now: () => clock });
      (deps.client.getVersion as ReturnType<typeof vi.fn>).mockResolvedValue({
        pluginVersion: '1',
        serverVersion: '1',
        capabilities: ['bookmarkSync'],
      });
      (deps.client.exchangeAnnotations as ReturnType<typeof vi.fn>).mockImplementationOnce(
        async () => {
          clock += 1000;
          notes.push(
            makeNote({
              id: 'bm',
              type: 'bookmark',
              xpointer0: '/body/DocFragment[4]/body/p[5]/text().0',
              createdAt: clock,
              updatedAt: clock,
            }),
          );
          clock += 1000;
          return emptyExchangeResponse();
        },
      );

      await runBookOrbitNotesPass(deps);
      clock += 1000;
      await runBookOrbitNotesPass(deps);

      expect(changesSent(deps.client.exchangeBookmarks).map((c) => c.pos)).toContain(
        '/body/DocFragment[4]/body/p[5]/text().0',
      );
    });

    it('a highlight edited while the pass reads its state', async () => {
      let clock = NOW;
      const notes = [makeNote({ id: 'hl', note: 'before' })];
      const store = makeStore();
      (store.getIdentities as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
        clock += 1000;
        notes[0] = { ...notes[0]!, note: 'edited mid-pass', updatedAt: clock };
        clock += 1000;
        return new Map();
      });
      const deps = makeDeps({ getNotes: () => [...notes], now: () => clock, store });

      await runBookOrbitNotesPass(deps);
      clock += 1000;
      await runBookOrbitNotesPass(deps);

      expect(changesSent(deps.client.exchangeAnnotations).map((c) => c.note)).toContain(
        'edited mid-pass',
      );
    });

    it('a highlight edited after the pass filled its xpointer', async () => {
      let clock = NOW;
      const notes = [makeNote({ id: 'hl', note: 'before', xpointer0: undefined })];
      const store = makeStore();
      (store.getIdentities as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
        clock += 1000;
        notes[0] = { ...notes[0]!, note: 'edited mid-pass', updatedAt: clock };
        clock += 1000;
        return new Map();
      });
      const deps = makeDeps({
        getNotes: () => [...notes],
        now: () => clock,
        store,
        populateXPointers: async (needs) =>
          needs.map((note) => ({ ...note, xpointer0: '/body/DocFragment[4]/body/p[2]/text().0' })),
        // Lands in the store, as the reader's merge does.
        mergeNotes: vi.fn(async (upserts: BookNote[]) => {
          for (const upsert of upserts) {
            const i = notes.findIndex((note) => note.id === upsert.id);
            notes[i] = { ...notes[i]!, ...upsert };
          }
        }),
      });

      await runBookOrbitNotesPass(deps);
      clock += 1000;
      await runBookOrbitNotesPass(deps);

      expect(changesSent(deps.client.exchangeAnnotations).map((c) => c.note)).toContain(
        'edited mid-pass',
      );
    });

    it('a highlight edited while its xpointer was being filled', async () => {
      let clock = NOW;
      const notes = [makeNote({ id: 'hl', note: 'before', xpointer0: undefined })];
      const deps = makeDeps({
        getNotes: () => [...notes],
        now: () => clock,
        populateXPointers: async (needs) => {
          clock += 1000;
          notes[0] = { ...notes[0]!, note: 'edited mid-pass', updatedAt: clock };
          clock += 1000;
          return needs.map((note) => ({
            ...note,
            xpointer0: '/body/DocFragment[4]/body/p[2]/text().0',
            updatedAt: clock,
          }));
        },
        // Lands in the store when newer, as the reader's merge does.
        mergeNotes: vi.fn(async (upserts: BookNote[]) => {
          for (const upsert of upserts) {
            const i = notes.findIndex((note) => note.id === upsert.id);
            if (notes[i]!.updatedAt <= upsert.updatedAt) notes[i] = { ...notes[i]!, ...upsert };
          }
        }),
      });

      await runBookOrbitNotesPass(deps);

      expect(notes[0]!.note).toBe('edited mid-pass');
      expect(changesSent(deps.client.exchangeAnnotations).map((c) => c.note)).toContain(
        'edited mid-pass',
      );
    });
  });

  // The server's answer is as old as the request; what the reader did meanwhile
  // is newer (#9371).
  describe('keeps what changed here while the request was out', () => {
    const POS = '/body/DocFragment[4]/body/p[1]/text().0';
    const POS_END = '/body/DocFragment[4]/body/p[1]/text().9';
    const CREATED = Date.UTC(2026, 7, 1);
    const KEY = bookOrbitKey(formatKoDatetime(CREATED), POS);
    const annotationId = bookOrbitNoteId(HASH, 'annotation', POS, POS_END);
    const bookmarkId = bookOrbitNoteId(HASH, 'bookmark', POS);

    const serverEdit = {
      serverId: 7,
      version: 3,
      key: KEY,
      datetime: null,
      datetimeUpdated: '2026-08-05 11:00:00',
      drawer: 'underscore',
      color: 'blue',
      text: 'quote',
      note: 'edited on the server',
      chapter: null,
    };
    const serverAdd = {
      serverId: 8,
      version: 1,
      datetime: '2026-08-04 09:00:00',
      datetimeUpdated: null,
      drawer: 'lighten',
      color: 'yellow',
      text: 'quote',
      note: 'from the server',
      chapter: null,
      posFormat: 'xpointer' as const,
      pos0: POS,
      pos1: POS_END,
      pageno: null,
    };

    /** A reader with one note, whose store merges the way the reader's does. */
    const reader = (note: BookNote) => {
      const state = { clock: NOW, notes: [note] };
      const deps = makeDeps({
        getNotes: () => state.notes,
        now: () => state.clock,
        mergeNotes: vi.fn(async (upserts: BookNote[], deleteNoteIds: string[]) => {
          const byId = new Map(state.notes.map((n) => [n.id, n]));
          for (const id of deleteNoteIds) {
            const existing = byId.get(id);
            if (existing && !existing.deletedAt) {
              byId.set(id, { ...existing, deletedAt: state.clock, updatedAt: state.clock });
            }
          }
          for (const upsert of upserts) {
            const existing = byId.get(upsert.id);
            if (existing && !deleteNoteIds.includes(upsert.id)) {
              if (existing.updatedAt > upsert.updatedAt) continue;
            }
            byId.set(upsert.id, { ...existing, ...upsert });
          }
          state.notes = [...byId.values()];
        }),
      });
      (deps.client.getVersion as ReturnType<typeof vi.fn>).mockResolvedValue({
        pluginVersion: '1',
        serverVersion: '1',
        capabilities: ['bookmarkSync'],
      });
      const change = (patch: (at: number) => Partial<BookNote>) => {
        state.clock += 1000;
        // Some of the reader's controls edit the note in place.
        Object.assign(state.notes[0]!, patch(state.clock));
        state.clock += 1000;
      };
      const annotationAnswer = (
        toApply: Partial<ExchangeResponse['results'][number]['toApply']>,
        meanwhile: () => void = () => {},
        more = false,
      ) =>
        (deps.client.exchangeAnnotations as ReturnType<typeof vi.fn>).mockImplementationOnce(
          async () => {
            meanwhile();
            const response = emptyExchangeResponse();
            Object.assign(response.results[0]!.toApply, toApply);
            response.results[0]!.more = more;
            return response;
          },
        );
      const nextPass = async () => {
        state.clock += 1000;
        const exchange = deps.client.exchangeAnnotations as ReturnType<typeof vi.fn>;
        exchange.mockClear();
        await runBookOrbitNotesPass(deps);
        return exchange.mock.calls[0]![0][0] as { keys: { k: string }[]; changes: KoAnnotation[] };
      };
      return { state, deps, change, annotationAnswer, nextPass };
    };

    it('an edit, when the server edited the same highlight', async () => {
      const r = reader(makeNote({ note: 'before' }));
      r.annotationAnswer({ edit: [serverEdit] }, () =>
        r.change((at) => ({ note: 'edited here', updatedAt: at })),
      );

      await runBookOrbitNotesPass(r.deps);

      expect(r.state.notes[0]).toMatchObject({ note: 'edited here', style: 'highlight' });
      // Not acked: the server then joins the two edits when this one arrives.
      expect(r.deps.client.ackAnnotations).not.toHaveBeenCalled();
      expect((await r.nextPass()).changes.map((c) => c.note)).toEqual(['edited here']);
    });

    it('a deletion, when the server edited the same highlight', async () => {
      // A note that came from a sync carries a null deletedAt.
      const r = reader(makeNote({ deletedAt: null }));
      // The deletion replaces the note, as the sidebar does.
      r.annotationAnswer({ edit: [serverEdit] }, () => {
        r.state.clock += 1000;
        r.state.notes = [{ ...r.state.notes[0]!, deletedAt: r.state.clock }];
        r.state.clock += 1000;
      });

      await runBookOrbitNotesPass(r.deps);

      expect(r.state.notes[0]!.deletedAt).toBeTruthy();
      expect((await r.nextPass()).keys).toEqual([]);
    });

    it('a deletion, when the server offers the highlight or bookmark again', async () => {
      for (const type of ['annotation', 'bookmark'] as const) {
        const id = type === 'annotation' ? annotationId : bookmarkId;
        const r = reader(makeNote({ id, type, createdAt: CREATED }));
        const remove = () => r.change((at) => ({ deletedAt: at }));
        const { client } = r.deps;
        if (type === 'annotation') {
          r.annotationAnswer({ add: [serverAdd] }, remove);
        } else {
          (client.exchangeBookmarks as ReturnType<typeof vi.fn>).mockImplementationOnce(
            async () => {
              remove();
              const response = emptyBookmarkResponse();
              response.results[0]!.toApply.add = [
                { serverId: 8, pos: POS, pageno: null, title: 'Page 7' },
              ];
              return response;
            },
          );
        }

        await runBookOrbitNotesPass(r.deps);

        expect(r.state.notes[0]!.deletedAt, type).toBeTruthy();
        // Acked, so that its missing key tells the server to delete it too.
        // Left unacked, the server would offer it again and bring it back.
        const ack = type === 'annotation' ? client.ackAnnotations : client.ackBookmarks;
        expect(ack, type).toHaveBeenCalledWith([
          expect.objectContaining({
            applied: [expect.objectContaining({ serverId: 8, status: 'applied' })],
          }),
        ]);
      }
    });

    it('an edit, when the server replaced the highlight with one at the same position', async () => {
      const r = reader(makeNote({ id: annotationId, note: 'before' }));
      r.annotationAnswer(
        { delete: [{ serverId: 7, key: KEY, datetime: null }], add: [serverAdd] },
        () => r.change((at) => ({ note: 'edited here', updatedAt: at })),
      );

      await runBookOrbitNotesPass(r.deps);

      expect(r.state.notes[0]).toMatchObject({ note: 'edited here' });
      expect(r.state.notes[0]!.deletedAt).toBeFalsy();
      const next = await r.nextPass();
      expect(next.keys.map((key) => key.k)).toEqual([bookOrbitKey(serverAdd.datetime, POS)]);
      expect(next.changes.map((c) => c.note)).toEqual(['edited here']);
    });

    it('but not what the pass itself pulled, so a later page can bring a highlight back', async () => {
      const r = reader(makeNote({ id: annotationId, note: 'before' }));
      r.annotationAnswer({ delete: [{ serverId: 7, key: KEY, datetime: null }] }, undefined, true);
      r.annotationAnswer({ add: [serverAdd] });

      await runBookOrbitNotesPass(r.deps);

      expect(r.state.notes[0]).toMatchObject({ note: 'from the server', deletedAt: null });
    });

    it('without asking again and again for a page it can take nothing from', async () => {
      const r = reader(makeNote({ note: 'before' }));
      const edit = () => r.change((at) => ({ note: 'edited here', updatedAt: at }));
      r.annotationAnswer({ edit: [serverEdit] }, edit, true);
      r.annotationAnswer({ edit: [serverEdit] }, undefined, true);

      await runBookOrbitNotesPass(r.deps);

      expect(r.deps.client.exchangeAnnotations).toHaveBeenCalledTimes(2);
      expect(r.state.notes[0]).toMatchObject({ note: 'edited here' });
    });

    it('and applies what a later page brings for a note an earlier page added', async () => {
      const key = bookOrbitKey(serverAdd.datetime, POS);
      for (const kind of ['edit', 'delete'] as const) {
        const r = reader(makeNote({ xpointer0: `${POS}5` }));
        r.annotationAnswer({ add: [serverAdd] }, undefined, true);
        r.annotationAnswer(
          kind === 'edit'
            ? { edit: [{ ...serverEdit, serverId: 8, key }] }
            : { delete: [{ serverId: 8, key, datetime: null }] },
        );

        await runBookOrbitNotesPass(r.deps);

        const added = r.state.notes.find((note) => note.id === annotationId)!;
        if (kind === 'edit') expect(added.note).toBe('edited on the server');
        else expect(added.deletedAt).toBeTruthy();
      }
    });

    it('and deletes a bookmark that an earlier page added', async () => {
      const r = reader(makeNote({ xpointer0: `${POS}5` }));
      const { client } = r.deps;
      const exchange = client.exchangeBookmarks as ReturnType<typeof vi.fn>;
      const first = emptyBookmarkResponse();
      first.results[0]!.toApply.add = [{ serverId: 8, pos: POS, pageno: null, title: 'Page 7' }];
      first.results[0]!.more = true;
      exchange.mockResolvedValueOnce(first).mockImplementationOnce(async () => {
        const [[acked]] = (client.ackBookmarks as ReturnType<typeof vi.fn>).mock.calls[0]!;
        const second = emptyBookmarkResponse();
        second.results[0]!.toApply.delete = [
          { serverId: 8, key: acked.applied[0].key, datetime: null },
        ];
        return second;
      });

      await runBookOrbitNotesPass(r.deps);

      expect(r.state.notes.find((note) => note.id === bookmarkId)!.deletedAt).toBeTruthy();
    });
  });

  describe('asks for further pages (#9372)', () => {
    const add = (serverId: number) => ({
      serverId,
      version: 1,
      datetime: '2026-08-04 09:00:00',
      datetimeUpdated: null,
      drawer: 'lighten',
      color: 'yellow',
      text: 'quote',
      note: null,
      chapter: null,
      posFormat: 'xpointer' as const,
      pos0: `/body/DocFragment[7]/body/p[${serverId}]/text().0`,
      pos1: null,
      pageno: null,
    });
    /** Answers each request with `page`; one that never stops asking fails. */
    const answer = (deps: NotesPassDeps, page: (request: number) => ExchangeResponse) => {
      let requests = 0;
      const exchange = deps.client.exchangeAnnotations as ReturnType<typeof vi.fn>;
      exchange.mockImplementation(async () => {
        if (requests === 40) throw new Error('still asking');
        return page(requests++);
      });
      return exchange;
    };
    const page = (adds: ReturnType<typeof add>[], more: boolean) => {
      const response = emptyExchangeResponse();
      response.results[0]!.toApply.add = adds;
      response.results[0]!.more = more;
      return response;
    };

    it('until one repeats what could not be placed', async () => {
      const deps = makeDeps({ resolvePosition: async () => null });
      const exchange = answer(deps, () => page([add(1), add(2)], true));

      await runBookOrbitNotesPass(deps);

      expect(exchange).toHaveBeenCalledTimes(2);
      expect(deps.store.setWatermark).toHaveBeenCalledWith(HASH, 'annotations', NOW);
    });

    it('for as long as each one brings something else', async () => {
      const deps = makeDeps();
      const exchange = answer(deps, (i) => page([add(1), add(i + 2)], i < 24));

      expect((await runBookOrbitNotesPass(deps)).pulled).toBeGreaterThanOrEqual(26);

      expect(exchange).toHaveBeenCalledTimes(25);
    });

    it('but not forever when they come back empty', async () => {
      const deps = makeDeps();
      const exchange = answer(deps, () => page([], true));

      await runBookOrbitNotesPass(deps);

      expect(exchange).toHaveBeenCalledTimes(10);
    });

    it('also when empty ones come in between', async () => {
      const deps = makeDeps();
      const exchange = answer(deps, (i) => page(i % 2 ? [] : [add(i + 1)], i < 24));

      await runBookOrbitNotesPass(deps);

      expect(exchange).toHaveBeenCalledTimes(25);
    });

    // Without its identity the note goes out under another key next time, and
    // BookOrbit deletes the one it had.
    it.each([
      ['is unmatched', () => ({ results: [], unmatched: [HASH] })],
      ['is left out', () => ({ results: [], unmatched: [] })],
      [
        'fails',
        () => {
          throw new Error('offline');
        },
      ],
    ])('and saves what an earlier one added when a later one %s', async (_, later) => {
      const deps = makeDeps();
      answer(deps, (i) => (i === 0 ? page([add(1)], true) : later()));

      await runBookOrbitNotesPass(deps).catch(() => {});

      const [added] = (deps.store.setIdentity as ReturnType<typeof vi.fn>).mock.invocationCallOrder;
      const flushed = (deps.store.flush as ReturnType<typeof vi.fn>).mock.invocationCallOrder;
      expect(added).toBeDefined();
      expect(flushed.some((at) => at > added!)).toBe(true);
      expect(deps.store.setWatermark).not.toHaveBeenCalled();
    });

    it('and has not finished when the book is unmatched on the way', async () => {
      const deps = makeDeps();
      answer(deps, (i) => (i === 0 ? page([add(1)], true) : { results: [], unmatched: [HASH] }));

      expect((await runBookOrbitNotesPass(deps)).unmatched).toBe(true);

      expect(deps.onUnmatched).toHaveBeenCalledTimes(1);
      expect(deps.store.setWatermark).not.toHaveBeenCalled();
    });
  });

  it('sends the notes again when the server left the book out of its answer', async () => {
    // As it does for a copy whose positions it can't place: nothing was taken.
    const deps = makeDeps({
      syncBookStates: true,
      book: {
        hash: HASH,
        title: 'A Book',
        readingStatus: 'finished',
        readingStatusUpdatedAt: NOW,
      },
    });
    const { client } = deps;
    const leftOut = { results: [], unmatched: [] };
    (client.exchangeAnnotations as ReturnType<typeof vi.fn>).mockResolvedValue(leftOut);
    (client.exchangeBookmarks as ReturnType<typeof vi.fn>).mockResolvedValue(leftOut);
    (client.getVersion as ReturnType<typeof vi.fn>).mockResolvedValue({
      capabilities: ['bookmarkSync'],
    });

    expect(await runBookOrbitNotesPass(deps)).toEqual({ pushed: 0, pulled: 0 });

    expect(client.exchangeBookmarks).toHaveBeenCalledTimes(1);
    expect(deps.store.setWatermark).not.toHaveBeenCalled();
    expect(deps.onUnmatched).not.toHaveBeenCalled();
    expect(client.uploadBookStates).toHaveBeenCalledTimes(1);
  });

  it('merges only the notes that gained an xpointer, so a failed conversion writes nothing', async () => {
    const needs = makeNote({ id: 'needs', xpointer0: undefined });
    const deps = makeDeps({
      getNotes: () => [needs],
      populateXPointers: vi.fn(async (notes: BookNote[]) => notes),
    });
    await runBookOrbitNotesPass(deps);
    expect(deps.mergeNotes).not.toHaveBeenCalled();
  });
});

describe('isBookOrbitPassEnabled', () => {
  const base = {
    enabled: true,
    serverUrl: 'https://books.example.com',
    username: 'alice',
    userkey: 'key',
    syncProgress: false,
    syncNotes: false,
    syncStats: false,
    syncBookStates: false,
  } as BookOrbitSettings;

  it.each([
    'syncProgress',
    'syncNotes',
    'syncStats',
    'syncBookStates',
  ] as const)('runs while only %s is on, so an unmatched book still gets listed for linking', (field) => {
    expect(isBookOrbitPassEnabled({ ...base, [field]: true })).toBe(true);
  });

  it('does not run when every sync option is off', () => {
    expect(isBookOrbitPassEnabled(base)).toBe(false);
  });

  it('does not run while disconnected or disabled', () => {
    expect(isBookOrbitPassEnabled({ ...base, syncProgress: true, enabled: false })).toBe(false);
    expect(isBookOrbitPassEnabled({ ...base, syncProgress: true, userkey: '' })).toBe(false);
  });

  it('keeps what moved before a pass failed, in counts the caller holds', async () => {
    const deps = makeDeps({
      getNotes: () => [makeNote({ updatedAt: NOW })],
    });
    (deps.client.exchangeBookmarks as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('HTTP 503'),
    );
    (deps.client.getVersion as ReturnType<typeof vi.fn>).mockResolvedValue({
      pluginVersion: '1',
      serverVersion: '1',
      capabilities: ['bookmarkSync'],
    });
    const counts = { pushed: 0, pulled: 0 };

    await expect(runBookOrbitNotesPass(deps, counts)).rejects.toThrow('HTTP 503');

    expect(counts.pushed).toBeGreaterThan(0);
  });
});
