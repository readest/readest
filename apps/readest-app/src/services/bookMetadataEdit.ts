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
  const { getBookByHash, updateBook } = useLibraryStore.getState();
  let coverHash: string | null = null;
  if (metadata.coverImageBlobUrl || metadata.coverImageUrl || metadata.coverImageFile) {
    try {
      await appService.updateCoverImage(
        getBookByHash(book.hash) ?? book,
        metadata.coverImageBlobUrl || metadata.coverImageUrl,
        metadata.coverImageFile,
      );
      // Cover-change sync (issue #4544): recompute the cover's content hash.
      // If it actually changed, bump coverHash + coverUpdatedAt so peers
      // re-download it (the book row already syncs via metadataUpdatedAt).
      // computeCoverHash returns null for a '_blank' deletion — we skip the
      // coverUpdatedAt bump there (cover deletion is intentionally not synced;
      // peers keep their cover until a new one is set).
      coverHash = await appService.computeCoverHash(book);
    } catch (error) {
      console.warn('Failed to update cover image:', error);
    }
  }

  // Read after the cover is written: the reader may have saved progress meanwhile.
  const current = getBookByHash(book.hash) ?? book;
  // Build a NEW book object instead of mutating `book` in place. <BookCover>
  // is memoized and compares fields off the book, so mutating the existing
  // object (which React holds as the previous snapshot) makes the comparator
  // see no change and the library cover only refreshes after a full reload.
  const updatedBook = getBookWithUpdatedMetadata(current, metadata, tags);
  // Feeds have no book upload. Older clients could publish the hash alone,
  // or mark the cover as stored, so picking the same image uploads it again.
  const feed = isFeedBook(current);
  const coverChanged = !!coverHash && (feed || coverHash !== current.coverHash);
  const uploadCover =
    coverChanged && isLoggedIn && (feed ? isSyncCategoryEnabled('book') : !!current.uploadedAt);
  // An uploaded book advertises a cover only after the upload succeeds. Feed
  // thumbnails need the local hash even offline; the books push leaves out
  // this cover until storage has a copy.
  if (coverChanged && (feed || !uploadCover)) {
    updatedBook.coverHash = coverHash;
    updatedBook.coverUpdatedAt = Date.now();
    if (feed) updatedBook.coverDownloadedAt = null;
  }
  if (uploadCover) updatedBook.pickedCoverHash = coverHash!;
  // Thumbnails are named by the hash: this takes a removed cover's off the
  // shelf in the library window too while the reader's window edits (#10260).
  // Not for a feed: no hash makes other devices delete their cover (#9348).
  if (updatedBook.coverImageUrl === '_blank' && !feed) updatedBook.coverHash = null;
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

  const save = async (changes: Partial<Book>) => {
    await updateBook(envConfig, { ...(getBookByHash(book.hash) ?? book), ...changes });
    useBookDataStore.setState((state) => {
      const bookData = state.booksData[book.hash];
      if (!bookData?.book) return state;
      return {
        booksData: {
          ...state.booksData,
          [book.hash]: { ...bookData, book: { ...bookData.book, ...changes } },
        },
      };
    });
  };
  await save(updatedBook);
  if (!uploadCover) return;

  try {
    await appService.uploadBookCover(updatedBook);
  } catch (error) {
    console.warn('Failed to upload cover image:', error);
    return;
  }
  // Only the cover fields: the upload can take minutes, and the reader saves
  // progress meanwhile (#9130). Stamped now, as a pull moves the push cursor.
  const coverUpdatedAt = Date.now();
  await save({
    coverHash,
    coverUpdatedAt,
    ...(feed && { coverDownloadedAt: coverUpdatedAt }),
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
