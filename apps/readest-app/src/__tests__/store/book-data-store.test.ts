// @vitest-environment node
import { describe, test, expect, beforeEach, vi } from 'vitest';

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => false,
}));

vi.mock('@/utils/md5', () => ({
  md5Fingerprint: (value: string) => `md5_${value}`,
}));

import { useBookDataStore, flushPendingLibrarySave } from '@/store/bookDataStore';
import type { BookData } from '@/store/bookDataStore';
import type { BookConfig, BookNote, Book } from '@/types/book';
import { useLibraryStore } from '@/store/libraryStore';
import type { EnvConfigType } from '@/services/environment';
import type { AppService } from '@/types/system';
import type { SystemSettings } from '@/types/settings';

function makeEnvConfig(appService: Partial<AppService>): EnvConfigType {
  return {
    getAppService: vi.fn().mockResolvedValue(appService as AppService),
  };
}

const FAKE_SETTINGS = {} as unknown as SystemSettings;

function makeBookData(id: string, config?: Partial<BookConfig>): BookData {
  return {
    id,
    book: null,
    file: null,
    config: {
      updatedAt: 1000,
      ...config,
    },
    bookDoc: null,
    isFixedLayout: false,
  };
}

function makeBookNote(overrides: Partial<BookNote> = {}): BookNote {
  return {
    id: 'note1',
    type: 'annotation',
    cfi: 'epubcfi(/2/4)',
    note: 'Test note',
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

describe('bookDataStore', () => {
  beforeEach(() => {
    useBookDataStore.setState({ booksData: {} });
  });

  describe('getBookData', () => {
    test('returns null for a missing book', () => {
      expect(useBookDataStore.getState().getBookData('nonexistent')).toBeNull();
    });

    test('returns data for an existing book', () => {
      const data = makeBookData('book1');
      useBookDataStore.setState({ booksData: { book1: data } });

      const result = useBookDataStore.getState().getBookData('book1');
      expect(result).not.toBeNull();
      expect(result!.id).toBe('book1');
    });

    test('extracts id from "id-suffix" key format', () => {
      const data = makeBookData('abc123');
      useBookDataStore.setState({ booksData: { abc123: data } });

      const result = useBookDataStore.getState().getBookData('abc123-view0');
      expect(result).not.toBeNull();
      expect(result!.id).toBe('abc123');
    });

    test('handles key with multiple hyphens by using first segment', () => {
      const data = makeBookData('hash42');
      useBookDataStore.setState({ booksData: { hash42: data } });

      const result = useBookDataStore.getState().getBookData('hash42-view0-extra');
      expect(result).not.toBeNull();
      expect(result!.id).toBe('hash42');
    });
  });

  describe('clearBookData', () => {
    test('removes the book data entry', () => {
      const data = makeBookData('book1');
      useBookDataStore.setState({ booksData: { book1: data } });

      useBookDataStore.getState().clearBookData('book1');
      expect(useBookDataStore.getState().getBookData('book1')).toBeNull();
    });

    test('extracts id from "id-suffix" key before clearing', () => {
      const data = makeBookData('book1');
      useBookDataStore.setState({ booksData: { book1: data } });

      useBookDataStore.getState().clearBookData('book1-view0');
      expect(useBookDataStore.getState().getBookData('book1')).toBeNull();
    });

    test('does not affect other book data entries', () => {
      const data1 = makeBookData('book1');
      const data2 = makeBookData('book2');
      useBookDataStore.setState({ booksData: { book1: data1, book2: data2 } });

      useBookDataStore.getState().clearBookData('book1');
      expect(useBookDataStore.getState().getBookData('book1')).toBeNull();
      expect(useBookDataStore.getState().getBookData('book2')).not.toBeNull();
    });

    test('is a no-op when the id does not exist', () => {
      const data = makeBookData('book1');
      useBookDataStore.setState({ booksData: { book1: data } });

      useBookDataStore.getState().clearBookData('nonexistent');
      expect(useBookDataStore.getState().getBookData('book1')).not.toBeNull();
    });
  });

  describe('getConfig', () => {
    test('returns null when key is null', () => {
      expect(useBookDataStore.getState().getConfig(null)).toBeNull();
    });

    test('returns null when book data does not exist', () => {
      expect(useBookDataStore.getState().getConfig('nonexistent')).toBeNull();
    });

    test('returns the config for an existing book', () => {
      const data = makeBookData('book1', { location: 'epubcfi(/2/4)' });
      useBookDataStore.setState({ booksData: { book1: data } });

      const config = useBookDataStore.getState().getConfig('book1');
      expect(config).not.toBeNull();
      expect(config!.location).toBe('epubcfi(/2/4)');
    });

    test('extracts id from "id-suffix" key format', () => {
      const data = makeBookData('book1', { location: 'loc1' });
      useBookDataStore.setState({ booksData: { book1: data } });

      const config = useBookDataStore.getState().getConfig('book1-view0');
      expect(config).not.toBeNull();
      expect(config!.location).toBe('loc1');
    });

    test('returns null when book exists but has no config', () => {
      const data: BookData = {
        id: 'book1',
        book: null,
        file: null,
        config: null,
        bookDoc: null,
        isFixedLayout: false,
      };
      useBookDataStore.setState({ booksData: { book1: data } });

      expect(useBookDataStore.getState().getConfig('book1')).toBeNull();
    });
  });

  describe('setConfig', () => {
    test('updates partial config on an existing book', () => {
      const data = makeBookData('book1', { location: 'old-loc' });
      useBookDataStore.setState({ booksData: { book1: data } });

      useBookDataStore.getState().setConfig('book1', { location: 'new-loc' });

      const config = useBookDataStore.getState().getConfig('book1');
      expect(config!.location).toBe('new-loc');
    });

    test('preserves existing config fields when updating', () => {
      const data = makeBookData('book1', {
        location: 'loc1',
        progress: [5, 100],
      });
      useBookDataStore.setState({ booksData: { book1: data } });

      useBookDataStore.getState().setConfig('book1', { location: 'new-loc' });

      const config = useBookDataStore.getState().getConfig('book1');
      expect(config!.location).toBe('new-loc');
      expect(config!.progress).toEqual([5, 100]);
    });

    test('extracts id from "id-suffix" key format', () => {
      const data = makeBookData('book1', { location: 'old-loc' });
      useBookDataStore.setState({ booksData: { book1: data } });

      useBookDataStore.getState().setConfig('book1-view0', { location: 'new-loc' });

      const config = useBookDataStore.getState().getConfig('book1');
      expect(config!.location).toBe('new-loc');
    });

    test('does nothing and warns when book data does not exist', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      useBookDataStore.getState().setConfig('nonexistent', { location: 'loc' });
      expect(useBookDataStore.getState().getConfig('nonexistent')).toBeNull();

      warnSpy.mockRestore();
    });

    // A note with no cfi has no location and can never be rendered or navigated
    // to, but `CFI.compare` dereferences its arguments — so a null/undefined cfi
    // reaching a sort comparator or findNearestCfi throws during render and drops
    // the whole app to the error boundary. File sync, backup restore and the
    // Foliate importer all parse untrusted JSON straight into booknotes, so the
    // store is the choke point that keeps them out of live state.
    test('discards booknotes without a usable cfi', () => {
      const data = makeBookData('book1', { booknotes: [] });
      useBookDataStore.setState({ booksData: { book1: data } });

      useBookDataStore.getState().setConfig('book1', {
        booknotes: [
          makeBookNote({ id: 'good', cfi: 'epubcfi(/2/4)' }),
          makeBookNote({ id: 'null-cfi', cfi: null as unknown as string }),
          makeBookNote({ id: 'undef-cfi', cfi: undefined as unknown as string }),
          makeBookNote({ id: 'empty-cfi', cfi: '' }),
        ],
      });

      const booknotes = useBookDataStore.getState().getConfig('book1')!.booknotes!;
      expect(booknotes.map((n) => n.id)).toEqual(['good']);
    });

    test('leaves booknotes untouched when the update does not carry them', () => {
      const notes = [makeBookNote({ id: 'good', cfi: 'epubcfi(/2/4)' })];
      const data = makeBookData('book1', { booknotes: notes });
      useBookDataStore.setState({ booksData: { book1: data } });

      useBookDataStore.getState().setConfig('book1', { location: 'loc' });

      expect(useBookDataStore.getState().getConfig('book1')!.booknotes).toBe(notes);
    });
  });

  describe('updateBooknotes', () => {
    test('discards booknotes without a usable cfi', () => {
      const data = makeBookData('book1', { booknotes: [] });
      useBookDataStore.setState({ booksData: { book1: data } });

      useBookDataStore
        .getState()
        .updateBooknotes('book1', [
          makeBookNote({ id: 'good', cfi: 'epubcfi(/2/4)' }),
          makeBookNote({ id: 'null-cfi', cfi: null as unknown as string }),
          makeBookNote({ id: 'empty-cfi', cfi: '' }),
        ]);

      const booknotes = useBookDataStore.getState().getConfig('book1')!.booknotes!;
      expect(booknotes.map((n) => n.id)).toEqual(['good']);
    });

    test('deduplicates booknotes by id-type-cfi', () => {
      const data = makeBookData('book1', { booknotes: [] });
      useBookDataStore.setState({ booksData: { book1: data } });

      const notes: BookNote[] = [
        makeBookNote({ id: 'n1', type: 'annotation', cfi: 'cfi1', note: 'first' }),
        makeBookNote({ id: 'n1', type: 'annotation', cfi: 'cfi1', note: 'duplicate' }),
        makeBookNote({ id: 'n2', type: 'bookmark', cfi: 'cfi2', note: 'second' }),
      ];

      useBookDataStore.getState().updateBooknotes('book1', notes);

      const config = useBookDataStore.getState().getConfig('book1');
      expect(config!.booknotes).toHaveLength(2);
    });

    test('keeps the last duplicate when deduplicating', () => {
      const data = makeBookData('book1', { booknotes: [] });
      useBookDataStore.setState({ booksData: { book1: data } });

      const notes: BookNote[] = [
        makeBookNote({ id: 'n1', type: 'annotation', cfi: 'cfi1', note: 'first' }),
        makeBookNote({ id: 'n1', type: 'annotation', cfi: 'cfi1', note: 'last' }),
      ];

      useBookDataStore.getState().updateBooknotes('book1', notes);

      const config = useBookDataStore.getState().getConfig('book1');
      expect(config!.booknotes![0]!.note).toBe('last');
    });

    test('returns the updated config', () => {
      const data = makeBookData('book1');
      useBookDataStore.setState({ booksData: { book1: data } });

      const notes = [makeBookNote()];
      const result = useBookDataStore.getState().updateBooknotes('book1', notes);
      expect(result).toBeDefined();
      expect(result!.booknotes).toHaveLength(1);
    });

    test('returns undefined when book does not exist', () => {
      const result = useBookDataStore.getState().updateBooknotes('nonexistent', [makeBookNote()]);
      expect(result).toBeUndefined();
    });

    test('extracts id from "id-suffix" key format', () => {
      const data = makeBookData('book1', { booknotes: [] });
      useBookDataStore.setState({ booksData: { book1: data } });

      const notes = [makeBookNote({ id: 'n1' })];
      useBookDataStore.getState().updateBooknotes('book1-view0', notes);

      const config = useBookDataStore.getState().getConfig('book1');
      expect(config!.booknotes).toHaveLength(1);
    });

    test('treats different type or cfi as unique even with same id', () => {
      const data = makeBookData('book1', { booknotes: [] });
      useBookDataStore.setState({ booksData: { book1: data } });

      const notes: BookNote[] = [
        makeBookNote({ id: 'n1', type: 'annotation', cfi: 'cfi1' }),
        makeBookNote({ id: 'n1', type: 'bookmark', cfi: 'cfi1' }),
        makeBookNote({ id: 'n1', type: 'annotation', cfi: 'cfi2' }),
      ];

      useBookDataStore.getState().updateBooknotes('book1', notes);

      const config = useBookDataStore.getState().getConfig('book1');
      expect(config!.booknotes).toHaveLength(3);
    });
  });

  describe('saveConfig', () => {
    function makeLibraryBook(overrides: Partial<Book> = {}): Book {
      return {
        hash: 'h1',
        format: 'EPUB',
        title: 'Book',
        author: 'Author',
        createdAt: 1000,
        updatedAt: 1000,
        ...overrides,
      };
    }

    test('creates a new library array reference (Zustand change-detection)', async () => {
      const saveBookConfig = vi.fn().mockResolvedValue(undefined);
      const saveLibraryBooks = vi.fn().mockResolvedValue(undefined);
      const envConfig = makeEnvConfig({ saveBookConfig, saveLibraryBooks });

      const book = makeLibraryBook({ hash: 'h1' });
      useLibraryStore.getState().setLibrary([book]);
      const before = useLibraryStore.getState().library;

      const data = makeBookData('h1', { progress: [10, 100] });
      useBookDataStore.setState({ booksData: { h1: data } });

      await useBookDataStore.getState().saveConfig(envConfig, 'h1', data.config!, FAKE_SETTINGS);

      const after = useLibraryStore.getState().library;
      expect(after).not.toBe(before);
    });

    test('moves the saved book to the front of the library', async () => {
      const saveBookConfig = vi.fn().mockResolvedValue(undefined);
      const saveLibraryBooks = vi.fn().mockResolvedValue(undefined);
      const envConfig = makeEnvConfig({ saveBookConfig, saveLibraryBooks });

      useLibraryStore
        .getState()
        .setLibrary([
          makeLibraryBook({ hash: 'a' }),
          makeLibraryBook({ hash: 'b' }),
          makeLibraryBook({ hash: 'c' }),
        ]);

      const data = makeBookData('c', { progress: [5, 100] });
      useBookDataStore.setState({ booksData: { c: data } });

      await useBookDataStore.getState().saveConfig(envConfig, 'c', data.config!, FAKE_SETTINGS);

      const library = useLibraryStore.getState().library;
      expect(library.map((b) => b.hash)).toEqual(['c', 'a', 'b']);
      // hashIndex should be rebuilt to match the new order
      expect(useLibraryStore.getState().hashIndex.get('c')).toBe(0);
      expect(useLibraryStore.getState().hashIndex.get('a')).toBe(1);
      expect(useLibraryStore.getState().hashIndex.get('b')).toBe(2);
    });

    test('updates visibleLibrary to match the new library order', async () => {
      const saveBookConfig = vi.fn().mockResolvedValue(undefined);
      const saveLibraryBooks = vi.fn().mockResolvedValue(undefined);
      const envConfig = makeEnvConfig({ saveBookConfig, saveLibraryBooks });

      useLibraryStore
        .getState()
        .setLibrary([
          makeLibraryBook({ hash: 'a' }),
          makeLibraryBook({ hash: 'b', deletedAt: 999 }),
          makeLibraryBook({ hash: 'c' }),
        ]);

      const data = makeBookData('c', { progress: [5, 100] });
      useBookDataStore.setState({ booksData: { c: data } });

      await useBookDataStore.getState().saveConfig(envConfig, 'c', data.config!, FAKE_SETTINGS);

      const visible = useLibraryStore.getState().getVisibleLibrary();
      expect(visible.map((b) => b.hash)).toEqual(['c', 'a']);
    });

    test('persists progress and writes the library', async () => {
      const saveBookConfig = vi.fn().mockResolvedValue(undefined);
      const saveLibraryBooks = vi.fn().mockResolvedValue(undefined);
      const envConfig = makeEnvConfig({ saveBookConfig, saveLibraryBooks });

      useLibraryStore.getState().setLibrary([makeLibraryBook({ hash: 'h1' })]);

      const data = makeBookData('h1', { progress: [42, 100] });
      useBookDataStore.setState({ booksData: { h1: data } });

      await useBookDataStore.getState().saveConfig(envConfig, 'h1', data.config!, FAKE_SETTINGS);

      const stored = useLibraryStore.getState().getBookByHash('h1');
      expect(stored?.progress).toEqual([42, 100]);
      // Per-book config still writes eagerly — it's small and the source
      // of truth for reconstructing the shelf on next launch.
      expect(saveBookConfig).toHaveBeenCalledOnce();
      // Library JSON write is throttled (see scheduleLibrarySave in
      // bookDataStore) so a burst of saveConfig calls during reading
      // doesn't fire IPC on every page turn. Force-flush here to
      // observe the write actually happens.
      expect(saveLibraryBooks).not.toHaveBeenCalled();
      await flushPendingLibrarySave();
      expect(saveLibraryBooks).toHaveBeenCalledOnce();
    });

    // Deleted in another window or tab while it was open here: going to the
    // library from this reader would show it again, and save it back.
    test('lets go of a book the library save finds deleted', async () => {
      const saveBookConfig = vi.fn().mockResolvedValue(undefined);
      const saveLibraryBooks: AppService['saveLibraryBooks'] = vi.fn(async (_books, options) => {
        if (options?.reading?.hashes.has('h1')) {
          options.reading.onDeleted(makeLibraryBook({ hash: 'h1', deletedAt: 5000 }));
        }
      });
      const envConfig = makeEnvConfig({ saveBookConfig, saveLibraryBooks });
      useLibraryStore
        .getState()
        .setLibrary([makeLibraryBook({ hash: 'h1' }), makeLibraryBook({ hash: 'h2' })]);
      const data = makeBookData('h1', { progress: [42, 100] });
      useBookDataStore.setState({ booksData: { h1: data } });

      await useBookDataStore.getState().saveConfig(envConfig, 'h1', data.config!, FAKE_SETTINGS);
      await flushPendingLibrarySave();

      expect(useLibraryStore.getState().library.map((b) => b.hash)).toEqual(['h2']);
      // Only the books read since the last save are marked as read.
      await useBookDataStore.getState().saveConfig(envConfig, 'h2', data.config!, FAKE_SETTINGS);
      await flushPendingLibrarySave();
      const options = vi.mocked(saveLibraryBooks).mock.calls[1]![1];
      expect([...options!.reading!.hashes]).toEqual(['h2']);
    });

    // Importing the book again picks up the config a delete kept. Purging clears
    // the progress of the row, and removes the config.
    test.each([
      ['still saves what is read or marked in a book deleted elsewhere', [1, 100], 1],
      ['writes nothing back for a book purged elsewhere', null, 0],
    ] as const)('%s', async (_name, progress, saves) => {
      const saveBookConfig = vi.fn().mockResolvedValue(undefined);
      const saveLibraryBooks: AppService['saveLibraryBooks'] = vi.fn(async (_books, options) => {
        options?.reading?.onDeleted({
          ...makeLibraryBook({ hash: 'h1', deletedAt: 5000 }),
          progress: progress as Book['progress'],
        });
      });
      const envConfig = makeEnvConfig({ saveBookConfig, saveLibraryBooks });
      useLibraryStore.getState().setLibrary([makeLibraryBook({ hash: 'h1' })]);
      const { saveConfig } = useBookDataStore.getState();
      await saveConfig(envConfig, 'h1', makeBookData('h1').config!, FAKE_SETTINGS);
      await flushPendingLibrarySave();
      saveBookConfig.mockClear();

      const booknotes = [makeBookNote()];
      useBookDataStore.setState({ booksData: { h1: makeBookData('h1') } });
      await saveConfig(envConfig, 'h1', { updatedAt: 1000, booknotes }, FAKE_SETTINGS);
      await flushPendingLibrarySave();

      expect(
        saveBookConfig.mock.calls.map(([book, config]) => [book.hash, config.booknotes]),
      ).toEqual(Array(saves).fill(['h1', booknotes]));
      // Progress sync sends the stamp of the config in the store.
      const { updatedAt } = useBookDataStore.getState().getConfig('h1')!;
      expect(updatedAt).toBe(saveBookConfig.mock.calls[0]?.[1].updatedAt ?? 1000);
      expect(useLibraryStore.getState().library).toEqual([]);
      expect(saveLibraryBooks).toHaveBeenCalledOnce();
    });

    test('marks a book as read for every save that can hold its new row', async () => {
      let configSaved = () => {};
      const saveBookConfig = vi
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockReturnValueOnce(new Promise<void>((resolve) => (configSaved = resolve)));
      const saveLibraryBooks = vi.fn().mockResolvedValue(undefined);
      const envConfig = makeEnvConfig({ saveBookConfig, saveLibraryBooks });
      useLibraryStore
        .getState()
        .setLibrary([makeLibraryBook({ hash: 'h1' }), makeLibraryBook({ hash: 'h2' })]);
      const { saveConfig } = useBookDataStore.getState();
      const config = makeBookData('h1').config!;

      await saveConfig(envConfig, 'h2', config, FAKE_SETTINGS);
      const reading = saveConfig(envConfig, 'h1', config, FAKE_SETTINGS);
      await vi.waitFor(() => expect(saveBookConfig).toHaveBeenCalledTimes(2));
      // The save h2 scheduled runs while the config of h1 is still being written.
      await flushPendingLibrarySave();
      configSaved();
      await reading;

      const [books, options] = saveLibraryBooks.mock.calls[0]!;
      expect(books[0].hash).toBe('h1');
      expect([...options.reading.hashes]).toEqual(['h2', 'h1']);
      // A delete can reach the disk between that save and the one h1 schedules.
      await flushPendingLibrarySave();
      expect([...saveLibraryBooks.mock.calls[1]![1].reading.hashes]).toEqual(['h1']);
    });

    test('does nothing for unknown book hash', async () => {
      const saveBookConfig = vi.fn().mockResolvedValue(undefined);
      const saveLibraryBooks = vi.fn().mockResolvedValue(undefined);
      const envConfig = makeEnvConfig({ saveBookConfig, saveLibraryBooks });

      useLibraryStore.getState().setLibrary([makeLibraryBook({ hash: 'h1' })]);

      const data = makeBookData('nonexistent', { progress: [1, 100] });
      useBookDataStore.setState({ booksData: { nonexistent: data } });

      await useBookDataStore
        .getState()
        .saveConfig(envConfig, 'nonexistent', data.config!, FAKE_SETTINGS);

      expect(saveBookConfig).not.toHaveBeenCalled();
      expect(saveLibraryBooks).not.toHaveBeenCalled();
    });

    test('refreshes config.updatedAt in the store with a fresh reference', async () => {
      const saveBookConfig = vi.fn().mockResolvedValue(undefined);
      const saveLibraryBooks = vi.fn().mockResolvedValue(undefined);
      const envConfig = makeEnvConfig({ saveBookConfig, saveLibraryBooks });

      useLibraryStore.getState().setLibrary([makeLibraryBook({ hash: 'h1' })]);

      const data = makeBookData('h1', { progress: [42, 100] });
      useBookDataStore.setState({ booksData: { h1: data } });
      const before = useBookDataStore.getState().getConfig('h1');

      await useBookDataStore.getState().saveConfig(envConfig, 'h1', data.config!, FAKE_SETTINGS);

      const after = useBookDataStore.getState().getConfig('h1');
      // New reference so Zustand change-detection fires for selector subscribers.
      expect(after).not.toBe(before);
      expect(after!.updatedAt).toBeGreaterThan(1000);
    });

    test('refreshes the store config even when the caller passes a separate object', async () => {
      const saveBookConfig = vi.fn().mockResolvedValue(undefined);
      const saveLibraryBooks = vi.fn().mockResolvedValue(undefined);
      const envConfig = makeEnvConfig({ saveBookConfig, saveLibraryBooks });

      useLibraryStore.getState().setLibrary([makeLibraryBook({ hash: 'h1' })]);

      const data = makeBookData('h1', { progress: [42, 100] });
      useBookDataStore.setState({ booksData: { h1: data } });

      // Caller passes a freshly-built config, not the shared store object.
      const detachedConfig: BookConfig = { ...data.config! };
      await useBookDataStore.getState().saveConfig(envConfig, 'h1', detachedConfig, FAKE_SETTINGS);

      expect(useBookDataStore.getState().getConfig('h1')!.updatedAt).toBeGreaterThan(1000);
    });

    test('does not mutate the caller-provided config object', async () => {
      const saveBookConfig = vi.fn().mockResolvedValue(undefined);
      const saveLibraryBooks = vi.fn().mockResolvedValue(undefined);
      const envConfig = makeEnvConfig({ saveBookConfig, saveLibraryBooks });

      useLibraryStore.getState().setLibrary([makeLibraryBook({ hash: 'h1' })]);

      const data = makeBookData('h1', { progress: [42, 100] });
      useBookDataStore.setState({ booksData: { h1: data } });

      const detachedConfig: BookConfig = { ...data.config!, updatedAt: 1000 };
      await useBookDataStore.getState().saveConfig(envConfig, 'h1', detachedConfig, FAKE_SETTINGS);

      expect(detachedConfig.updatedAt).toBe(1000);
    });

    test('persists a config carrying the refreshed updatedAt', async () => {
      const saveBookConfig = vi.fn().mockResolvedValue(undefined);
      const saveLibraryBooks = vi.fn().mockResolvedValue(undefined);
      const envConfig = makeEnvConfig({ saveBookConfig, saveLibraryBooks });

      useLibraryStore.getState().setLibrary([makeLibraryBook({ hash: 'h1' })]);

      const data = makeBookData('h1', { progress: [42, 100] });
      useBookDataStore.setState({ booksData: { h1: data } });

      await useBookDataStore.getState().saveConfig(envConfig, 'h1', data.config!, FAKE_SETTINGS);

      const persistedConfig = saveBookConfig.mock.calls[0]![1] as BookConfig;
      expect(persistedConfig.updatedAt).toBeGreaterThan(1000);
    });

    test('preserves newer saved booknotes when a stale close-book snapshot runs later in the queue', async () => {
      let releaseFirst!: () => void;
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      const saveBookConfig = vi
        .fn()
        .mockImplementationOnce(async () => {
          await firstGate;
        })
        .mockResolvedValue(undefined);
      const saveLibraryBooks = vi.fn().mockResolvedValue(undefined);
      const envConfig = makeEnvConfig({ saveBookConfig, saveLibraryBooks });

      useLibraryStore.getState().setLibrary([makeLibraryBook({ hash: 'h1' })]);

      const data = makeBookData('h1', { progress: [42, 100] });
      useBookDataStore.setState({ booksData: { h1: data } });

      const pulledNote = {
        id: 'pulled-1',
        type: 'annotation' as const,
        cfi: 'epubcfi(/6/4!/4/2/1:0)',
        text: 'Pulled highlight',
        note: '',
        createdAt: 2000,
        updatedAt: 2000,
      };
      const mergeConfig: BookConfig = {
        ...data.config!,
        booknotes: [pulledNote],
        updatedAt: 2000,
      };
      const staleCloseSnapshot: BookConfig = {
        ...data.config!,
        location: 'epubcfi(/6/8!/4/2/1:0)',
        booknotes: [],
        updatedAt: 1000,
      };

      const mergeSave = useBookDataStore
        .getState()
        .saveConfig(envConfig, 'h1', mergeConfig, FAKE_SETTINGS);
      const closeSave = useBookDataStore
        .getState()
        .saveConfig(envConfig, 'h1', staleCloseSnapshot, FAKE_SETTINGS);

      releaseFirst();
      await Promise.all([mergeSave, closeSave]);

      expect(saveBookConfig).toHaveBeenCalledTimes(2);
      const closePersisted = saveBookConfig.mock.calls[1]![1] as BookConfig;
      expect(closePersisted.location).toBe('epubcfi(/6/8!/4/2/1:0)');
      expect(closePersisted.booknotes).toEqual([pulledNote]);
    });

    test('does not revert a queued notes merge when an earlier ordinary save advances updatedAt', async () => {
      let releasePageSave!: () => void;
      const pageGate = new Promise<void>((resolve) => {
        releasePageSave = resolve;
      });
      const saveBookConfig = vi
        .fn()
        .mockImplementationOnce(async () => {
          await pageGate;
        })
        .mockResolvedValue(undefined);
      const saveLibraryBooks = vi.fn().mockResolvedValue(undefined);
      const envConfig = makeEnvConfig({ saveBookConfig, saveLibraryBooks });

      useLibraryStore.getState().setLibrary([makeLibraryBook({ hash: 'h1' })]);

      const baseNote = makeBookNote({ id: 'base-1', cfi: 'epubcfi(/6/4!/4/2/1:0)' });
      const baseNotes = [baseNote];
      const data = makeBookData('h1', {
        progress: [42, 100],
        booknotes: baseNotes,
        updatedAt: 1000,
      });
      useBookDataStore.setState({ booksData: { h1: data } });

      const pulledNote = makeBookNote({
        id: 'pulled-2',
        cfi: 'epubcfi(/6/4!/4/4/1:0)',
        text: 'Pulled note',
      });
      const pageTurnConfig: BookConfig = {
        ...data.config!,
        location: 'epubcfi(/6/6!/4/2/1:0)',
      };
      const mergeConfig: BookConfig = {
        ...data.config!,
        booknotes: [baseNote, pulledNote],
        updatedAt: 1001,
      };

      const pageSave = useBookDataStore
        .getState()
        .saveConfig(envConfig, 'h1', pageTurnConfig, FAKE_SETTINGS);
      const mergeSave = useBookDataStore
        .getState()
        .saveConfig(envConfig, 'h1', mergeConfig, FAKE_SETTINGS);

      releasePageSave();
      await Promise.all([pageSave, mergeSave]);

      expect(saveBookConfig).toHaveBeenCalledTimes(2);
      const mergePersisted = saveBookConfig.mock.calls[1]![1] as BookConfig;
      expect(mergePersisted.booknotes).toEqual([baseNote, pulledNote]);
    });
  });
});
