import { Book } from '@/types/book';
import { BookMetadata } from '@/libs/document';
import { EnvConfigType, isWebAppPlatform } from '@/services/environment';
import { isFeedBook } from '@/services/rss/feedBookUrl';
import { isSyncCategoryEnabled } from '@/services/sync/syncCategories';
import { useLibraryStore } from '@/store/libraryStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { getBookWithUpdatedMetadata } from '@/utils/book';

/**
 * Saves a Book Details metadata edit, from the library or from inside the
 * reader (#6584). The edit applies to the library's entry for the book, which
 * is fresher than the snapshot a reader took when it opened, and also
 * refreshes that snapshot so an open reader shows the edit.
 */
export const saveBookMetadataEdit = async (
  envConfig: EnvConfigType,
  book: Book,
  metadata: BookMetadata,
  tags: string[],
  isLoggedIn: boolean,
) => {
  const appService = await envConfig.getAppService();
  const { library, hashIndex, updateBook } = useLibraryStore.getState();
  const idx = hashIndex.get(book.hash);
  const current = idx !== undefined ? library[idx]! : book;
  // Build a NEW book object instead of mutating `book` in place. <BookCover>
  // is memoized and compares fields off the book, so mutating the existing
  // object (which React holds as the previous snapshot) makes the comparator
  // see no change and the library cover only refreshes after a full reload.
  const updatedBook = getBookWithUpdatedMetadata(current, metadata, tags);
  if (metadata.coverImageBlobUrl || metadata.coverImageUrl || metadata.coverImageFile) {
    try {
      await appService.updateCoverImage(
        updatedBook,
        metadata.coverImageBlobUrl || metadata.coverImageUrl,
        metadata.coverImageFile,
      );
      // Cover-change sync (issue #4544): recompute the cover's content hash.
      // If it actually changed, bump coverHash + coverUpdatedAt so peers
      // re-download it (the book row already syncs via metadataUpdatedAt).
      // computeCoverHash returns null for a '_blank' deletion — we skip the
      // bump there (cover deletion is intentionally not synced; peers keep
      // their cover until a new one is set).
      const newCoverHash = await appService.computeCoverHash(updatedBook);
      // Feeds have no book upload. Older clients could publish the hash alone,
      // so let the reader pick the same image again to supply its missing file.
      const feed = isFeedBook(updatedBook);
      const changed = newCoverHash !== current.coverHash || (feed && !current.coverDownloadedAt);
      if (newCoverHash && changed) {
        // An uploaded book advertises a cover only after the upload succeeds.
        if (!feed && isLoggedIn && updatedBook.uploadedAt) {
          await appService.uploadBookCover(updatedBook);
        }
        updatedBook.coverHash = newCoverHash;
        updatedBook.coverUpdatedAt = Date.now();
        // Feed thumbnails need the local hash even offline. The books push
        // leaves out this cover until storage has a copy.
        if (feed) {
          updatedBook.coverDownloadedAt = null;
          updatedBook.pendingCoverUploadAt = updatedBook.coverUpdatedAt;
          if (isLoggedIn && isSyncCategoryEnabled('book')) {
            await appService.uploadBookCover(updatedBook);
            // Stamped after the upload: a pull meanwhile moves the push cursor.
            updatedBook.coverUpdatedAt = updatedBook.coverDownloadedAt = Date.now();
            delete updatedBook.pendingCoverUploadAt;
          }
        }
      }
    } catch (error) {
      console.warn('Failed to update cover image:', error);
    }
  }
  if (isWebAppPlatform()) {
    // Clear HTTP cover image URL if cover is updated with a local file
    if (metadata.coverImageBlobUrl) {
      metadata.coverImageUrl = undefined;
    }
  } else {
    metadata.coverImageUrl = undefined;
  }
  metadata.coverImageBlobUrl = undefined;
  metadata.coverImageFile = undefined;
  await updateBook(envConfig, updatedBook);

  useBookDataStore.setState((state) => {
    const bookData = state.booksData[book.hash];
    if (!bookData?.book) return state;
    return {
      booksData: {
        ...state.booksData,
        [book.hash]: { ...bookData, book: { ...bookData.book, ...updatedBook } },
      },
    };
  });
};

/**
 * Saves the file name KOSync's File Name checksum hashes for a book, or clears
 * it (undefined) so the book follows the File Name Format again (#7864). Like a
 * metadata edit, it applies to the library's entry and to an open reader, and
 * rides the synced metadata on its own clock.
 */
export const saveKOSyncFilename = async (
  envConfig: EnvConfigType,
  book: Book,
  kosyncFilename: string | undefined,
) => {
  const { library, hashIndex, updateBook } = useLibraryStore.getState();
  const idx = hashIndex.get(book.hash);
  const current = idx !== undefined ? library[idx]! : book;
  const { kosyncFilename: _previous, ...rest } = (current.metadata ?? book.metadata)!;
  const metadata: BookMetadata = { ...rest, ...(kosyncFilename && { kosyncFilename }) };
  const metadataUpdatedAt = Date.now();
  // The open reader takes the name before the write is awaited, so of two
  // overlapping saves it keeps the later one, whichever write ends last.
  useBookDataStore.setState((state) => {
    const bookData = state.booksData[book.hash];
    if (!bookData?.book) return state;
    return {
      booksData: {
        ...state.booksData,
        [book.hash]: { ...bookData, book: { ...bookData.book, metadata, metadataUpdatedAt } },
      },
    };
  });
  await updateBook(envConfig, { ...current, metadata, metadataUpdatedAt });
};
