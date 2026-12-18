// @vitest-environment happy-dom
import { describe, expect, test, vi } from 'vitest';
import type { BookNote } from '@/types/book';
import { md5, partialMD5Ranges } from '@/utils/md5';
import { findGrimmoryBook } from '@/services/grimmory/bookMatch';
import { GrimmoryRequestError } from '@/services/grimmory/GrimmoryClient';
import type { GrimmoryBookMatch } from '@/services/grimmory/GrimmorySyncStore';
import type { GrimmoryLinkKind, GrimmoryNoteLink } from '@/services/grimmory/notesSync';
import { runGrimmoryPass, type GrimmoryPassDeps } from '@/services/grimmory/notesPass';
import type {
  GrimmoryAnnotation,
  GrimmoryBook,
  GrimmoryBookmark,
  GrimmoryBookNote,
  GrimmoryBookNoteV2,
} from '@/services/grimmory/types';

const makeFile = (size: number, seed: number) => {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + seed) & 0xff;
  return bytes;
};

const hashOf = (bytes: Uint8Array) => {
  const hasher = md5.create();
  for (const [start, end] of partialMD5Ranges(bytes.length)) hasher.update(bytes.slice(start, end));
  return hasher.hex();
};

const LOCAL = makeFile(414_345, 1);
const OTHER = makeFile(414_345, 2); // same size, different bytes
const HASH = hashOf(LOCAL);

class FakeServer {
  files = new Map<number, Uint8Array>([
    [1, OTHER],
    [2, LOCAL],
  ]);
  books: GrimmoryBook[] = [
    {
      id: 1,
      primaryFile: { id: 1, fileSizeKb: Math.floor(OTHER.length / 1024), bookType: 'EPUB' },
    },
    {
      id: 2,
      primaryFile: { id: 5, fileSizeKb: 10, bookType: 'PDF' },
      alternativeFormats: [
        { id: 2, fileSizeKb: Math.floor(LOCAL.length / 1024), bookType: 'EPUB' },
      ],
    },
  ];
  annotations: GrimmoryAnnotation[] = [];
  bookmarks: GrimmoryBookmark[] = [];
  nextId = 100;
  statuses: string[] = [];

  listBooks = vi.fn(async () => this.books);
  readContent = vi.fn(async (bookId: number, _type: unknown, start: number, end: number) => {
    const file = this.files.get(bookId)!;
    // Grimmory answers a range past the end of the file with a 416.
    if (start >= file.length) throw new GrimmoryRequestError(416, 'range not satisfiable');
    return file.slice(start, end);
  });
  contentLength = vi.fn(async (bookId: number) => this.files.get(bookId)!.length);
  getAnnotations = vi.fn(async (bookId: number) =>
    this.annotations.filter((a) => a.bookId === bookId),
  );
  createAnnotation = vi.fn(async (body: Omit<GrimmoryAnnotation, 'id'>) => {
    if (this.annotations.some((a) => a.cfi === body.cfi)) {
      throw new GrimmoryRequestError(409, 'duplicate');
    }
    const created = { ...body, id: this.nextId++ };
    this.annotations.push(created);
    return created;
  });
  updateAnnotation = vi.fn(async (id: number, body: Partial<GrimmoryAnnotation>) => {
    const annotation = this.annotations.find((a) => a.id === id)!;
    Object.assign(annotation, body);
    return annotation;
  });
  deleteAnnotation = vi.fn(async (id: number) => {
    this.annotations = this.annotations.filter((a) => a.id !== id);
  });
  getBookmarks = vi.fn(async (bookId: number) => this.bookmarks.filter((b) => b.bookId === bookId));
  createBookmark = vi.fn(async (body: { bookId: number; cfi: string; title?: string }) => {
    const created = { ...body, id: this.nextId++ };
    this.bookmarks.push(created);
    return created;
  });
  updateBookmark = vi.fn(async (id: number, body: Partial<GrimmoryBookmark>) => {
    const bookmark = this.bookmarks.find((b) => b.id === id)!;
    Object.assign(bookmark, body);
    return bookmark;
  });
  deleteBookmark = vi.fn(async (id: number) => {
    this.bookmarks = this.bookmarks.filter((b) => b.id !== id);
  });
  bookNotes: GrimmoryBookNote[] = [];
  getBookNotes = vi.fn(async (bookId: number) => this.bookNotes.filter((n) => n.bookId === bookId));
  saveBookNote = vi.fn(
    async (body: { id?: number; bookId: number; title?: string; content: string }) => {
      const existing = this.bookNotes.find((n) => n.id === body.id);
      if (existing) return Object.assign(existing, body);
      const created = { ...body, id: this.nextId++ };
      this.bookNotes.push(created);
      return created;
    },
  );
  deleteBookNote = vi.fn(async (id: number) => {
    this.bookNotes = this.bookNotes.filter((n) => n.id !== id);
  });
  notesV2: GrimmoryBookNoteV2[] = [];
  getBookNotesV2 = vi.fn(async (bookId: number) => this.notesV2.filter((n) => n.bookId === bookId));
  createBookNoteV2 = vi.fn(async (body: Omit<GrimmoryBookNoteV2, 'id'>) => {
    // Grimmory refuses a note without content, and a second note at a CFI.
    if (!body.noteContent) throw new GrimmoryRequestError(400, 'Note content is required');
    if (this.notesV2.some((n) => n.cfi === body.cfi)) {
      throw new GrimmoryRequestError(409, 'duplicate');
    }
    const created = { ...body, id: this.nextId++ };
    this.notesV2.push(created);
    return created;
  });
  deleteBookNoteV2 = vi.fn(async (id: number) => {
    this.notesV2 = this.notesV2.filter((n) => n.id !== id);
  });
  updateReadStatus = vi.fn(async (_bookId: number, status: string) => {
    this.statuses.push(status);
  });
}

