import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { emit, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { SystemSettings } from '@/types/settings';
import { AppService } from '@/types/system';
import { Book, BookConfig, BookFormat, BookNote } from '@/types/book';
import { EnvConfigType, isTauriAppPlatform } from '@/services/environment';
import { BookDoc } from '@/libs/document';
import { recordPurge } from '@/services/deletedDownload';
import { useLibraryStore } from './libraryStore';

// Throttle library.json writes triggered by per-book saveConfig.
//
// Why: `saveConfig` ran two large fs.writeFile IPC calls *every* invocation —
// one for the per-book config.json and one for the WHOLE library.json (because
// saveLibraryBooks writes a backup + the file itself). For a user with N
// books in their shelf, that's `2 * JSON.stringify(N entries)` of work + 2
// Tauri IPC round-trips per save. With auto-save firing once per second of
// reading (useProgressAutoSave), Chrome DevTools' Bottom-Up profile shows
// `processIpcMessage` chewing ~25% of main-thread time during a reading
// session — directly responsible for the swipe jank the user is reporting
// (touchmove gets queued behind IPC processing).
//
// The library array itself is updated immutably via setLibrary on every save
// (see `setLibrary(newLibrary)` below) so in-memory state and zustand
// subscribers see the change immediately. Disk persistence can be deferred:
// progress is also stored in each book's own config.json (which we still
// write every time), so even if the app dies between throttle ticks the
// shelf will reconstruct correct progress from those per-book files on
// next launch.
//
// LIBRARY_SAVE_THROTTLE_MS=30s: long enough to collapse a swipe burst into a
// single IPC, short enough that a user who closes the book within half a
// minute still sees the shelf update without a follow-up flush. Force-flush
// happens via flushPendingLibrarySave() on hook unmount + window blur.
const LIBRARY_SAVE_THROTTLE_MS = 30_000;
let librarySaveTimeoutId: ReturnType<typeof setTimeout> | null = null;
type LibrarySaver = Pick<AppService, 'saveLibraryBooks'>;
let librarySaveAppService: LibrarySaver | null = null;
// The books read since the last save. One deleted meanwhile in another window
// or tab stays deleted, and is dropped from this one's copy of the library, so
// no later save brings it back either.
let readSinceLibrarySave = new Set<string>();
// The tombstones of those. Purging clears the progress of the row and removes
// the config; any other delete keeps the config for when the book comes back.
const deletedWhileReading = new Map<string, Book>();
const letGoOfDeletedBook = (tombstone: Book) => {
  const { library, setLibrary } = useLibraryStore.getState();
  setLibrary(library.filter((book) => book.hash !== tombstone.hash));
  // A purge stays one: a save that read the disk before it found only a delete.
  const purged = deletedWhileReading.get(tombstone.hash);
  if (purged?.progress === null && (tombstone.deletedAt ?? 0) <= purged.deletedAt!) return;
  deletedWhileReading.set(tombstone.hash, tombstone);
};
const saveLibraryAfterReading = (appService: LibrarySaver) => {
  const hashes = readSinceLibrarySave;
  readSinceLibrarySave = new Set();
  const readingBooks = useLibraryStore.getState().library.filter((book) => hashes.has(book.hash));
  return appService
    .saveLibraryBooks(readingBooks, {
      reading: { hashes, onDeleted: letGoOfDeletedBook },
      throwOnFailure: true,
    })
    .catch((err) => {
      for (const hash of hashes) readSinceLibrarySave.add(hash);
      scheduleLibrarySave(appService);
      throw err;
    });
};
const scheduleLibrarySave = (appService: LibrarySaver) => {
  librarySaveAppService = appService;
  if (librarySaveTimeoutId != null) return;
  librarySaveTimeoutId = setTimeout(() => {
    librarySaveTimeoutId = null;
    const svc = librarySaveAppService;
    if (!svc) return;
    saveLibraryAfterReading(svc).catch((err) => {
      console.warn('Throttled library save failed:', err);
    });
  }, LIBRARY_SAVE_THROTTLE_MS);
};
export const flushPendingLibrarySave = async () => {
  if (librarySaveTimeoutId == null || !librarySaveAppService) return;
  clearTimeout(librarySaveTimeoutId);
  librarySaveTimeoutId = null;
  await saveLibraryAfterReading(librarySaveAppService);
};

export interface BookData {
  /* Persistent data shared with different views of the same book */
  id: string;
  book: Book | null;
  file: File | null;
  config: BookConfig | null;
  bookDoc: BookDoc | null;
  /* Format the document parsed as; differs from book.format for streamed stubs */
  docFormat?: BookFormat;
  /* The file an EPUB opened from, for what its opens keep (AppService.getBookFileStamp) */
  fileStamp?: string | null;
  isFixedLayout: boolean;
}

interface BookDataState {
  booksData: { [id: string]: BookData };
  getConfig: (key: string | null) => BookConfig | null;
  setConfig: (key: string, partialConfig: Partial<BookConfig>) => void;
  saveConfig: (
    envConfig: EnvConfigType,
    bookKey: string,
    config: BookConfig,
    settings: SystemSettings,
  ) => Promise<void>;
  updateBooknotes: (key: string, booknotes: BookNote[]) => BookConfig | undefined;
  getBookData: (keyOrId: string) => BookData | null;
  clearBookData: (keyOrId: string) => void;
}

/**
 * Drop booknotes that carry no CFI. Such a note has no anchor in the book: it
 * can't be rendered, navigated to, or ordered against anything. Worse, it is
 * actively dangerous — `CFI.compare` dereferences both of its arguments, so a
 * null/undefined cfi reaching a sort comparator or `findNearestCfi` throws
 * during render and drops the whole app to the error boundary.
 *
 * `BookNote.cfi` is typed `string`, but that isn't enforced at runtime for data
 * we didn't create: file sync (`services/sync/file/wire.ts`), backup restore,
 * and the Foliate importer all parse foreign JSON straight into booknotes.
 * Every write to `config.booknotes` funnels through this store, so discard them
 * here rather than defending each of the many CFI comparison sites.
 */
const discardUnanchoredBooknotes = (booknotes: BookNote[]): BookNote[] =>
  booknotes.filter((booknote) => booknote.cfi);

export const useBookDataStore = create<BookDataState>((set, get) => ({
  booksData: {},
  getBookData: (keyOrId: string) => {
    const id = keyOrId.split('-')[0]!;
    return get().booksData[id] || null;
  },
  clearBookData: (keyOrId: string) => {
    const id = keyOrId.split('-')[0]!;
    set((state) => {
      const newBooksData = { ...state.booksData };
      delete newBooksData[id];
      return {
        booksData: newBooksData,
      };
    });
  },
  getConfig: (key: string | null) => {
    if (!key) return null;
    const id = key.split('-')[0]!;
    return get().booksData[id]?.config || null;
  },
  setConfig: (key: string, partialConfig: Partial<BookConfig>) => {
    set((state: BookDataState) => {
      const id = key.split('-')[0]!;
      const config = state.booksData[id]?.config;
      if (!config) {
        console.warn('No config found for book', id);
        return state;
      }
      const update = partialConfig.booknotes
        ? { ...partialConfig, booknotes: discardUnanchoredBooknotes(partialConfig.booknotes) }
        : partialConfig;
      return {
        booksData: {
          ...state.booksData,
          [id]: {
            ...state.booksData[id]!,
            config: { ...config, ...update },
          },
        },
      };
    });
  },
  saveConfig: async (
    envConfig: EnvConfigType,
    bookKey: string,
    config: BookConfig,
    settings: SystemSettings,
  ) => {
    const appService = await envConfig.getAppService();
    const { library, hashIndex, setLibrary } = useLibraryStore.getState();
    const hash = bookKey.split('-')[0]!;
    const idx = hashIndex.get(hash);
    const now = Date.now();
    if (idx === undefined) {
      const deleted = deletedWhileReading.get(hash);
      if (deleted && deleted.progress !== null) {
        get().setConfig(bookKey, { updatedAt: now });
        await appService.saveBookConfig(deleted, { ...config, updatedAt: now }, settings);
      }
      return;
    }

    // Immutably move the book to the front of the library with updated
    // progress and timestamps. We do NOT mutate the existing book object or
    // the existing library array — Zustand subscribers see fresh references
    // and the visibleLibrary cache stays in sync via setLibrary's full update.
    const original = library[idx]!;
    const updatedBook: Book = {
      ...original,
      progress: config.progress,
      updatedAt: now,
      downloadedAt: original.downloadedAt || now,
    };
    const newLibrary = [updatedBook, ...library.slice(0, idx), ...library.slice(idx + 1)];
    // Before the stamped row is in the library, where a save another open book
    // scheduled can pick it up.
    readSinceLibrarySave.add(hash);
    setLibrary(newLibrary);

    // Refresh updatedAt immutably via the store rather than mutating the
    // caller-provided object. This notifies Zustand subscribers and works
    // regardless of whether the caller passed the shared store config.
    get().setConfig(bookKey, { updatedAt: now });
    const configToSave = { ...config, updatedAt: now };
    // Per-book config: still write eagerly — it's small (one book's
    // settings + booknotes) and is the source of truth used by sync to
    // reconstruct the shelf if library.json is missing or stale.
    await appService.saveBookConfig(updatedBook, configToSave, settings);
    // Marked again: another book's save may have used the mark up meanwhile.
    readSinceLibrarySave.add(hash);
    // Library JSON write: throttled (see scheduleLibrarySave docs) so a
    // burst of saveConfig calls during reading doesn't fire IPC on every
    // page turn.
    scheduleLibrarySave(appService);
  },
  updateBooknotes: (key: string, booknotes: BookNote[]) => {
    let updatedConfig: BookConfig | undefined;
    set((state) => {
      const id = key.split('-')[0]!;
      const book = state.booksData[id];
      if (!book) return state;
      const dedupedBooknotes = Array.from(
        new Map(
          discardUnanchoredBooknotes(booknotes).map((item) => [
            `${item.id}-${item.type}-${item.cfi}`,
            item,
          ]),
        ).values(),
      );
      updatedConfig = {
        ...book.config,
        updatedAt: Date.now(),
        booknotes: dedupedBooknotes,
      };
      return {
        booksData: {
          ...state.booksData,
          [id]: {
            ...book,
            config: {
              ...book.config,
              updatedAt: Date.now(),
              booknotes: dedupedBooknotes,
            },
          },
        },
      };
    });
    return updatedConfig;
  },
}));

// Every page turn writes the book's progress and location into its config, which replaces the
// book's entry and config objects, and the auto-save after it stamps the config's updatedAt.
// Components that render from them subscribe with these hooks: each re-renders only when a field
// it returns changes.

/** A book's data without its config (see useBookConfig). */
export const useBookData = (key: string | null): Omit<BookData, 'config'> | null =>
  useBookDataStore(
    useShallow((s) => {
      const data = key ? s.getBookData(key) : null;
      if (!data) return null;
      const { config: _config, ...rest } = data;
      return rest;
    }),
  );

/** A book's config without what a page turn writes: the progress and location (useBookProgress
 * has them) and the auto-save's updatedAt. */
export const useBookConfig = (
  key: string | null,
): Omit<BookConfig, 'progress' | 'location' | 'updatedAt'> | null =>
  useBookDataStore(
    useShallow((s) => {
      const config = s.getConfig(key);
      if (!config) return null;
      const { progress: _progress, location: _location, updatedAt: _updatedAt, ...rest } = config;
      return rest;
    }),
  );

const BOOK_PURGED_EVENT = 'book-purged';

/**
 * Tells the other windows that a book's folder is gone. One that has the book
 * open would save the reading back into it, or fail to and never close. Any of
 * them would save its row back after Delete All Books empties the library.
 */
export const broadcastBookPurge = (bookHash: string) =>
  emit(BOOK_PURGED_EVENT, { bookHash, sourceLabel: getCurrentWindow().label });

// The Tauri static export also loads this module in Node, where there is no window.
if (isTauriAppPlatform() && typeof window !== 'undefined') {
  listen<{ bookHash: string; sourceLabel: string }>(BOOK_PURGED_EVENT, ({ payload }) => {
    const { bookHash, sourceLabel } = payload;
    // The window that purged the book still has its tombstone to save.
    if (sourceLabel === getCurrentWindow().label) return;
    recordPurge(bookHash);
    const { getBookByHash } = useLibraryStore.getState();
    const book = getBookByHash(bookHash) ?? deletedWhileReading.get(bookHash);
    if (book) letGoOfDeletedBook({ ...book, progress: null, deletedAt: Date.now() });
  }).catch((err) => console.warn('Failed to listen for purged books', err));
}
