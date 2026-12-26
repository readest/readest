import { FileSystem, SaveLibraryBooksOptions } from '@/types/system';
import { Book } from '@/types/book';
import { getLibraryFilename } from '@/utils/book';
import { safeLoadJSON, safeSaveJSON } from './persistence';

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
 * Preserve field-level edits on disk (`readingStatus`, metadata/tags, cover,
 * group) when a reading save flushes a row carrying older field clocks—for
 * example, a reader window flushing progress while the library window edited
 * the book. Kept scoped to `options.reading` so authoritative non-reading saves
 * (such as backup restoration replacing cover bytes and `coverHash`) still win.
 * Strict `>` keeps ties favouring `incoming`.
 */
function preserveFresherOnDiskFields(onDisk: Book, incoming: Book): Book {
  let resolved = incoming;
  if ((onDisk.readingStatusUpdatedAt ?? 0) > (incoming.readingStatusUpdatedAt ?? 0)) {
    resolved = {
      ...resolved,
      readingStatus: onDisk.readingStatus,
      readingStatusUpdatedAt: onDisk.readingStatusUpdatedAt,
    };
  }
  if ((onDisk.metadataUpdatedAt ?? 0) > (incoming.metadataUpdatedAt ?? 0)) {
    resolved = {
      ...resolved,
      title: onDisk.title,
      author: onDisk.author,
      tags: onDisk.tags,
      metadata: onDisk.metadata,
      primaryLanguage: onDisk.primaryLanguage,
      metadataUpdatedAt: onDisk.metadataUpdatedAt,
    };
  }
  if ((onDisk.coverUpdatedAt ?? 0) > (incoming.coverUpdatedAt ?? 0)) {
    resolved = {
      ...resolved,
      coverHash: onDisk.coverHash,
      coverUpdatedAt: onDisk.coverUpdatedAt,
    };
  }
  if ((onDisk.groupUpdatedAt ?? 0) > (incoming.groupUpdatedAt ?? 0)) {
    resolved = {
      ...resolved,
      groupId: onDisk.groupId,
      groupName: onDisk.groupName,
      groupUpdatedAt: onDisk.groupUpdatedAt,
    };
  }
  return resolved;
}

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
  // Likewise, a reading save must not overwrite unrelated on-disk books that
  // were edited in another window (e.g. Mark as Finished, #9642), nor clobber
  // newer field-level edits on the book being read.
  const existing = await safeLoadJSON<Book[]>(fs, getLibraryFilename(), 'Books', []);
  const merged = new Map<string, Book>();
  for (const book of existing) merged.set(book.hash, book);
  for (const book of incoming) {
    const onDisk = merged.get(book.hash);
    if (onDisk && options?.reading && !options.reading.hashes.has(book.hash)) {
      continue;
    }
    if (onDisk?.deletedAt && !book.deletedAt) {
      if (options?.reading?.hashes.has(book.hash)) {
        options.reading.onDeleted(onDisk);
        continue;
      }
      if (book.updatedAt < onDisk.deletedAt) continue;
    }
    merged.set(
      book.hash,
      onDisk && options?.reading ? preserveFresherOnDiskFields(onDisk, book) : book,
    );
  }
  await safeSaveJSON(fs, getLibraryFilename(), 'Books', Array.from(merged.values()));
}
