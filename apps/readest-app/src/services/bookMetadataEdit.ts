import { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import { applyBookTagEdits, type BookTagEdits } from '@/app/library/utils/libraryUtils';
import { BookMetadata } from '@/libs/document';
import { EnvConfigType, isWebAppPlatform } from '@/services/environment';
import { useLibraryStore } from '@/store/libraryStore';
import {
  CalibreSaveCancelled,
  linkedCalibreUuid,
  ReadestMetadataToStage,
  pushReadestToCalibre,
  supportsCalibreFolder,
} from '@/services/calibreLocal';
import { resolveCalibreChanges, withCalibreMetadataLock } from '@/services/calibreStagedChanges';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { getBookWithUpdatedMetadata } from '@/utils/book';

/**
 * Saves a Book Details metadata edit, from the library or from inside the
 * reader (#6584). The edit applies to the library's entry for the book, which
 * is fresher than the snapshot a reader took when it opened, and also
 * refreshes that snapshot so an open reader shows the edit.
 */
const isActiveCalibreFolder = (directory: string) => {
  const { calibreLibraryEnabled, calibreLibraryFolder } = useSettingsStore.getState().settings;
  return !!calibreLibraryEnabled && calibreLibraryFolder === directory;
};

export const saveBookMetadataEdit = async (
  envConfig: EnvConfigType,
  book: Book,
  metadata: BookMetadata,
  tags: string[],
  isLoggedIn: boolean,
) => {
  const { calibreLibraryEnabled, calibreLibraryFolder } = useSettingsStore.getState().settings;
  const folder = calibreLibraryEnabled && calibreLibraryFolder ? calibreLibraryFolder : undefined;
  const save = () => persistBookMetadataEdit(envConfig, book, metadata, tags, isLoggedIn, folder);
  return folder ? withCalibreMetadataLock(save, true) : save();
};

const persistBookMetadataEdit = async (
  envConfig: EnvConfigType,
  book: Book,
  metadata: BookMetadata,
  tags: string[],
  isLoggedIn: boolean,
  calibreLibraryFolder?: string,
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
  const staged = calibreLibraryFolder
    ? await pushReadestToCalibre(
        appService,
        calibreLibraryFolder,
        current,
        updatedBook,
        book,
        undefined,
        () => isActiveCalibreFolder(calibreLibraryFolder),
      )
    : undefined;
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
      if (newCoverHash && newCoverHash !== current.coverHash) {
        // For a book already in the cloud, re-upload the cover FIRST and only
        // advertise the new version if it succeeded — otherwise peers would
        // try to fetch a cover that isn't there. A not-yet-uploaded book
        // carries the new cover on its first full upload, so the bump is safe.
        let coverUploaded = true;
        if (isLoggedIn && updatedBook.uploadedAt) {
          try {
            await appService.uploadBookCover(updatedBook);
          } catch (uploadError) {
            console.warn('Failed to upload updated cover:', uploadError);
            coverUploaded = false;
          }
        }
        if (coverUploaded) {
          updatedBook.coverHash = newCoverHash;
          updatedBook.coverUpdatedAt = Date.now();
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
  if (calibreLibraryFolder && supportsCalibreFolder(appService)) {
    ReadestMetadataToStage(calibreLibraryFolder, current, updatedBook);
  }
  if (staged) resolveCalibreChanges(staged);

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

// The bulk editor represents explicit adds/removes, not a replacement for tags
// that may have arrived after its dialog was opened.
export const saveBookTagEdits = async (
  envConfig: EnvConfigType,
  appService: AppService,
  selectedHashes: string[],
  edits: BookTagEdits,
) => {
  const activeFolder = () => {
    const { calibreLibraryEnabled, calibreLibraryFolder } = useSettingsStore.getState().settings;
    return calibreLibraryEnabled && supportsCalibreFolder(appService) ? calibreLibraryFolder : null;
  };
  const folder = activeFolder();
  const run = async () => {
    let cancelled = false;
    let applied = false;
    let failed = false;
    if (!folder) {
      const { library, setLibrary } = useLibraryStore.getState();
      const updated = applyBookTagEdits(library, selectedHashes, edits);
      setLibrary(updated);
      await appService.saveLibraryBooks(updated);
      return { applied: true, cancelled, failed };
    }

    for (const hash of new Set(selectedHashes)) {
      const findBook = () => {
        const { library, hashIndex } = useLibraryStore.getState();
        return library[hashIndex.get(hash) ?? -1];
      };
      const current = findBook();
      if (!current) continue;
      const updated = applyBookTagEdits([current], [hash], edits)[0]!;
      if (current === updated) continue;
      try {
        if (activeFolder() !== folder) throw new CalibreSaveCancelled();
        const staged = linkedCalibreUuid(folder, current)
          ? await pushReadestToCalibre(appService, folder, current, updated, current, edits, () =>
              isActiveCalibreFolder(folder),
            )
          : undefined;
        const latest = findBook();
        if (!latest || latest.deletedAt) continue;
        const committed = {
          ...latest,
          tags: updated.tags,
          calibreMetadataBaseline: updated.calibreMetadataBaseline,
          metadataUpdatedAt: Date.now(),
        };
        await appService.saveLibraryBooks([committed], { throwOnFailure: true });
        const refreshed = findBook();
        if (!refreshed || refreshed.deletedAt) continue;
        const merged = {
          ...refreshed,
          tags: committed.tags,
          calibreMetadataBaseline: committed.calibreMetadataBaseline,
          metadataUpdatedAt: committed.metadataUpdatedAt,
        };
        await useLibraryStore.getState().updateBooks(envConfig, [merged], { skipSave: true });
        if (staged) resolveCalibreChanges(staged);
        applied = true;
      } catch (error) {
        if (error instanceof CalibreSaveCancelled) {
          cancelled = true;
        } else {
          failed = true;
          console.warn('Could not save Calibre tags for a selected book', error);
        }
      }
    }
    return { applied, cancelled, failed };
  };
  return folder ? withCalibreMetadataLock(run, true) : run();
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
