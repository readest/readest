import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import { useLibraryStore } from '@/store/libraryStore';

/**
 * Put books that were imported into `snapshot`, a copy of the library, into the
 * library as it is now, and save it. `snapshotSize` is the length of the copy
 * before the imports: importBook appends rows past it.
 */
export const saveImportedBooks = async (
  appService: AppService,
  snapshot: Book[],
  snapshotSize: number,
  imported: Book[],
): Promise<void> => {
  const currentLibrary = useLibraryStore.getState().library;
  const existingHashes = new Set(currentLibrary.map((b) => b.hash));
  // Two feed entries can resolve to the same file; importBook returns
  // the same row for both, so dedupe by hash before merging.
  const importedBooks = [...new Map(imported.map((b) => [b.hash, b])).values()];
  const uniqueNewBooks = importedBooks.filter((b) => !existingHashes.has(b.hash));
  // Save even when uniqueNewBooks is empty: a re-downloaded book that
  // was previously deleted is already in currentLibrary as a tombstoned
  // row that importBook resurrected in place (cleared its `deletedAt`).
  // Skipping the save would leave the book tombstoned on disk after a
  // restart and never downloaded again (#5658).
  // An update of a book already in the library (same metaHash, new
  // file) re-keys its row in place, and importBook appends a deletedAt
  // tombstone for the retired hash to the array it was given — the
  // snapshot, not the store (#6703). Carry it over, or the tombstone is
  // never saved or pushed: the cloud keeps the old hash live and the
  // next pull shelves it again as a duplicate next to the updated book.
  // If the store replaced that row meanwhile (a progress save while the
  // book is open), the copy still holds the retired hash: the tombstone
  // takes its place, so only the re-keyed row stays live.
  const retired = new Map(
    snapshot
      .slice(snapshotSize)
      .filter((b) => b.deletedAt)
      .map((b) => [b.hash, b]),
  );
  const merged = [
    ...uniqueNewBooks,
    ...currentLibrary.map((b) => (!b.deletedAt && retired.get(b.hash)) || b),
    ...[...retired.values()].filter((b) => !existingHashes.has(b.hash)),
  ];
  useLibraryStore.getState().setLibrary(merged);
  await appService.saveLibraryBooks(merged);
};