class MemoryStore {
  books = new Map<string, GrimmoryBookMatch>();
  links: GrimmoryNoteLink[] = [];
  getBook = vi.fn(async (_account: string, hash: string) => this.books.get(hash) ?? null);
  setBook = vi.fn(async (_account: string, hash: string, match: GrimmoryBookMatch) => {
    this.books.set(hash, match);
  });
  deleteBook = vi.fn(async (_account: string, hash: string) => {
    this.books.delete(hash);
    this.links = [];
  });
  getLinks = vi.fn(async () => [...this.links]);
  setLinks = vi.fn(
    async (_account: string, _hash: string, kind: GrimmoryLinkKind, links: GrimmoryNoteLink[]) => {
      this.links = [...this.links.filter((l) => l.kind !== kind), ...links];
    },
  );
}

const setup = (notes: BookNote[] = []) => {
  const server = new FakeServer();
  const store = new MemoryStore();
  const state = { notes };
  let next = 0;
  const deps: GrimmoryPassDeps = {
    client: server,
    store,
    account: 'http://grimmory|admin',
    book: { hash: HASH, fileSize: LOCAL.length },
    syncNotes: true,
    syncNotebook: true,
    syncBookStates: true,
    notebookCfi: LOCATION,
    getNotes: () => state.notes,
    mergeNotes: (upserts, deleteIds) => {
      const byId = new Map(state.notes.map((n) => [n.id, n]));
      for (const note of upserts) byId.set(note.id, { ...byId.get(note.id), ...note });
      for (const id of deleteIds) {
        const note = byId.get(id);
        if (note) byId.set(id, { ...note, deletedAt: 9999, updatedAt: 9999 });
      }
      state.notes = [...byId.values()];
    },
    chapterForNote: () => 'Chapter 1',
    palette: { yellow: '#facc15' },
    now: () => 5000,
    newId: () => `new-${++next}`,
    onUnmatched: vi.fn(),
  };
  return { server, store, state, deps };
};

const LOCATION = 'epubcfi(/6/4!/4/2/1:0)';

const notebook = (content: string, updatedAt = 1000): BookNote => ({
  id: 'notebook',
  type: 'notebook',
  cfi: LOCATION,
  note: content,
  createdAt: 1000,
  updatedAt,
});

const excerpt: BookNote = {
  id: 'e1',
  type: 'excerpt',
  cfi: 'epubcfi(/6/8!/4/2/12,/1:0,/1:9)',
  text: 'Curiouser',
  note: '',
  createdAt: 1000,
  updatedAt: 1000,
};

const highlight: BookNote = {
  id: 'n1',
  type: 'annotation',
  cfi: 'epubcfi(/6/8!/4/2/10,/1:0,/1:20)',
  text: 'Down the Rabbit-Hole',
  note: '',
  style: 'highlight',
  color: 'yellow',
  createdAt: 1000,
  updatedAt: 1000,
};

