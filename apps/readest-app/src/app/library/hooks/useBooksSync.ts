import { useCallback, useEffect, useRef } from 'react';
import { Book } from '@/types/book';
import { useSync } from '@/hooks/useSync';
import { useEnv } from '@/context/EnvContext';
import { useAuth } from '@/context/AuthContext';
import {
  isBookOrbitEbook,
  makeBookOrbitServerKey,
  normalizeBookOrbitServerUrl,
  parseBookOrbitAudioFilePath,
  parseBookOrbitAudioSource,
} from '@/services/bookorbit/audiobookId';
import { useLibraryStore } from '@/store/libraryStore';
import { useTranslation } from '@/hooks/useTranslation';
import { SYNC_BOOKS_INTERVAL_SEC } from '@/services/constants';
import { throttle } from '@/utils/throttle';
import { debounce } from '@/utils/debounce';
import { eventDispatcher } from '@/utils/event';
import { useSettingsStore } from '@/store/settingsStore';
import {
  isReadestCloudEnabled,
  getActiveFileSyncBackends,
} from '@/services/sync/cloudSyncProvider';
import { isDemoBook } from '@/services/demoBooks';
import { isFeedBook } from '@/services/rss/feedBookUrl';
import { ensureFeedBookCover } from '@/services/rss/feedBook';
import { fetchAbsBookCover } from '@/services/audiobookshelf/librarySync';
import { runFileLibrarySyncPass } from '@/services/sync/file/runLibrarySync';
import {
  pickFresherReadingStatus,
  needsCoverRefresh,
  pickFresherCover,
  pickFresherMetadata,
} from '@/app/library/utils/libraryUtils';
import { getBookChangedAt, getPrimaryLanguage, pickFresherGroup } from '@/utils/book';
import { isAudiobook, parseAbsFilePath } from '@/utils/audiobook';

