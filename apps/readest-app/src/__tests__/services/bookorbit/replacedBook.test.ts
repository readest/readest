// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { BookOrbitSyncStore } from '@/services/bookorbit/BookOrbitSyncStore';
import { bookOrbitKey, bookOrbitNoteId, formatKoDatetime } from '@/services/bookorbit/noteMapping';
import { type NotesPassDeps, runBookOrbitNotesPass } from '@/services/bookorbit/notesPass';
import type {
  BookmarkExchangeBookRequest,
  ExchangeAckBook,
  BookmarkAckBook,
  ExchangeBookRequest,
} from '@/services/bookorbit/types';
import type { BookNote } from '@/types/book';
import type { AppService } from '@/types/system';

const OLD = 'a'.repeat(32);
const NEW = 'b'.repeat(32);
const DAY = 86_400_000;
const START = Date.UTC(2026, 7, 1, 8, 0, 0);

interface ServerNote {
  serverId: number;
  datetime: string;
  pos: string;
  text: string;
  changedAt: number;
}

/**
 * Highlights and bookmarks as BookOrbit keeps them: each file hash is a device
 * of its own, a highlight is known by its time and place and a bookmark by its
 * place, and a device is offered every note it hasn't sent or acked.
 */
const makeServer = () => {
  let clock = 0;
  const annotations: ServerNote[] = [];
  const bookmarks: ServerNote[] = [];
  const links = new Map<string, { note: ServerNote; key: string; at: number }>();
  const link = (device: string, note: ServerNote, key: string) =>
    links.set(`${device}:${note.serverId}`, { note, key, at: ++clock });
  const add = (list: ServerNote[], note: Pick<ServerNote, 'datetime' | 'pos' | 'text'>) => {
    const added = { ...note, serverId: annotations.length + bookmarks.length, changedAt: ++clock };
    list.push(added);
    return added;
  };
  const offered = (list: ServerNote[], device: string) =>
    list.filter((note) => {
      const known = links.get(`${device}:${note.serverId}`);
      return !known || known.at < note.changedAt;
    });
  const isLinked = (device: string, list: ServerNote[], key: string) =>
    list.some((note) => links.get(`${device}:${note.serverId}`)?.key === key);

  const client: NotesPassDeps['client'] = {
    getVersion: async () => ({
      pluginVersion: '1',
      serverVersion: '1',
      capabilities: ['bookmarkSync'],
    }),
    matchCheck: async ([book]) => ({
      matches: [{ hash: book!.hash, bookId: 1, bookFileId: 1 }],
      libraryVersion: 'v1',
    }),
    exchangeAnnotations: async (books: ExchangeBookRequest[]) => {
      const { hash, changes } = books[0]!;
      for (const { datetime, pos0, text = '' } of changes) {
        const key = bookOrbitKey(datetime, pos0);
        const known = annotations.find((note) => bookOrbitKey(note.datetime, note.pos) === key);
        if (!isLinked(hash, annotations, key)) {
          link(hash, known ?? add(annotations, { datetime, pos: pos0, text }), key);
        }
      }
      const toApply = {
        add: offered(annotations, hash).map((note) => ({
          serverId: note.serverId,
          version: 1,
          datetime: note.datetime,
          datetimeUpdated: null,
          drawer: 'lighten',
          color: 'yellow',
          text: note.text,
          note: null,
          chapter: null,
          posFormat: 'xpointer' as const,
          pos0: note.pos,
          pos1: null,
          pageno: null,
        })),
        edit: [],
        delete: [],
      };
      return {
        results: [{ hash, bookId: 1, toApply, more: false, skippedNoPosition: 0 }],
        unmatched: [],
      };
    },
    ackAnnotations: async (books: ExchangeAckBook[]) => {
      for (const { serverId } of books[0]!.applied) {
        const note = annotations.find((entry) => entry.serverId === serverId)!;
        link(books[0]!.hash, note, bookOrbitKey(note.datetime, note.pos));
      }
    },
    exchangeBookmarks: async (books: BookmarkExchangeBookRequest[]) => {
      const { hash, changes } = books[0]!;
      for (const { datetime, pos, note: label, chapter } of changes) {
        const key = bookOrbitKey(datetime, pos);
        if (isLinked(hash, bookmarks, key)) continue;
        const text = label ?? chapter ?? 'Bookmark';
        const known = bookmarks.find((note) => note.pos === pos);
        if (known && known.text !== text) Object.assign(known, { text, changedAt: ++clock });
        link(hash, known ?? add(bookmarks, { datetime, pos, text }), key);
      }
      const toApply = {
        add: offered(bookmarks, hash).map((note) => ({
          serverId: note.serverId,
          pos: note.pos,
          pageno: null,
          title: note.text,
        })),
        delete: [],
      };
      return { results: [{ hash, bookId: 1, toApply, more: false }], unmatched: [] };
    },
    ackBookmarks: async (books: BookmarkAckBook[]) => {
      for (const { serverId, key } of books[0]!.applied) {
        link(books[0]!.hash, bookmarks.find((entry) => entry.serverId === serverId)!, key!);
      }
    },
    uploadBookStates: async () => undefined,
  };
  return {
    client,
    annotations,
    bookmarks,
    add,
    rename: (note: ServerNote, text: string) => Object.assign(note, { text, changedAt: ++clock }),
  };
};