describe('findGrimmoryBook', () => {
  test('matches by partial MD5 among files of the same size, alternative formats included', async () => {
    const server = new FakeServer();
    const match = await findGrimmoryBook(server, { hash: HASH, fileSize: LOCAL.length });
    expect(match).toEqual({
      bookId: 2,
      bookFileId: 2,
      bookType: 'EPUB',
      isPrimary: false,
      statusPushedAt: 0,
    });
    // The PDF primary file is a different size and is never read.
    expect(server.readContent.mock.calls.some(([, type]) => type === 'PDF')).toBe(false);
  });

  test('finds nothing for a book not on the server', async () => {
    const server = new FakeServer();
    server.files.set(2, makeFile(LOCAL.length, 3));
    expect(await findGrimmoryBook(server, { hash: HASH, fileSize: LOCAL.length })).toBeNull();
  });

  // #7809: Grimmory updates a file's hash, not its fileSizeKb, when it writes
  // metadata into the file, so the listed size is the file's old size.
  test('finds a book whose listed size is stale by its title', async () => {
    const server = new FakeServer();
    server.books = [
      {
        id: 2,
        metadata: { title: 'Alice in Wonderland (Grimmory edit)' },
        primaryFile: { id: 2, fileSizeKb: Math.floor(LOCAL.length / 1024) + 1, bookType: 'EPUB' },
      },
    ];
    expect(await findGrimmoryBook(server, { hash: HASH, fileSize: LOCAL.length })).toBeNull();
    const match = await findGrimmoryBook(server, {
      hash: HASH,
      fileSize: LOCAL.length,
      titles: ['Alice in  Wonderland (Grimmory Edit)'],
    });
    expect(match).toMatchObject({ bookId: 2, bookFileId: 2, isPrimary: true });
  });

  test('a same-title file is checked by its real length, not only its partial MD5', async () => {
    const server = new FakeServer();
    // A shorter copy still holds every range the partial MD5 reads.
    const prefix = LOCAL.slice(0, 300_000);
    expect(partialMD5Ranges(LOCAL.length).every(([, end]) => end <= prefix.length)).toBe(true);
    server.files.set(1, prefix);
    server.books = [
      {
        id: 1,
        metadata: { title: 'Alice' },
        primaryFile: { id: 1, fileSizeKb: Math.floor(prefix.length / 1024), bookType: 'EPUB' },
      },
      {
        id: 2,
        metadata: { title: 'Alice' },
        primaryFile: { id: 2, fileSizeKb: Math.floor(LOCAL.length / 1024) + 1, bookType: 'EPUB' },
      },
    ];
    const match = await findGrimmoryBook(server, {
      hash: HASH,
      fileSize: LOCAL.length,
      titles: ['Alice'],
    });
    expect(match).toMatchObject({ bookId: 2 });
  });
});

