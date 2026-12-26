import { describe, it, expect, vi } from 'vitest';
import { Book } from '@/types/book';
import { AppService } from '@/types/system';

function makeBook(overrides: Partial<Book> = {}): Book {
  return {
    hash: 'abc123',
    format: 'EPUB',
    title: 'Test Book',
    author: 'Test Author',
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

export function libraryTests(getService: () => AppService) {
  describe('Library', () => {
    it('should return empty array when no library file exists', async () => {
      const books = await getService().loadLibraryBooks();
      expect(books).toEqual([]);
    });

    it('should save and load a single book', async () => {
      const service = getService();
      const book = makeBook();
      await service.saveLibraryBooks([book]);

      const loaded = await service.loadLibraryBooks();
      expect(loaded).toHaveLength(1);
      expect(loaded[0]!.hash).toBe('abc123');
      expect(loaded[0]!.title).toBe('Test Book');
      expect(loaded[0]!.author).toBe('Test Author');
    });

    it('should save and load multiple books', async () => {
      const service = getService();
      const books = [
        makeBook({ hash: 'h1', title: 'Book One' }),
        makeBook({ hash: 'h2', title: 'Book Two' }),
        makeBook({ hash: 'h3', title: 'Book Three' }),
      ];
      await service.saveLibraryBooks(books);

      const loaded = await service.loadLibraryBooks();
      expect(loaded).toHaveLength(3);
      const titles = loaded.map((b) => b.title).sort();
      expect(titles).toEqual(['Book One', 'Book Three', 'Book Two']);
    });

    it('should strip coverImageUrl when saving', async () => {
      const service = getService();
      const book = makeBook({ coverImageUrl: 'http://example.com/cover.jpg' });
      await service.saveLibraryBooks([book]);

      const raw = (await service.readFile('library.json', 'Books', 'text')) as string;
      const parsed = JSON.parse(raw) as Book[];
      expect(parsed[0]!.coverImageUrl).toBeUndefined();
    });

    it('should create backup file alongside main file', async () => {
      const service = getService();
      await service.saveLibraryBooks([makeBook()]);

      expect(await service.exists('library.json', 'Books')).toBe(true);
      expect(await service.exists('library.json.bak', 'Books')).toBe(true);
    });

    it('should fall back to backup when main file is corrupted', async () => {
      const service = getService();
      const book = makeBook({ hash: 'good' });
      await service.saveLibraryBooks([book]);

      // Corrupt the main file
      await service.writeFile('library.json', 'Books', '{corrupted data!!!');

      const loaded = await service.loadLibraryBooks();
      expect(loaded).toHaveLength(1);
      expect(loaded[0]!.hash).toBe('good');
    });

    it('should return empty array when both main and backup are corrupted', async () => {
      const service = getService();
      await service.saveLibraryBooks([makeBook()]);

      await service.writeFile('library.json', 'Books', 'bad');
      await service.writeFile('library.json.bak', 'Books', 'bad');

      const loaded = await service.loadLibraryBooks();
      expect(loaded).toEqual([]);
    });

    it('should overwrite (and shrink) the library only when replace is set', async () => {
      const service = getService();
      await service.saveLibraryBooks([makeBook({ hash: 'old' })]);

      const newBooks = [makeBook({ hash: 'new1' }), makeBook({ hash: 'new2' })];
      await service.saveLibraryBooks(newBooks, { replace: true });

      const loaded = await service.loadLibraryBooks();
      expect(loaded).toHaveLength(2);
      const hashes = loaded.map((b) => b.hash).sort();
      expect(hashes).toEqual(['new1', 'new2']);
    });

    it('should preserve all book fields through round-trip', async () => {
      const service = getService();
      const book = makeBook({
        hash: 'full',
        title: 'Full Book',
        author: 'Full Author',
        format: 'PDF',
        tags: ['fiction', 'sci-fi'],
        groupName: 'Series A',
        progress: [5, 100],
        createdAt: 1000,
        updatedAt: 2000,
      });
      await service.saveLibraryBooks([book]);

      const loaded = await service.loadLibraryBooks();
      expect(loaded[0]!.hash).toBe('full');
      expect(loaded[0]!.format).toBe('PDF');
      expect(loaded[0]!.tags).toEqual(['fiction', 'sci-fi']);
      expect(loaded[0]!.groupName).toBe('Series A');
      expect(loaded[0]!.progress).toEqual([5, 100]);
    });

    it('should set updatedAt from lastUpdated for legacy books', async () => {
      const service = getService();
      // Write a legacy book JSON with lastUpdated but no updatedAt
      const legacyBook = {
        hash: 'legacy',
        format: 'EPUB',
        title: 'Old',
        author: 'A',
        createdAt: 1000,
        lastUpdated: 5000,
      };
      await service.writeFile('library.json', 'Books', JSON.stringify([legacyBook]));

      const loaded = await service.loadLibraryBooks();
      expect(loaded[0]!.updatedAt).toBe(5000);
    });

    it('should clear the library when saving an empty array with replace', async () => {
      const service = getService();
      await service.saveLibraryBooks([makeBook()]);
      await service.saveLibraryBooks([], { replace: true });

      const loaded = await service.loadLibraryBooks();
      expect(loaded).toEqual([]);
    });

    // Merge-floor safebelt: a routine save may ADD or MODIFY rows (including
    // setting `deletedAt` tombstones) but must never silently DROP a book that
    // exists on disk. Guards against a stale or partially-loaded in-memory
    // library wiping library.json (the cold-start "Open with" race).
    it('should not drop on-disk books absent from the saved set (merge floor)', async () => {
      const service = getService();
      await service.saveLibraryBooks([
        makeBook({ hash: 'a', title: 'A' }),
        makeBook({ hash: 'b', title: 'B' }),
        makeBook({ hash: 'c', title: 'C' }),
      ]);

      // A later save that only knows about 'a' must not erase 'b' and 'c'.
      await service.saveLibraryBooks([makeBook({ hash: 'a', title: 'A2' })]);

      const loaded = await service.loadLibraryBooks();
      const byHash = Object.fromEntries(loaded.map((b) => [b.hash, b.title]));
      expect(loaded).toHaveLength(3);
      expect(byHash).toEqual({ a: 'A2', b: 'B', c: 'C' });
    });

    it('should preserve the whole library when an empty set is saved (no wipe)', async () => {
      const service = getService();
      await service.saveLibraryBooks([makeBook({ hash: 'a' }), makeBook({ hash: 'b' })]);

      await service.saveLibraryBooks([]);

      const loaded = await service.loadLibraryBooks();
      expect(loaded.map((b) => b.hash).sort()).toEqual(['a', 'b']);
    });

    it('should keep tombstones (deletedAt) not present in the incoming set', async () => {
      const service = getService();
      await service.saveLibraryBooks([
        makeBook({ hash: 'live' }),
        makeBook({ hash: 'gone', deletedAt: 1234 }),
      ]);

      // A save that omits the tombstone must neither lose nor resurrect it.
      await service.saveLibraryBooks([makeBook({ hash: 'live' })]);

      const loaded = await service.loadLibraryBooks();
      const tomb = loaded.find((b) => b.hash === 'gone');
      expect(loaded).toHaveLength(2);
      expect(tomb?.deletedAt).toBe(1234);
    });

    // A desktop reader window keeps the library it loaded when it opened. Its
    // next save carried the row of a book deleted since then in the library
    // window, and the book came back (#8531).
    it('should keep a tombstone when the incoming row was last changed before the delete', async () => {
      const service = getService();
      const before = makeBook({ hash: 'a', updatedAt: 2000, progress: [10, 100] });
      await service.saveLibraryBooks([before]);
      await service.saveLibraryBooks([
        makeBook({ hash: 'a', updatedAt: 5000, deletedAt: 5000, progress: null }),
      ]);

      await service.saveLibraryBooks([before]);

      const loaded = await service.loadLibraryBooks();
      expect(loaded).toHaveLength(1);
      expect(loaded[0]!.deletedAt).toBe(5000);
      expect(loaded[0]!.progress).toBeNull();
    });

    // Every page turn stamps the row of the book being read, so a delete made
    // in another window meanwhile looks older than it.
    it('should keep a tombstone over the row of a book only read since', async () => {
      const service = getService();
      await service.saveLibraryBooks([makeBook({ hash: 'a', updatedAt: 5000, deletedAt: 5000 })]);
      const onDeleted = vi.fn();

      await service.saveLibraryBooks(
        [
          makeBook({ hash: 'a', updatedAt: 6000, progress: [10, 100] }),
          makeBook({ hash: 'b', updatedAt: 6000, progress: [20, 100] }),
        ],
        { reading: { hashes: new Set(['a', 'b']), onDeleted } },
      );

      const loaded = await service.loadLibraryBooks();
      expect(loaded.find((b) => b.hash === 'a')!.deletedAt).toBe(5000);
      expect(loaded.find((b) => b.hash === 'b')!.progress).toEqual([20, 100]);
      expect(onDeleted.mock.calls).toEqual([
        [expect.objectContaining({ hash: 'a', deletedAt: 5000 })],
      ]);
    });

    it('should un-delete when the incoming row was changed after the delete', async () => {
      const service = getService();
      await service.saveLibraryBooks([makeBook({ hash: 'a', updatedAt: 5000, deletedAt: 5000 })]);

      // A re-import stamps updatedAt after the delete.
      await service.saveLibraryBooks([makeBook({ hash: 'a', updatedAt: 6000, deletedAt: null })]);

      const loaded = await service.loadLibraryBooks();
      expect(loaded[0]!.deletedAt).toBeNull();
      expect(loaded[0]!.updatedAt).toBe(6000);
    });

    // Every window saves the whole library as it last knew it (#9642).
    describe('changes saved by another window', () => {
      const HOUR = 3_600_000;
      const opened = Date.now() - 10 * HOUR;
      const loaded = (hash: string, over: Partial<Book> = {}) =>
        makeBook({ hash, updatedAt: opened, ...over });

      it('should keep them for a book this window has not changed', async () => {
        const service = getService();
        const [read, other] = [loaded('read'), loaded('other')];
        const finishedAt = opened + HOUR;
        const finished: Book = {
          ...other,
          readingStatus: 'finished',
          readingStatusUpdatedAt: finishedAt,
          uploadedAt: finishedAt,
          updatedAt: finishedAt,
        };
        await service.saveLibraryBooks([read, finished]);

        const progress: [number, number] = [5, 10];
        await service.saveLibraryBooks([
          { ...read, progress, updatedAt: opened + 2 * HOUR },
          other,
        ]);

        const [first, second] = await service.loadLibraryBooks();
        expect(first).toMatchObject({ hash: 'read', progress });
        expect(second).toMatchObject({
          readingStatus: 'finished',
          readingStatusUpdatedAt: finishedAt,
          uploadedAt: finishedAt,
          updatedAt: finishedAt,
        });
      });

      it('should keep them for a book this window has changed since', async () => {
        const service = getService();
        const book = loaded('shared');
        const [at, progress] = [opened + HOUR, [5, 10] as [number, number]];
        const edited = { groupId: 'g1', groupName: 'Shelf', groupUpdatedAt: at, updatedAt: at };
        const status = { readingStatus: 'finished', readingStatusUpdatedAt: at } as const;
        await service.saveLibraryBooks([{ ...book, ...edited, ...status }]);

        await service.saveLibraryBooks([{ ...book, progress, updatedAt: at + HOUR }]);

        const [saved] = await service.loadLibraryBooks();
        expect(saved).toMatchObject({ ...edited, ...status, progress, updatedAt: at + HOUR });
      });

      // Neither is a change to the book: they stamp no time.
      it('should save a removed download and a cloud copy of a book read elsewhere since', async () => {
        const service = getService();
        const book = loaded('removed', { downloadedAt: opened, absDownloadedAt: opened });
        const read = { progress: [5, 10] as [number, number], updatedAt: opened + HOUR };
        await service.saveLibraryBooks([{ ...book, ...read }]);

        const marks = { downloadedAt: null, absDownloadedAt: null, uploadedAt: opened + 2 * HOUR };
        await service.saveLibraryBooks([{ ...book, ...marks }]);

        const [saved] = await service.loadLibraryBooks();
        expect(saved).toMatchObject({ ...read, ...marks });
      });

      it('should still save a status set after one dated in the future', async () => {
        const service = getService();
        const [ahead, now] = [Date.now() + HOUR, Date.now()];
        const book = loaded('wrong-status-clock', { updatedAt: ahead });
        await service.saveLibraryBooks([
          { ...book, readingStatus: 'finished', readingStatusUpdatedAt: ahead },
        ]);

        const unread = { readingStatus: 'unread', readingStatusUpdatedAt: now } as const;
        await service.saveLibraryBooks([{ ...book, ...unread, updatedAt: now }]);

        expect((await service.loadLibraryBooks())[0]).toMatchObject(unread);
      });

      it('should keep them all in a save that only records reading another book', async () => {
        const service = getService();
        const [read, other] = [loaded('read'), loaded('other')];
        // A download stamps no time of its own.
        await service.saveLibraryBooks([read, { ...other, downloadedAt: opened + HOUR }]);

        const progress: [number, number] = [5, 10];
        await service.saveLibraryBooks(
          [{ ...read, progress, updatedAt: opened + 2 * HOUR }, other],
          { reading: { hashes: new Set(['read']), onDeleted: vi.fn() } },
        );

        const [first, second] = await service.loadLibraryBooks();
        expect(first!.progress).toEqual(progress);
        expect(second!.downloadedAt).toBe(opened + HOUR);
      });

      // A restore has put the cover of the backup in place already.
      it('should let a restored backup overwrite them', async () => {
        const service = getService();
        const book = loaded('restored', { coverHash: 'backup', coverUpdatedAt: opened });
        await service.saveLibraryBooks([
          { ...book, coverHash: 'newer', coverUpdatedAt: opened + HOUR },
        ]);

        await service.saveLibraryBooks([{ ...book, updatedAt: opened + 2 * HOUR }], {
          overwrite: true,
        });

        expect((await service.loadLibraryBooks())[0]!.coverHash).toBe('backup');
      });

      it('should still save a change to a book dated in the future', async () => {
        const service = getService();
        const book = loaded('wrong-clock', { updatedAt: Date.now() + HOUR, progress: [1, 10] });
        await service.saveLibraryBooks([book]);

        const progress: [number, number] = [5, 10];
        await service.saveLibraryBooks([{ ...book, progress, updatedAt: Date.now() }]);

        expect((await service.loadLibraryBooks())[0]!.progress).toEqual(progress);
      });
    });

    it('should let the incoming row win on a hash conflict (modify in place)', async () => {
      const service = getService();
      await service.saveLibraryBooks([makeBook({ hash: 'a', title: 'old' })]);
      await service.saveLibraryBooks([makeBook({ hash: 'a', title: 'new' })]);

      const loaded = await service.loadLibraryBooks();
      expect(loaded).toHaveLength(1);
      expect(loaded[0]!.title).toBe('new');
    });
  });
}
