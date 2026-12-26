import { FileSystem, SaveLibraryBooksOptions } from '@/types/system';
import { Book } from '@/types/book';
import { getLibraryFilename } from '@/utils/book';
import { safeLoadJSON, safeSaveJSON } from './persistence';
import { isRemoteBookRowNewer, mergeBookMetadata } from './sync/file/merge';

export async function loadLibraryBooks(
  fs: FileSystem,
  getCoverImageUrl?: (book: Book) => string,
): Promise<Book[]> {
  const libraryFilename = getLibraryFilename();

  if (!(await fs.exists('', 'Books'))) {
    await fs.createDir('', 'Books', true);
  }

  const books = await safeLoadJSON<Book[]>(fs, libraryFilename, 'Books', []);

  for (const book of books) {
    book.coverImageUrl = getCoverImageUrl?.(book);
    book.updatedAt ??= book.lastUpdated || Date.now();
  }

  return books;
}

/**
 * `row` with whatever changed later in `other`. Every window and tab saves the
 * whole library as it last knew it, so its rows can be older than those on
 * disk: what another one changed since then stays (#9642).
 */
const mergeRows = (row: Book, other: Book): Book => {
  const later = { ...other };
  for (const clock of [
    'updatedAt',
    'readingStatusUpdatedAt',
    'metadataUpdatedAt',
    'groupUpdatedAt',
    'coverUpdatedAt',
  ] as const) {
    // A time in the future is a wrong clock, not a newer change.
    if ((later[clock] ?? 0) > Date.now()) later[clock] = 0;
  }
  if (!isRemoteBookRowNewer(row, later)) return row;
  const merged = mergeBookMetadata(row, later);
  // An upload stamps the row. A cloud copy found by file sync doesn't.
  if (later.updatedAt > row.updatedAt) merged.uploadedAt = later.uploadedAt ?? row.uploadedAt;
  return merged;
};

export async function saveLibraryBooks(
  fs: FileSystem,
  books: Book[],
  options?: SaveLibraryBooksOptions,
): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const incoming = books.map(({ coverImageUrl, ...rest }) => rest);

  if (options?.replace) {
    await safeSaveJSON(fs, getLibraryFilename(), 'Books', incoming);
    return;
  }

  // Merge-floor: treat the on-disk library as a floor. A routine save may add
  // new books or modify existing rows (including setting `deletedAt`
  // tombstones), but it must never silently drop a book that exists on disk.
  // This stops a stale or partially-loaded in-memory library (e.g. the
  // cold-start "Open with" race) from wiping library.json. Deliberate removals
  // must go through `{ replace: true }`.
  // A tombstone on disk also survives a row last changed before the delete:
  // a desktop reader window saves the library it loaded when it opened, and
  // that copy undid deletes made in the library window since (#8531). An
  // un-delete (re-import, upload, restore) stamps `updatedAt` after it. So does
  // reading the book, which is no un-delete: `options.reading` names those.
  const existing = await safeLoadJSON<Book[]>(fs, getLibraryFilename(), 'Books', []);
  const merged = new Map<string, Book>();
  for (const book of existing) merged.set(book.hash, book);
  for (const book of incoming) {
    const onDisk = merged.get(book.hash);
    if (onDisk?.deletedAt && !book.deletedAt) {
      if (options?.reading?.hashes.has(book.hash)) {
        options.reading.onDeleted(onDisk);
        continue;
      }
      if (book.updatedAt < onDisk.deletedAt) continue;
    }
    if (!onDisk || onDisk.deletedAt || book.deletedAt || options?.overwrite) {
      merged.set(book.hash, book);
    } else if (options?.reading && !options.reading.hashes.has(book.hash)) {
      merged.set(book.hash, mergeRows(onDisk, book));
    } else {
      merged.set(book.hash, mergeRows(book, onDisk));
    }
  }
  await safeSaveJSON(fs, getLibraryFilename(), 'Books', Array.from(merged.values()));
}