describe('runGrimmoryPass', () => {
  test('a book not on the server is reported, nothing is sent', async () => {
    const { server, deps } = setup([highlight]);
    server.files.set(2, makeFile(LOCAL.length, 3));
    await runGrimmoryPass({ ...deps, book: { ...deps.book, hash: 'f'.repeat(32) } });
    expect(deps.onUnmatched).toHaveBeenCalled();
    expect(server.createAnnotation).not.toHaveBeenCalled();
  });

  test('returns how many notes went each way', async () => {
    const { server, state, deps } = setup([highlight]);

    expect(await runGrimmoryPass(deps)).toEqual({ pushed: 1, pulled: 0 });
    expect(await runGrimmoryPass(deps)).toEqual({ pushed: 0, pulled: 0 });

    state.notes = [{ ...highlight, note: 'a note', updatedAt: 2000 }];
    expect(await runGrimmoryPass(deps)).toEqual({ pushed: 1, pulled: 0 });

    server.annotations.push({
      ...server.annotations[0]!,
      id: 99,
      cfi: 'epubcfi(/6/8!/4/2/14,/1:0,/1:9)',
    });
    expect((await runGrimmoryPass(deps)).pulled).toBe(1);
  });

  test('keeps what moved before a pass failed, in counts the caller holds', async () => {
    const { server, deps } = setup([highlight]);
    server.getBookmarks.mockRejectedValueOnce(new GrimmoryRequestError(503, 'down'));
    const counts = { pushed: 0, pulled: 0 };

    await expect(runGrimmoryPass(deps, counts)).rejects.toThrow();

    expect(counts).toEqual({ pushed: 1, pulled: 0 });
  });

  test('counts nothing for a book Grimmory does not have', async () => {
    const { server, deps } = setup([highlight]);
    server.files.set(2, makeFile(LOCAL.length, 3));

    const counts = await runGrimmoryPass({
      ...deps,
      book: { ...deps.book, hash: 'f'.repeat(32) },
    });

    expect(counts).toMatchObject({ pushed: 0, pulled: 0, unmatched: true });
  });

  test('creates, edits and deletes a highlight on the server across passes', async () => {
    const { server, state, deps } = setup([highlight]);

    await runGrimmoryPass(deps);
    expect(server.annotations).toEqual([
      expect.objectContaining({
        bookId: 2,
        cfi: highlight.cfi,
        text: highlight.text,
        color: '#FACC15',
        style: 'highlight',
        chapterTitle: 'Chapter 1',
      }),
    ]);

    state.notes = [{ ...highlight, note: 'a note', updatedAt: 2000 }];
    await runGrimmoryPass(deps);
    expect(server.annotations[0]!.note).toBe('a note');

    state.notes = [{ ...state.notes[0]!, deletedAt: 3000, updatedAt: 3000 }];
    await runGrimmoryPass(deps);
    expect(server.annotations).toEqual([]);
  });

  test('an edit not yet sent when a pass fails is sent by the next pass, not overwritten', async () => {
    const other: BookNote = { ...highlight, id: 'n2', cfi: 'epubcfi(/6/8!/4/2/12,/1:0,/1:9)' };
    const { server, state, deps } = setup([highlight, other]);
    await runGrimmoryPass(deps);
    expect(server.annotations).toHaveLength(2);

    state.notes = [
      { ...highlight, note: 'edited here', updatedAt: 2000 },
      { ...other, deletedAt: 2000, updatedAt: 2000 },
    ];
    server.deleteAnnotation.mockRejectedValueOnce(new GrimmoryRequestError(503, 'down'));
    await expect(runGrimmoryPass(deps)).rejects.toThrow();

    await runGrimmoryPass(deps);
    expect(state.notes.find((n) => n.id === 'n1')!.note).toBe('edited here');
    expect(server.annotations).toEqual([expect.objectContaining({ note: 'edited here' })]);
  });

  test('brings in, updates and removes a server highlight across passes', async () => {
    const { server, state, deps } = setup();
    server.annotations = [
      { id: 7, bookId: 2, cfi: highlight.cfi, text: highlight.text!, color: '#FACC15', note: 'x' },
    ];

    await runGrimmoryPass(deps);
    expect(state.notes).toEqual([
      expect.objectContaining({ id: 'new-1', cfi: highlight.cfi, note: 'x', color: 'yellow' }),
    ]);
    expect(server.createAnnotation).not.toHaveBeenCalled();

    server.annotations[0]!.note = 'edited on the web';
    await runGrimmoryPass(deps);
    expect(state.notes[0]!.note).toBe('edited on the web');
    expect(server.updateAnnotation).not.toHaveBeenCalled();

    server.annotations = [];
    await runGrimmoryPass(deps);
    expect(state.notes[0]!.deletedAt).toBeTruthy();
  });

  test('a bookmark with a note is created, then given its note', async () => {
    const { server, deps } = setup([
      {
        id: 'b1',
        type: 'bookmark',
        cfi: 'epubcfi(/6/8!/4/2/10)',
        text: 'Chapter I',
        note: 'remember',
        createdAt: 1000,
        updatedAt: 1000,
      },
    ]);
    await runGrimmoryPass(deps);
    expect(server.bookmarks).toEqual([
      expect.objectContaining({
        cfi: 'epubcfi(/6/8!/4/2/10)',
        title: 'Chapter I',
        notes: 'remember',
      }),
    ]);
  });

  test('a duplicate CFI (409) is left for the next pass to pair', async () => {
    const { server, store, deps } = setup([highlight]);
    // Created at this CFI by another client between the list and the create.
    server.getAnnotations.mockResolvedValueOnce([]);
    server.annotations = [{ id: 7, bookId: 2, cfi: highlight.cfi, text: highlight.text! }];

    await runGrimmoryPass(deps);
    expect(store.links).toEqual([]);

    await runGrimmoryPass(deps);
    expect(store.links).toEqual([
      { noteId: 'n1', kind: 'annotation', serverId: 7, localUpdatedAt: 1000 },
    ]);
  });

  test('sends a reading status once per change', async () => {
    const { server, deps } = setup();
    const book = { ...deps.book, readingStatus: 'finished' as const, readingStatusUpdatedAt: 10 };
    await runGrimmoryPass({ ...deps, book });
    await runGrimmoryPass({ ...deps, book });
    expect(server.statuses).toEqual(['READ']);

    await runGrimmoryPass({
      ...deps,
      book: { ...book, readingStatus: 'abandoned', readingStatusUpdatedAt: 20 },
    });
    // Readest shows 'abandoned' as On hold, which is Grimmory's Paused.
    expect(server.statuses).toEqual(['READ', 'PAUSED']);
  });

  test('forgets the match when the book is gone from the server', async () => {
    const { server, store, deps } = setup();
    await runGrimmoryPass(deps);
    expect(store.books.size).toBe(1);

    server.getAnnotations.mockRejectedValueOnce(new GrimmoryRequestError(404, 'Book not found'));
    await expect(runGrimmoryPass(deps)).rejects.toThrow('Book not found');
    expect(store.books.size).toBe(0);
  });

  test('sends an excerpt as a Grimmory note quoting it, then removes it', async () => {
    const { server, state, deps } = setup([excerpt]);

    expect(await runGrimmoryPass(deps)).toEqual({ pushed: 1, pulled: 0 });
    // Grimmory requires note content, so the quote is its note too.
    expect(server.notesV2).toEqual([
      expect.objectContaining({
        bookId: 2,
        cfi: excerpt.cfi,
        selectedText: 'Curiouser',
        noteContent: 'Curiouser',
        chapterTitle: 'Chapter 1',
      }),
    ]);
    expect(await runGrimmoryPass(deps)).toEqual({ pushed: 0, pulled: 0 });

    state.notes = [{ ...excerpt, deletedAt: 2000, updatedAt: 2000 }];
    await runGrimmoryPass(deps);
    expect(server.notesV2).toEqual([]);
  });

  test('brings in notes written in Grimmory as excerpts that keep their note', async () => {
    const { server, state, deps } = setup();
    server.notesV2 = [
      { id: 8, bookId: 2, cfi: excerpt.cfi, selectedText: 'Curiouser', noteContent: 'She grows' },
      // Sent by Readest on another device: the quote is its note.
      {
        id: 9,
        bookId: 2,
        cfi: 'epubcfi(/6/8!/4/2/14,/1:0,/1:5)',
        selectedText: 'Drink',
        noteContent: 'Drink',
      },
    ];

    await runGrimmoryPass(deps);
    expect(state.notes).toEqual([
      expect.objectContaining({
        type: 'excerpt',
        cfi: excerpt.cfi,
        text: 'Curiouser',
        note: 'She grows',
      }),
      expect.objectContaining({ type: 'excerpt', text: 'Drink', note: '' }),
    ]);
    expect(server.createBookNoteV2).not.toHaveBeenCalled();

    server.notesV2[0]!.noteContent = 'She shrinks';
    await runGrimmoryPass(deps);
    expect(state.notes[0]!.note).toBe('She shrinks');
  });

  test("an excerpt meeting its Grimmory note for the first time takes Grimmory's note", async () => {
    // Synced from another device before that device brought the note in.
    const { server, state, deps } = setup([{ ...excerpt, updatedAt: 4000 }]);
    server.notesV2 = [
      { id: 8, bookId: 2, cfi: excerpt.cfi, selectedText: 'Curiouser', noteContent: 'She grows' },
    ];

    await runGrimmoryPass(deps);
    expect(state.notes[0]!.note).toBe('She grows');
    expect(server.notesV2[0]!.noteContent).toBe('She grows');
  });

  test('sends the Notebook as one Grimmory book note and keeps the two in step', async () => {
    const { server, state, deps } = setup([notebook('# Thoughts')]);

    await runGrimmoryPass(deps);
    expect(server.bookNotes).toEqual([
      expect.objectContaining({ bookId: 2, title: 'Readest Notebook', content: '# Thoughts' }),
    ]);

    state.notes = [notebook('# Thoughts\n\nMore', 2000)];
    await runGrimmoryPass(deps);
    expect(server.bookNotes).toEqual([expect.objectContaining({ content: '# Thoughts\n\nMore' })]);

    server.bookNotes[0]!.content = 'Edited in Grimmory';
    await runGrimmoryPass(deps);
    expect(state.notes).toEqual([
      expect.objectContaining({ id: 'notebook', type: 'notebook', note: 'Edited in Grimmory' }),
    ]);
    expect(server.saveBookNote).toHaveBeenCalledTimes(2);
    expect(await runGrimmoryPass(deps)).toEqual({ pushed: 0, pulled: 0 });

    // Grimmory takes no empty note: clearing the Notebook deletes it there.
    state.notes = [{ ...state.notes[0]!, note: '', updatedAt: 9000 }];
    await runGrimmoryPass(deps);
    expect(server.bookNotes).toEqual([]);
  });

  test('another device takes up the Notebook note by its title instead of adding one', async () => {
    const { server, state, deps } = setup();
    server.bookNotes = [
      { id: 3, bookId: 2, title: 'Shelf list', content: 'not ours' },
      { id: 4, bookId: 2, title: 'Readest Notebook', content: 'from the other device' },
    ];

    await runGrimmoryPass(deps);
    expect(state.notes).toEqual([
      expect.objectContaining({
        id: 'notebook',
        type: 'notebook',
        cfi: LOCATION,
        note: 'from the other device',
      }),
    ]);
    expect(server.saveBookNote).not.toHaveBeenCalled();
    expect(server.bookNotes.map((n) => n.content)).toEqual(['not ours', 'from the other device']);
  });

  test('a Notebook note deleted in Grimmory is sent again; the Notebook here is kept', async () => {
    const { server, state, deps } = setup([notebook('keep me')]);
    await runGrimmoryPass(deps);

    server.bookNotes = [];
    await runGrimmoryPass(deps);
    expect(state.notes[0]!.note).toBe('keep me');
    expect(server.bookNotes).toEqual([expect.objectContaining({ content: 'keep me' })]);
  });

  test('a Notebook saved while the pass reads Grimmory is sent, not overwritten', async () => {
    const { server, state, deps } = setup([notebook('A')]);
    await runGrimmoryPass(deps);
    server.bookNotes[0]!.content = 'B from Grimmory';

    server.getBookNotes.mockImplementationOnce(async (bookId: number) => {
      const notes = server.bookNotes.filter((n) => n.bookId === bookId);
      state.notes = [notebook('C saved meanwhile', 4000)];
      return notes;
    });
    await runGrimmoryPass(deps);

    expect(state.notes[0]!.note).toBe('C saved meanwhile');
    expect(server.bookNotes[0]!.content).toBe('C saved meanwhile');
  });

  test('devices whose Notebook note was deleted in Grimmory agree on one new note', async () => {
    const a = setup([notebook('shared')]);
    await runGrimmoryPass(a.deps);
    // Device B linked to the same note, from its own first pass.
    const b = setup([notebook('shared')]);
    const deviceB = { ...b.deps, client: a.server };
    await runGrimmoryPass(deviceB);
    expect(a.server.bookNotes).toHaveLength(1);

    a.server.bookNotes = [];
    await runGrimmoryPass(a.deps);
    await runGrimmoryPass(deviceB);
    expect(a.server.bookNotes).toEqual([expect.objectContaining({ content: 'shared' })]);
  });

  test('syncs the Notebook of a fixed-layout book, without its highlights', async () => {
    const { server, deps } = setup([highlight, notebook('page notes')]);
    await runGrimmoryPass({ ...deps, syncNotes: false });
    expect(server.bookNotes).toEqual([expect.objectContaining({ content: 'page notes' })]);
    expect(server.createAnnotation).not.toHaveBeenCalled();
  });

  test("leaves a Notebook over Grimmory's 64 KB limit on the device", async () => {
    const { server, deps } = setup([notebook('é'.repeat(40_000))]);
    await runGrimmoryPass(deps);
    expect(server.saveBookNote).not.toHaveBeenCalled();
  });
});
