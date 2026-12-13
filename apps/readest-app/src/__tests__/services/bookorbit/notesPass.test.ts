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
    expect(deps.mergeNotes).toHaveBeenCalledWith([enriched], [], { xpointersOnly: true });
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
    const counts: { pushed: number; pulled: number; unmatched?: boolean } = {
      pushed: 0,
      pulled: 0,
    };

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

  it('awaits mergeNotes persistence before acking or advancing watermark', async () => {
    const order: string[] = [];
    const deps = makeDeps({
      mergeNotes: vi.fn(async () => {
        await Promise.resolve();
        order.push('merge');
      }),
    });
    const response = emptyExchangeResponse();
    response.results[0]!.toApply.add = [
      {
        serverId: 21,
        version: 1,
        datetime: '2026-08-02 09:00:00',
        datetimeUpdated: null,
        drawer: 'lighten',
        color: 'yellow',
        text: 'persisted',
        note: null,
        chapter: null,
        posFormat: 'xpointer',
        pos0: '/body/DocFragment[7]/body/p[1]/text().0',
        pos1: null,
        pageno: null,
      },
    ];
    (deps.client.exchangeAnnotations as ReturnType<typeof vi.fn>).mockResolvedValue(response);
    (deps.client.ackAnnotations as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      order.push('ack');
    });

    await runBookOrbitNotesPass(deps);
    expect(order).toEqual(['merge', 'ack']);
  });

  it('does not ack or advance watermark when mergeNotes rejects', async () => {
    const deps = makeDeps({
      mergeNotes: vi.fn(async () => {
        throw new Error('disk full');
      }),
    });
    const response = emptyExchangeResponse();
    response.results[0]!.toApply.add = [
      {
        serverId: 22,
        version: 1,
        datetime: '2026-08-02 09:00:00',
        datetimeUpdated: null,
        drawer: 'lighten',
        color: 'yellow',
        text: 'unsaved',
        note: null,
        chapter: null,
        posFormat: 'xpointer',
        pos0: '/body/DocFragment[7]/body/p[1]/text().0',
        pos1: null,
        pageno: null,
      },
    ];
    (deps.client.exchangeAnnotations as ReturnType<typeof vi.fn>).mockResolvedValue(response);

    await expect(runBookOrbitNotesPass(deps)).rejects.toThrow('disk full');
    expect(deps.client.ackAnnotations).not.toHaveBeenCalled();
    expect(deps.store.setWatermark).not.toHaveBeenCalled();
  });

  it('does not re-push pulled annotations or bookmarks on the next pass even when clock advances mid-pass', async () => {
    let clock = NOW;
    const notes: BookNote[] = [];
    const store = makeStore();
    const deps = makeDeps({
      store,
      now: () => {
        clock += 500;
        return clock;
      },
      getNotes: () => notes,
      mergeNotes: async (upserts) => {
        notes.push(...upserts);
      },
    });
    (deps.client.getVersion as ReturnType<typeof vi.fn>).mockResolvedValue({
      pluginVersion: '1',
      serverVersion: '1',
      capabilities: ['bookmarkSync'],
    });
    const annResp = emptyExchangeResponse();
    annResp.results[0]!.toApply.add = [
      {
        serverId: 30,
        version: 1,
        datetime: '2026-08-05 12:10:00', // 10 min ahead of client clock
        datetimeUpdated: null,
        drawer: 'lighten',
        color: 'yellow',
        text: 'remote highlight',
        note: null,
        chapter: null,
        posFormat: 'xpointer',
        pos0: '/body/DocFragment[7]/body/p[1]/text().0',
        pos1: null,
        pageno: null,
      },
    ];
    const bmResp = emptyBookmarkResponse();
    bmResp.results[0]!.toApply.add = [
      {
        serverId: 31,
        pos: '/body/DocFragment[7]/body/p[2]/text().0',
        pageno: 4,
        title: 'Ch 1',
      },
    ];
    (deps.client.exchangeAnnotations as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(annResp)
      .mockResolvedValueOnce(emptyExchangeResponse());
    (deps.client.exchangeBookmarks as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(bmResp)
      .mockResolvedValueOnce(emptyBookmarkResponse());

    await runBookOrbitNotesPass(deps);
    expect(notes).toHaveLength(2);

    // Second pass: nothing was edited locally, so changes must be empty.
    await runBookOrbitNotesPass(deps);
    const secondAnnReq = (deps.client.exchangeAnnotations as ReturnType<typeof vi.fn>).mock
      .calls[1]![0][0];
    const secondBmReq = (deps.client.exchangeBookmarks as ReturnType<typeof vi.fn>).mock
      .calls[1]![0][0];
    expect(secondAnnReq.changes).toHaveLength(0);
    expect(secondBmReq.changes).toHaveLength(0);
  });

  it('skips ink, notebook, and excerpt notes when populating xpointers', async () => {
    const ink = makeNote({ id: 'ink1', type: 'ink', xpointer0: undefined });
    const nb = makeNote({ id: 'nb1', type: 'notebook', xpointer0: undefined });
    const ex = makeNote({ id: 'ex1', type: 'excerpt', xpointer0: undefined });
    const deps = makeDeps({ getNotes: () => [ink, nb, ex] });

    await runBookOrbitNotesPass(deps);
    expect(deps.populateXPointers).not.toHaveBeenCalled();
    expect(deps.mergeNotes).not.toHaveBeenCalled();
  });

  it('caps runaway more:true pull pagination loops', async () => {
    const deps = makeDeps();
    const moreResp = emptyExchangeResponse();
    moreResp.results[0]!.more = true;
    (deps.client.exchangeAnnotations as ReturnType<typeof vi.fn>).mockResolvedValue(moreResp);

    await runBookOrbitNotesPass(deps);
    // 1 initial chunk + 20 capped follow-up pages
    expect(deps.client.exchangeAnnotations).toHaveBeenCalledTimes(21);
  });

  it('deduplicates redundant book-state uploads via lastSentBookState', async () => {
    const onBookStateSent = vi.fn();
    const deps = makeDeps({
      syncNotes: false,
      syncBookStates: true,
      book: {
        hash: HASH,
        title: 'A Book',
        readingStatus: 'finished',
        readingStatusUpdatedAt: Date.UTC(2026, 7, 4, 6, 0, 0),
      },
      lastSentBookState: { status: 'complete', statusModified: '2026-08-04' },
      onBookStateSent,
    });
    await runBookOrbitNotesPass(deps);
    expect(deps.client.uploadBookStates).not.toHaveBeenCalled();
    expect(onBookStateSent).not.toHaveBeenCalled();
  });

  it('calls onBookStateSent on upload success, skips it on failure, and re-uploads when status changes', async () => {
    const onBookStateSent = vi.fn();
    const deps = makeDeps({
      syncNotes: false,
      syncBookStates: true,
      book: {
        hash: HASH,
        title: 'A Book',
        readingStatus: 'finished',
        readingStatusUpdatedAt: undefined,
      },
      onBookStateSent,
    });
    await runBookOrbitNotesPass(deps);
    expect(deps.client.uploadBookStates).toHaveBeenCalledTimes(1);
    expect(onBookStateSent).toHaveBeenCalledWith({
      status: 'complete',
      statusModified: '2026-08-05',
    });

    // When readingStatusUpdatedAt is undefined, same status deduplicates even on a later date.
    const nextDay = makeDeps({
      syncNotes: false,
      syncBookStates: true,
      now: () => NOW + 2 * 86400_000,
      book: { hash: HASH, title: 'A Book', readingStatus: 'finished' },
      lastSentBookState: { status: 'complete', statusModified: '2026-08-05' },
      onBookStateSent,
    });
    await runBookOrbitNotesPass(nextDay);
    expect(nextDay.client.uploadBookStates).not.toHaveBeenCalled();

    // When uploadBookStates rejects, onBookStateSent is not called.
    const failing = makeDeps({
      syncNotes: false,
      syncBookStates: true,
      book: { hash: HASH, title: 'A Book', readingStatus: 'abandoned' },
      lastSentBookState: { status: 'complete', statusModified: '2026-08-05' },
      onBookStateSent,
    });
    (failing.client.uploadBookStates as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('offline'),
    );
    await runBookOrbitNotesPass(failing);
    expect(failing.client.uploadBookStates).toHaveBeenCalledTimes(1);
    expect(onBookStateSent).toHaveBeenCalledTimes(1);
  });

  it('persists bookmarks via mergeNotes before ackBookmarks and aborts ack on mergeNotes rejection', async () => {
    const order: string[] = [];
    const store = makeStore();
    const deps = makeDeps({
      store,
      mergeNotes: vi.fn(async () => {
        order.push('merge');
      }),
    });
    (deps.client.getVersion as ReturnType<typeof vi.fn>).mockResolvedValue({
      pluginVersion: '1',
      serverVersion: '1',
      capabilities: ['bookmarkSync'],
    });
    (deps.client.exchangeBookmarks as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      results: [
        {
          hash: HASH,
          bookId: 1,
          toApply: {
            add: [
              {
                serverId: 41,
                pos: '/body/DocFragment[3]/body/p[1]/text().0',
                pageno: 3,
                title: 'Ch 3',
              },
            ],
            delete: [],
          },
          more: false,
        },
      ],
      unmatched: [],
    });
    (deps.client.ackBookmarks as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      order.push('ack');
    });

    await runBookOrbitNotesPass(deps);
    expect(order).toEqual(['merge', 'ack']);
    expect(store.flushed).toBeGreaterThanOrEqual(2);

    // Rejection stops ackBookmarks and keeps bookmarks watermark unchanged.
    const failStore = makeStore();
    const failing = makeDeps({
      store: failStore,
      mergeNotes: vi.fn(async () => {
        throw new Error('disk full');
      }),
    });
    (failing.client.getVersion as ReturnType<typeof vi.fn>).mockResolvedValue({
      pluginVersion: '1',
      serverVersion: '1',
      capabilities: ['bookmarkSync'],
    });
    (failing.client.exchangeBookmarks as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      results: [
        {
          hash: HASH,
          bookId: 1,
          toApply: {
            add: [
              {
                serverId: 42,
                pos: '/body/DocFragment[4]/body/p[1]/text().0',
                pageno: 4,
                title: 'Ch 4',
              },
            ],
            delete: [],
          },
          more: false,
        },
      ],
      unmatched: [],
    });
    await expect(runBookOrbitNotesPass(failing)).rejects.toThrow('disk full');
    expect(failing.client.ackBookmarks).not.toHaveBeenCalled();
    expect(failStore.watermarks['bookmarks']).toBe(0);
  });

  it('skips mergeNotes when populateXPointers returns no resolved xpointer0', async () => {
    const noXp = makeNote({ id: 'noxp', xpointer0: undefined });
    const deps = makeDeps({
      getNotes: () => [noXp],
      populateXPointers: vi.fn(async () => [noXp]),
    });
    await runBookOrbitNotesPass(deps);
    expect(deps.populateXPointers).toHaveBeenCalledTimes(1);
    expect(deps.mergeNotes).not.toHaveBeenCalled();
  });

  it('handles unmatched during follow-up pull pages without advancing watermark', async () => {
    const store = makeStore();
    const deps = makeDeps({ store });
    const page1 = emptyExchangeResponse();
    page1.results[0]!.more = true;
    (deps.client.exchangeAnnotations as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(page1)
      .mockResolvedValueOnce({ results: [], unmatched: [HASH] });

    const counts: { pushed: number; pulled: number; unmatched?: boolean } = {
      pushed: 0,
      pulled: 0,
    };
    await runBookOrbitNotesPass(deps, counts);
    expect(deps.onUnmatched).toHaveBeenCalledTimes(1);
    expect(counts.unmatched).toBe(true);
    expect(store.watermarks['annotations']).toBe(0);
  });

  it('re-reads fresh notes before bookmarks phase so concurrent bookmark edits during annotations phase are pushed', async () => {
    const notes: BookNote[] = [makeNote({ id: 'ann1' })];
    let clock = NOW;
    const deps = makeDeps({
      now: () => clock,
      getNotes: () => [...notes],
    });
    (deps.client.getVersion as ReturnType<typeof vi.fn>).mockResolvedValue({
      pluginVersion: '1',
      serverVersion: '1',
      capabilities: ['bookmarkSync'],
    });
    (deps.client.exchangeAnnotations as ReturnType<typeof vi.fn>).mockImplementationOnce(
      async () => {
        // User creates a bookmark while the annotations exchange is in flight.
        clock += 500;
        notes.push(
          makeNote({
            id: 'bm-concurrent',
            type: 'bookmark',
            xpointer0: '/body/DocFragment[9]/body/p[1]/text().0',
            createdAt: clock,
            updatedAt: clock,
          }),
        );
        clock += 100;
        return emptyExchangeResponse();
      },
    );

    await runBookOrbitNotesPass(deps);
    const bmReq = (deps.client.exchangeBookmarks as ReturnType<typeof vi.fn>).mock.calls[0]![0][0];
    expect(bmReq.changes).toHaveLength(1);
    expect(bmReq.changes[0]!.pos).toBe('/body/DocFragment[9]/body/p[1]/text().0');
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
