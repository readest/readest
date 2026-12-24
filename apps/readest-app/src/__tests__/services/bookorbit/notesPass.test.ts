// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { formatKoDatetime } from '@/services/bookorbit/noteMapping';
import {
  isBookOrbitPassEnabled,
  runBookOrbitNotesPass,
  type NotesPassDeps,
} from '@/services/bookorbit/notesPass';
import type { BookOrbitSettings } from '@/types/settings';
import type { BookmarkExchangeResponse, ExchangeResponse } from '@/services/bookorbit/types';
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