export const useBooksSync = () => {
  const _ = useTranslation();
  const { user } = useAuth();
  const { envConfig, appService } = useEnv();
  // Field selectors: the library page runs this hook, and a whole-store read
  // re-rendered the page on each cover thumbnail and sync step (#8489).
  const library = useLibraryStore((s) => s.library);
  const isSyncing = useLibraryStore((s) => s.isSyncing);
  const libraryLoaded = useLibraryStore((s) => s.libraryLoaded);
  const setLibrary = useLibraryStore((s) => s.setLibrary);
  const setIsSyncing = useLibraryStore((s) => s.setIsSyncing);
  const setIsPullingLibrary = useLibraryStore((s) => s.setIsPullingLibrary);
  const setSyncProgress = useLibraryStore((s) => s.setSyncProgress);
  const { useSyncInited, syncedBooks, syncBooks, lastSyncedAtBooks } = useSync();
  const isPullingRef = useRef(false);
  // A library change that lands while a sync is in flight must not be lost.
  // The post-import chain (push, pull, follow-up pull) runs for seconds and a
  // book's upload completes inside it, stamping `uploadedAt` — the field
  // peers gate adoption on. Dropping that change left the cloud row with
  // `uploaded_at = null` until an unrelated change re-pushed the book.
  const syncPendingRef = useRef(false);
  const handleAutoSyncRef = useRef<() => void>(() => {});
  const releaseSyncLock = useCallback(() => {
    isPullingRef.current = false;
    if (syncPendingRef.current) handleAutoSyncRef.current();
  }, []);

  const getNewBooks = useCallback(() => {
    if (!user) return {};
    const library = useLibraryStore.getState().library;
    const newBooks = library
      // Demo books are the sample shelf we hand anonymous web visitors, not the
      // user's content — they never go to the cloud (issue #5049).
      .filter(
        (book) =>
          !isDemoBook(book) &&
          !(
            isBookOrbitEbook(book) &&
            !book.downloadedAt &&
            (book.deletedAt == null || (!book.syncedAt && !book.uploadedAt))
          ) &&
          !(
            book.format === 'BOOKORBIT' &&
            parseBookOrbitAudioFilePath(book.metadata?.bookOrbitSource) !== null &&
            (book.deletedAt == null || !book.syncedAt)
          ) &&
          !(
            book.deletedAt != null &&
            (book.metadata?.bookOrbitSyncRemoved || book.metadata?.bookOrbitMergedHash)
          ),
      )
      .filter(
        (book) =>
          !book.syncedAt ||
          lastSyncedAtBooks < getBookChangedAt(book) ||
          lastSyncedAtBooks < (book.deletedAt ?? 0),
      )
      // book.filePath is a device-local absolute path used by the in-place
      // import flow to point at a file outside Books/<hash>/. It is
      // meaningless on any other device, so strip it before pushing to the
      // cloud — peers always rehydrate via the hash-keyed copy that
      // cloudService.downloadBook lands under Books/<hash>/. Keeping the
      // source device's path in the cloud record would be dead data at
      // best, and would become an active footgun if isBookAvailable ever
      // got its branch order swapped (it currently checks Books/<hash>
      // before falling back to filePath; flipping that order would make
      // peers chase a non-existent path instead of downloading).
      // `altFilePaths` (the other on-disk names that resolve to the same book)
      // is device-local for exactly the same reason.
      //
      // An ABS book is the one format whose `filePath` is NOT device-local —
      // `abs://<serverId>/<itemId>` is its entire identity — so it keeps
      // riding along in `metadata.absSource` (reconcileAbsBooks writes it) and
      // is rebuilt by transformBookFromDB. The strip below still applies to it:
      // the device-field convention holds, only the mirror crosses.
      .map(({ filePath: _filePath, altFilePaths: _altFilePaths, ...rest }): Book => rest);
    return {
      books: newBooks,
      lastSyncedAt: lastSyncedAtBooks,
    };
  }, [user, lastSyncedAtBooks]);

  const syncBooksRef = useRef(syncBooks);
  syncBooksRef.current = syncBooks;

  const pullLibrary = useCallback(
    async (fullRefresh = false, verbose = false) => {
      // Providers are independently selectable (#5062): an enabled file
      // backend and Readest Cloud both run their own pass here, every
      // library-refresh surface — pull to refresh, the SettingsMenu sync
      // row, BackupWindow — routes through here. The file pass works
      // logged out (file sync has no Readest account dependency); the
      // native pull below still requires `user`.
      const settingsNow = useSettingsStore.getState().settings;
      const backends = getActiveFileSyncBackends(settingsNow);
      const readest = isReadestCloudEnabled(settingsNow);
      const runFilePass = backends.length > 0;
      const runNativePull = readest && !!user;

      if (!runFilePass && !runNativePull) return;
      if (isPullingRef.current) return;

      isPullingRef.current = true;
      try {
        // Both legs run to completion (under the same isPullingRef guard)
        // before anything is reported: a `verbose` pull emits exactly ONE
        // toast for the combined outcome, never one per provider. Reporting
        // from the file leg alone would fire before the native pull even
        // started, and would show its outcome only — a file-pass failure
        // masking a native pull that then succeeds, or a book count that
        // ignores what the native pull actually synced.
        let fileSynced = 0;
        let fileSucceeded = false;
        if (runFilePass) {
          const result = await runFileLibrarySyncPass(envConfig, _);
          // A run that could not write library.json converged NOTHING, however
          // many books it uploaded: peers read membership, tombstones and the
          // uploaded-file record from that one file. Reporting it as "N books
          // synced" is what let #5900 go unnoticed for so long.
          fileSucceeded = result !== null && !result.indexPushFailed && !result.failures;
          fileSynced = result?.booksSynced ?? 0;
        }

        let nativeSynced = 0;
        if (runNativePull) {
          const library = useLibraryStore.getState().library;
          const since = (libraryLoaded && library.length === 0) || fullRefresh ? 0 : undefined;
          // The shelf shows nothing (deleted books stay in the library as tombstones). Not
          // isSyncing: books arriving while it is set wait 10 s to be added.
          const emptyShelf = libraryLoaded && library.every((book) => book.deletedAt);
          if (emptyShelf) setIsPullingLibrary(true);
          try {
            nativeSynced = (await syncBooksRef.current([], 'pull', since)) ?? 0;
          } finally {
            if (emptyShelf) setIsPullingLibrary(false);
          }
        }

        if (verbose) {
          // The native pull swallows its own errors (returns a count, never
          // throws), so it never contributes a "failed" leg here — matching
          // its pre-existing standalone behaviour. Only report failure when
          // every leg that ran actually failed.
          const succeeded = (runFilePass && fileSucceeded) || runNativePull;
          eventDispatcher.dispatch('toast', {
            type: succeeded ? 'info' : 'error',
            message: succeeded
              ? _('{{count}} book(s) synced', { count: fileSynced + nativeSynced })
              : _('Sync failed'),
          });
        }
      } finally {
        releaseSyncLock();
      }
    },
    [_, user, libraryLoaded, envConfig, releaseSyncLock, setIsPullingLibrary],
  );

  const getNewBooksRef = useRef(getNewBooks);
  getNewBooksRef.current = getNewBooks;

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const handleAutoSync = useCallback(
    throttle(
      async () => {
        if (isPullingRef.current) {
          syncPendingRef.current = true;
          return;
        }
        // Readest Cloud unchecked: the native book channel is gated (the auto
        // library sync itself is useLibraryFileSync's).
        const settingsNow = useSettingsStore.getState().settings;
        if (!isReadestCloudEnabled(settingsNow)) return;
        const newBooks = getNewBooksRef.current();
        if (!newBooks.lastSyncedAt) return;
        // getNewBooks just read the live library, so every change up to now
        // rides on this sync; only changes landing during it re-arm.
        syncPendingRef.current = false;
        isPullingRef.current = true;
        try {
          await syncBooksRef.current(newBooks.books, 'both');
        } finally {
          releaseSyncLock();
        }
      },
      SYNC_BOOKS_INTERVAL_SEC * 1000,
      { emitLast: true },
    ),
    [],
  );

  useEffect(() => {
    handleAutoSyncRef.current = handleAutoSync;
  }, [handleAutoSync]);

  const syncCursorReady = useSyncInited && lastSyncedAtBooks > 0;

  useEffect(() => {
    if (!user || !syncCursorReady) return;
    handleAutoSync();
  }, [user, library, syncCursorReady, handleAutoSync]);

  const pushLibrary = useCallback(async () => {
    if (!user || !isReadestCloudEnabled(useSettingsStore.getState().settings)) return;
    const newBooks = getNewBooks();
    if (newBooks.lastSyncedAt) {
      await syncBooks(newBooks?.books, 'push');
    }
  }, [user, syncBooks, getNewBooks]);

  useEffect(() => {
    if (!user || !useSyncInited || !libraryLoaded) return;
    pullLibrary();
  }, [user, useSyncInited, libraryLoaded, pullLibrary]);

  const updateLibrary = useCallback(async () => {
    if (!syncedBooks?.length) return;

    // A cloud row for a demo book can only be a stale one pushed before #5049.
    // Merging it back would write over the local demo row — and, for a demo
    // book deleted before deletes stamped `updatedAt` (#6663), the not-deleted
    // cloud row wins the LWW tie and clears `deletedAt`, resurrecting a book
    // the user deleted (coverless, since its cover was never uploaded either).
    const demoHashes = new Set(
      useLibraryStore
        .getState()
        .library.filter(isDemoBook)
        .map((book) => book.hash),
    );
    const cloudBooks = syncedBooks.filter(
      // An ABS row arrives with its `abs://` filePath rebuilt from
      // `metadata.absSource` (transformBookFromDB). A row that still has none
      // — pushed before the mirror existed, when the push stripped filePath
      // and carried nothing in its place — is dead on arrival: nothing can
      // resolve the server or item it came from. Drop it rather than shelving
      // an unopenable entry.
      (book) =>
        !demoHashes.has(book.hash) &&
        !(
          isAudiobook(book) &&
          !parseAbsFilePath(book.filePath) &&
          parseBookOrbitAudioFilePath(book.filePath) === null
        ),
    );
    if (!cloudBooks.length) return;

    // Process old books first so that when we update the library the order is preserved
    cloudBooks.sort((a, b) => a.updatedAt - b.updatedAt);
    const bookHashesInSynced = new Set(cloudBooks.map((book) => book.hash));
    const syncedByHash = new Map(cloudBooks.map((book) => [book.hash, book]));
    const liveLibrary = useLibraryStore.getState().library;
    const oldBooks = liveLibrary.filter((book) => bookHashesInSynced.has(book.hash));
    // Books whose cover must be (re)fetched: never-downloaded, or a newer cover
    // edit arrived from another device (issue #4544). Captured before the
    // download loop so the post-download merge can still tell which covers were
    // refreshed (the loop mutates coverDownloadedAt).
    const oldBooksNeedsDownload = oldBooks.filter((book) => {
      const matchingBook = syncedByHash.get(book.hash);
      return !!matchingBook && needsCoverRefresh(book, matchingBook);
    });
    const coverRefreshHashes = new Set(oldBooksNeedsDownload.map((book) => book.hash));

    const processOldBook = async (oldBook: Book) => {
      const matchingBook = syncedByHash.get(oldBook.hash);
      if (matchingBook) {
        if (coverRefreshHashes.has(oldBook.hash)) {
          oldBook.coverImageUrl = await appService?.generateCoverImageUrl(oldBook);
        }
        const mergedBook =
          matchingBook.updatedAt >= oldBook.updatedAt
            ? { ...oldBook, ...matchingBook, syncedAt: Date.now() }
            : { ...matchingBook, ...oldBook, syncedAt: Date.now() };
        // Status is resolved by its own timestamp, independent of the row's
        // updatedAt (which page-turn progress dominates) — see #4634.
        const status = pickFresherReadingStatus(oldBook, matchingBook);
        mergedBook.readingStatus = status.readingStatus;
        mergedBook.readingStatusUpdatedAt = status.readingStatusUpdatedAt;
        // Cover is likewise resolved by its own coverUpdatedAt, independent of
        // the row's updatedAt — issue #4544.
        const cover = pickFresherCover(oldBook, matchingBook);
        mergedBook.coverHash = cover.coverHash;
        mergedBook.coverUpdatedAt = cover.coverUpdatedAt;
        // The metadata group merges on its own metadataUpdatedAt clock so a
        // metadata edit survives losing whole-row LWW to page-turn progress
        // (issue #5438). Null means neither side is fresher — the row-level
        // winner already in mergedBook stands.
        const meta = pickFresherMetadata(oldBook, matchingBook);
        if (meta) {
          mergedBook.title = meta.title;
          mergedBook.author = meta.author;
          mergedBook.tags = meta.tags;
          mergedBook.metadata = meta.metadata;
          mergedBook.metadataUpdatedAt = meta.metadataUpdatedAt;
          // TTS reads primaryLanguage (not metadata.language); recompute it the
          // same way the editing device did so the edit is effective here too.
          if (meta.metadata) {
            mergedBook.primaryLanguage = getPrimaryLanguage(meta.metadata.language);
          }
        }
        // Group membership resolves on its own groupUpdatedAt clock (issue
        // #5911). `transformBookFromDB` always materialises groupId/groupName,
        // so the row spread above hands an absent cloud group straight over a
        // present local one — and it does so on `>=`, meaning a mere TIE wiped
        // the group. `updatedAt` is bumped by an UPLOAD as well as by an edit,
        // so a stale cloud row could outrank every real grouping.
        const group = pickFresherGroup(
          oldBook,
          matchingBook,
          matchingBook.updatedAt >= oldBook.updatedAt,
        );
        mergedBook.groupId = group.groupId;
        mergedBook.groupName = group.groupName;
        mergedBook.groupUpdatedAt = group.groupUpdatedAt;
        // Same story for the metadata blob, which carries the description: a
        // cloud row whose `metadata` column is null arrives as `metadata: null`
        // and the spread clears the local copy. An absent blob always means
        // "this row never had one", never "the user cleared it" (#5912).
        mergedBook.metadata = mergedBook.metadata ?? oldBook.metadata ?? matchingBook.metadata;
        return mergedBook;
      }
      return oldBook;
    };

    const oldBooksBatchSize = 100;
    for (let i = 0; i < oldBooksNeedsDownload.length; i += oldBooksBatchSize) {
      const batch = oldBooksNeedsDownload.slice(i, i + oldBooksBatchSize);
      await appService?.downloadBookCovers(batch).catch((error) => {
        console.warn('Cover refresh failed; continuing library sync:', error);
        // The merge adopts the remote cover hash below. Keep failed covers
        // eligible for retry even after their metadata clocks match.
        for (const book of batch) book.coverDownloadedAt = null;
      });
    }

    const updatedLibrary = await Promise.all(liveLibrary.map(processOldBook));
    setLibrary(updatedLibrary);
    appService?.saveLibraryBooks(updatedLibrary);

    const bookHashesInLibrary = new Set(updatedLibrary.map((book) => book.hash));
    // `uploadedAt` gates adoption so a peer never shelves a book whose file it
    // cannot fetch. A feed book has no file to fetch — it is rebuilt from
    // `metadata.feedUrl` — so it would never pass that gate and the
    // subscription stayed stuck on the device that added it (issue #5307). An
    // ABS book is fileless for the same reason: it streams from the
    // Audiobookshelf server named in its `abs://` filePath.
    const hasMatchingBookOrbitConnection = (candidate: Book): boolean => {
      const bookorbit = useSettingsStore.getState().settings.bookorbit;
      if (!bookorbit?.enabled) return false;
      const configuredUrl = normalizeBookOrbitServerUrl(bookorbit.serverUrl);
      if (!configuredUrl) return false;
      const hasCredentials = Boolean(bookorbit.userkey || bookorbit.password || bookorbit.apiKey);
      if (!hasCredentials) return false;
      const bookServerUrl = normalizeBookOrbitServerUrl(candidate.metadata?.bookOrbitServerUrl);
      if (bookServerUrl && bookServerUrl !== configuredUrl) return false;
      const parsedAudio = parseBookOrbitAudioSource(candidate.filePath);
      if (!parsedAudio) return false;
      // Cloud-pulled BookOrbit audiobooks must carry an originating server identity
      // so an unscoped ID from one device cannot resolve against a different server.
      if (!bookServerUrl && !parsedAudio.serverKey) return false;
      if (
        parsedAudio.serverKey &&
        parsedAudio.serverKey !== makeBookOrbitServerKey(configuredUrl)
      ) {
        return false;
      }
      return true;
    };
    const newBooks = cloudBooks.filter(
      (newBook) =>
        !bookHashesInLibrary.has(newBook.hash) &&
        (newBook.uploadedAt ||
          isFeedBook(newBook) ||
          (isAudiobook(newBook) &&
            (newBook.format !== 'BOOKORBIT' || hasMatchingBookOrbitConnection(newBook)))) &&
        !newBook.deletedAt,
    );

    const processNewBook = async (newBook: Book) => {
      // An ABS book's cover is not in cloud storage either; fetch it from its
      // Audiobookshelf server so the book is shelved with its cover, not a
      // placeholder waiting for the next ABS cover backfill. Best effort: a
      // throw here would reject the batch and drop every new book in it.
      if (appService) {
        await fetchAbsBookCover(appService, newBook).catch((error) => {
          console.warn('ABS cover fetch failed; shelving without it:', error);
        });
      }
      // A feed book has no cover in cloud storage; its cover is derived from the
      // feed descriptor, so this device regenerates the same image locally.
      newBook.coverImageUrl =
        appService && isFeedBook(newBook)
          ? await ensureFeedBookCover(appService, newBook)
          : await appService?.generateCoverImageUrl(newBook);
      // primaryLanguage is not a cloud column; without this the reader later
      // guesses it from the parsed document, ignoring a language the user set
      // in the synced metadata — TTS reads primaryLanguage (issue #5438).
      if (newBook.metadata?.language) {
        newBook.primaryLanguage = getPrimaryLanguage(newBook.metadata.language);
      }
      newBook.syncedAt = Date.now();
      updatedLibrary.push(newBook);
    };

    if (newBooks.length > 0) {
      setIsSyncing(true);
    }
    try {
      const batchSize = 10;
      for (let i = 0; i < newBooks.length; i += batchSize) {
        const batch = newBooks.slice(i, i + batchSize);
        await appService?.downloadBookCovers(batch).catch((error) => {
          console.warn('Cover download failed; continuing library sync:', error);
        });
        await Promise.all(batch.map(processNewBook));
        const progress = Math.min((i + batchSize) / newBooks.length, 1);
        setSyncProgress(progress);
        setLibrary([...updatedLibrary]);
        appService?.saveLibraryBooks(updatedLibrary);
      }
    } catch (err) {
      console.error('Error updating new books:', err);
    } finally {
      if (newBooks.length > 0) {
        setIsSyncing(false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncedBooks]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const debouncedUpdateLibrary = useCallback(
    debounce(() => updateLibrary(), 10000),
    [updateLibrary],
  );

  useEffect(() => {
    // Defer processing synced books until the library has been loaded from
    // disk. Otherwise updateLibrary runs against an empty `library`
    // closure, treats every synced book as new, and the resulting
    // `setLibrary([only sync books])` can race with initLibrary's
    // `setLibrary([disk books])` — the empty-merged save can land on disk
    // afterwards and overwrite the loaded snapshot. The synced books stay
    // queued in `syncedBooks` state; this effect re-fires when
    // libraryLoaded flips to true and processes them then.
    if (!libraryLoaded) return;
    if (isSyncing) {
      debouncedUpdateLibrary();
    } else {
      updateLibrary();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncedBooks, updateLibrary, debouncedUpdateLibrary, libraryLoaded]);

  return { pullLibrary, pushLibrary };
};