/** The tables of `bookorbit-sync.db`, as far as the store reads and writes them. */
const makeAppService = () => {
  const tables: Record<string, Map<string, Record<string, unknown>>> = {};
  const db = {
    select: vi.fn(async (sql: string, params: unknown[]) => {
      const table = /FROM (\w+)/.exec(sql)![1]!;
      return [...(tables[table]?.values() ?? [])].filter((row) => row['book_hash'] === params[0]);
    }),
    execute: vi.fn(async (sql: string, params: unknown[]) => {
      const [, table, columns] = /INSERT INTO (\w+)\s+\(([^)]+)\)/.exec(sql)!;
      const row = Object.fromEntries(
        columns!.split(',').map((name, i) => [name.trim(), params[i]]),
      );
      (tables[table!] ??= new Map()).set(`${row['book_hash']}:${row['note_id']}`, row);
    }),
    close: vi.fn(async () => {}),
  };
  return { openDatabase: async () => db } as unknown as AppService;
};

const position = (n: number) => `/body/DocFragment[4]/body/p[${n}]/text().0`;

const makeNote = (n: number, overrides: Partial<BookNote> = {}): BookNote => ({
  id: `note-${n}`,
  type: 'annotation',
  cfi: `epubcfi(/6/8!/4/${n * 2}/1:0)`,
  xpointer0: position(n),
  text: `text ${n}`,
  note: '',
  createdAt: START + n * 1000,
  updatedAt: START + n * 1000,
  ...overrides,
});

describe('BookOrbit notes of a book whose file was replaced (#10102)', () => {
  let server: ReturnType<typeof makeServer>;
  let appService: AppService;
  let notes: BookNote[];
  let clock: number;

  beforeEach(() => {
    server = makeServer();
    appService = makeAppService();
    notes = [];
    clock = START + DAY;
  });

  /** One pass of a reader that has just opened the version `hash` of the book. */
  const sync = async (hash: string, replacedHashes?: string[]) => {
    clock += DAY;
    await runBookOrbitNotesPass({
      client: server.client,
      store: new BookOrbitSyncStore(appService),
      book: { hash, replacedHashes, title: 'A Book' },
      getNotes: () => notes,
      mergeNotes: async (upserts) => {
        const byId = new Map(notes.map((note) => [note.id, note]));
        for (const note of upserts) byId.set(note.id, { ...byId.get(note.id), ...note });
        notes = [...byId.values()];
      },
      resolvePosition: async (pos) => ({ cfi: `cfi of ${pos}`, verified: true }),
      populateXPointers: async (list) => list,
      chapterForNote: () => 'Chapter 1',
      syncNotes: true,
      syncBookStates: false,
      now: () => clock,
      onUnmatched: vi.fn(),
    });
  };

  test('adds none of more than 50 highlights and bookmarks a second time', async () => {
    notes = [
      ...Array.from({ length: 60 }, (_, i) => makeNote(i + 1)),
      ...Array.from({ length: 60 }, (_, i) => makeNote(i + 101, { type: 'bookmark' })),
    ];
    await sync(OLD);
    expect(server.annotations).toHaveLength(60);
    expect(server.bookmarks).toHaveLength(60);

    await sync(NEW, [OLD]);

    expect(notes).toHaveLength(120);
    expect(server.annotations).toHaveLength(60);
    expect(server.bookmarks).toHaveLength(60);
  });

  test('keeps the identity of a highlight that was made elsewhere at another local time', async () => {
    // As KOReader sends it, in the time of its own zone, eight hours ahead.
    server.add(server.annotations, {
      datetime: formatKoDatetime(START + DAY / 3),
      pos: position(1),
      text: 'from KOReader',
    });
    await sync(OLD);
    expect(notes).toHaveLength(1);
    // Readest Cloud brings the same highlight with the real time.
    notes = [{ ...notes[0]!, createdAt: START }];

    await sync(NEW, [OLD]);

    expect(server.annotations).toHaveLength(1);
    expect(notes).toHaveLength(1);
  });

  test('keeps the title of a bookmark that came from BookOrbit', async () => {
    const bookmark = server.add(server.bookmarks, {
      datetime: '',
      pos: position(1),
      text: 'My favourite scene',
    });
    await sync(OLD);
    await sync(NEW, [OLD]);
    expect(bookmark.text).toBe('My favourite scene');

    server.rename(bookmark, 'Read this again');
    await sync(NEW, [OLD]);
    expect(notes.map((note) => note.text)).toEqual(['Read this again']);
    expect(bookmark.text).toBe('Read this again');
  });

  // What an update left behind before the notes kept their ids (#10102).
  describe('with a bookmark that is in the book twice', () => {
    const copy = (hash: string, overrides: Partial<BookNote> = {}) =>
      makeNote(1, {
        id: bookOrbitNoteId(hash, 'bookmark', position(1)),
        type: 'bookmark',
        text: 'My favourite scene',
        // When it was pulled.
        createdAt: hash === OLD ? START : START + DAY / 2,
        ...overrides,
      });

    test.each([
      ['both copies', {}],
      ['the older copy deleted', { deletedAt: START + DAY }],
    ])('keeps its title on the server: %s', async (_, older) => {
      const bookmark = server.add(server.bookmarks, {
        datetime: '',
        pos: position(1),
        text: 'My favourite scene',
      });
      notes = [copy(OLD, older), copy(NEW)];

      await sync(NEW, [OLD]);

      expect(bookmark.text).toBe('My favourite scene');
    });

    test('renames the copy that is left, and leaves the deleted one deleted', async () => {
      server.add(server.bookmarks, { datetime: '', pos: position(1), text: 'Read this again' });
      notes = [copy(OLD, { deletedAt: START + DAY }), copy(NEW)];

      await sync(NEW, [OLD]);
      server.rename(server.bookmarks[0]!, 'Read this again');
      await sync(NEW, [OLD]);

      expect(notes.map(({ text, deletedAt }) => [text, !!deletedAt])).toEqual([
        ['My favourite scene', true],
        ['Read this again', false],
      ]);
    });
  });
});
