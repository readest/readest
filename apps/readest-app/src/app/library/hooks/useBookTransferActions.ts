import { useCallback, type Dispatch, type SetStateAction } from 'react';
import type { Book } from '@/types/book';
import type { EnvConfigType } from '@/services/environment';
import type { AppService } from '@/types/system';
import { createProgressThrottle, toProgressPercent, type ProgressPayload } from '@/utils/transfer';
import { useTranslation } from '@/hooks/useTranslation';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';
import { transferManager } from '@/services/transferManager';
import {
  getActiveFileSyncBackends,
  isReadestCloudEnabled,
} from '@/services/sync/cloudSyncProvider';
import { isSyncCategoryEnabled } from '@/services/sync/syncCategories';
import { runFileBookDownload, runFileBookUpload } from '@/services/sync/file/runLibrarySync';
import { recordFlow } from '@/services/sync/dataFlow/log';
import { discardDeletedDownload, getPurgeCount } from '@/services/deletedDownload';
import { downloadBookOrbitEbook, updateBookOrbitEbook } from '@/services/bookorbit/librarySync';
import { downloadGrimmoryEbook } from '@/services/grimmory/librarySync';
import { isGrimmorySyncedBook, isServerSyncedBook } from '@/services/serverBooks';

/**
 * One throttle runs per in-flight transfer, and every emit re-renders the
 * visible shelf, so a bulk download multiplies this rate by the batch size.
 * Matches the cadence of the single page-level throttle this replaced.
 */
const PROGRESS_THROTTLE_MS = 500;

interface BookDownloadOptions {
  redownload?: boolean;
  queued?: boolean;
  // Bulk callers (the select-mode Download action, #5244) report one summary
  // toast for the whole batch instead of one per book — a group can hold
  // hundreds.
  silent?: boolean;
}

const CLOUD_DOWNLOAD = { connector: 'readest-cloud', direction: 'pull', kind: 'books' } as const;

/**
 * Explicit per-book Upload/Download routing (#5062) — cloud sync providers are
 * independently selectable, so a book's destinations depend on which of
 * {Readest Cloud, a file backend} are switched on. Extracted out of the huge
 * library page component so this routing (previously untested) can be
 * exercised directly with `renderHook`, the same pattern already used for
 * {@link useBooksSync} and {@link useLibraryFileSync}.
 */
export const useBookTransferActions = (
  envConfig: EnvConfigType,
  appService: AppService | null,
  updateBook: (envConfig: EnvConfigType, book: Book) => Promise<void>,
  setBooksTransferProgress: Dispatch<SetStateAction<{ [key: string]: number }>>,
) => {
  const _ = useTranslation();

  /**
   * Per-book progress reporting for the cover overlay: returns the handler to
   * hand to the transfer, and the teardown to run once it settles.
   *
   * Progress is throttled per transfer (native plugins emit dense per-chunk
   * bursts) and the entry is dropped on teardown, so a stale value cannot
   * linger. The overlay starts indeterminate rather than blank, since no
   * backend knows the byte total until its first progress event.
   *
   * `done()` latches: Tauri delivers Channel progress messages over IPC
   * independently of the invoke response, so a final payload can arrive after
   * the transfer resolved. Nothing clears the entry a second time, so a late
   * event that re-armed the throttle would strand the cover behind a stale
   * overlay with its action button gone, permanently.
   */
  const trackProgress = (bookHash: string) => {
    let settled = false;
    const throttle = createProgressThrottle((progress: ProgressPayload) => {
      setBooksTransferProgress((prev) => {
        const next = toProgressPercent(progress);
        if (prev[bookHash] === next) return prev;
        return { ...prev, [bookHash]: next };
      });
    }, PROGRESS_THROTTLE_MS);
    throttle.push({ progress: 0, total: 0, transferSpeed: 0 });
    return {
      onProgress: (progress: ProgressPayload) => {
        if (!settled) throttle.push(progress);
      },
      done: () => {
        settled = true;
        throttle.cancel();
        setBooksTransferProgress((prev) => {
          if (prev[bookHash] == null) return prev;
          const next = { ...prev };
          delete next[bookHash];
          return next;
        });
      },
    };
  };

  const handleBookUpload = useCallback(
    async (book: Book, _syncBooks = true) => {
      if (isServerSyncedBook(book)) return false;
      const settingsNow = useSettingsStore.getState().settings;
      const backends = getActiveFileSyncBackends(settingsNow);
      const readest = isReadestCloudEnabled(settingsNow);
      // Peers list a Readest Cloud file only through its `books` row, which is
      // pushed only while Books sync is on, so an upload without it is unreachable.
      const booksSyncOff = readest && !isSyncCategoryEnabled('book');

      // An explicit Upload must reach EVERY destination the user selected
      // (#5062), not just the first one.
      const pushed = backends.length > 0 ? await runFileBookUpload(envConfig, book) : false;
      // Readest Cloud uploads go through the transfer queue (resumable, with its
      // own progress panel), so it reports "queued", not "uploaded".
      const queued = readest && !booksSyncOff ? !!transferManager.queueUpload(book, 1) : false;

      if (queued) {
        eventDispatcher.dispatch('toast', {
          type: 'info',
          timeout: 2000,
          message: _('Upload queued: {{title}}', { title: book.title }),
        });
        return true;
      }
      if (pushed) {
        eventDispatcher.dispatch('toast', {
          type: 'info',
          timeout: 2000,
          message: _('Book uploaded: {{title}}', { title: book.title }),
        });
        return true;
      }
      // An explicit Upload action must never silently no-op. A failed file
      // backend upload is the real error, so the Books hint is only for when
      // Readest Cloud was the sole destination.
      if (booksSyncOff && backends.length === 0) {
        eventDispatcher.dispatch('toast', {
          type: 'info',
          timeout: 5000,
          message: _('Turn on Books in Manage Sync to upload this book'),
        });
        return false;
      }
      eventDispatcher.dispatch('toast', {
        type: backends.length > 0 || readest ? 'error' : 'info',
        timeout: 5000,
        message:
          backends.length > 0 || readest
            ? _('Failed to upload book: {{title}}', { title: book.title })
            : _('Turn on a provider in Cloud Sync settings to upload this book'),
      });
      return false;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const handleBookDownload = useCallback(
    async (book: Book, downloadOptions: BookDownloadOptions = {}) => {
      const { redownload = false, queued = false, silent = false } = downloadOptions;
      // Downloads stamp the book they are given: a copy keeps those stamps off a
      // delete made on the library entry meanwhile (#9232).
      const before = { ...book };
      const downloaded = { ...book };
      const purgesBefore = getPurgeCount(book.hash);
      const getCurrent = () => useLibraryStore.getState().getBookByHash(book.hash);
      // Only an entry that was there can be deleted meanwhile.
      const listed = !!getCurrent();
      const deletedMeanwhile = async () =>
        listed &&
        discardDeletedDownload(await envConfig.getAppService(), before, getCurrent(), purgesBefore);
      const saveDownload = async () => {
        const { downloadedAt, coverDownloadedAt } = downloaded;
        // The open book details read these off the entry they were given.
        Object.assign(book, { downloadedAt, coverDownloadedAt });
        const current = getCurrent() ?? book;
        const updatedAt = Math.max(current.updatedAt, downloaded.updatedAt);
        await updateBook(envConfig, { ...current, downloadedAt, coverDownloadedAt, updatedAt });
      };
      // Without the server's account on this device (a book matched on another
      // device and synced here), or when its server fails, fall through to the
      // cloud and file mirrors.
      if (isServerSyncedBook(book) && appService) {
        const hasUpdate = !!book.metadata?.bookOrbitUpdate;
        const tracker = trackProgress(book.hash);
        try {
          if (hasUpdate || isGrimmorySyncedBook(book)) {
            const replaceFile = hasUpdate ? updateBookOrbitEbook : downloadGrimmoryEbook;
            const updated = await replaceFile(appService, book);
            tracker.done();
            if (!updated) {
              await deletedMeanwhile();
              return false;
            }
            // The file has another hash than its entry: what opens or shows the entry it
            // was given goes on with that one.
            Object.assign(book, updated);
            if (!silent) {
              eventDispatcher.dispatch('toast', {
                type: 'info',
                timeout: 2000,
                message: hasUpdate
                  ? _('Book updated: {{title}}', { title: book.title })
                  : _('Book downloaded: {{title}}', { title: book.title }),
              });
            }
            return true;
          }
          const ok = await downloadBookOrbitEbook(appService, downloaded);
          tracker.done();
          if (await deletedMeanwhile()) return false;
          if (ok) {
            await saveDownload();
            if (!silent) {
              eventDispatcher.dispatch('toast', {
                type: 'info',
                timeout: 2000,
                message: _('Book downloaded: {{title}}', { title: book.title }),
              });
            }
            return true;
          }
        } catch {
          tracker.done();
          if (await deletedMeanwhile()) return false;
          // A copy in Readest Cloud or a file mirror can still be fetched, but not
          // to update the same copy here.
          if (!book.uploadedAt || (hasUpdate && book.downloadedAt)) {
            if (!silent) {
              eventDispatcher.dispatch('toast', {
                type: 'error',
                message: _('Failed to download book: {{title}}', { title: book.title }),
              });
            }
            return false;
          }
        }
      }
      const settingsNow = useSettingsStore.getState().settings;
      const backends = getActiveFileSyncBackends(settingsNow);
      const readest = isReadestCloudEnabled(settingsNow);
      // `uploadedAt` proves that some cloud copy exists, but it does not encode
      // provenance: the file-sync engine stamps it for WebDAV/Drive/S3/etc. too.
      // Try the enabled file mirrors first so a metadata-only shelf row is not
      // misrouted into Readest Cloud. When none has the file, fall through to
      // the native, resumable path if that backend is also enabled (#5009).
      if (backends.length > 0) {
        const tracker = trackProgress(book.hash);
        let ok = false;
        try {
          ok = await runFileBookDownload(envConfig, downloaded, tracker.onProgress);
        } finally {
          tracker.done();
        }
        if (await deletedMeanwhile()) return false;
        if (ok) {
          await saveDownload();
          if (!silent) {
            eventDispatcher.dispatch('toast', {
              type: 'info',
              timeout: 2000,
              message: _('Book downloaded: {{title}}', { title: book.title }),
            });
          }
          return true;
        }

        if (!readest || !book.uploadedAt) {
          if (!silent) {
            eventDispatcher.dispatch('toast', {
              type: 'error',
              timeout: 2000,
              message: _('Failed to download book: {{title}}', { title: book.title }),
            });
          }
          return false;
        }
      }

      if (redownload || !queued) {
        const tracker = trackProgress(book.hash);
        try {
          await appService?.downloadBook(downloaded, false, redownload, tracker.onProgress);
          recordFlow({ ...CLOUD_DOWNLOAD, bookTitle: book.title });
          tracker.done();
          if (await deletedMeanwhile()) return false;
          await saveDownload();
          if (!silent) {
            eventDispatcher.dispatch('toast', {
              type: 'info',
              timeout: 2000,
              message: _('Book downloaded: {{title}}', {
                title: book.title,
              }),
            });
          }
          return true;
        } catch (error) {
          if (await deletedMeanwhile()) {
            tracker.done();
            return false;
          }
          recordFlow({
            ...CLOUD_DOWNLOAD,
            bookTitle: book.title,
            error: error instanceof Error ? error.message : String(error),
          });
          tracker.done();
          if (!silent) {
            eventDispatcher.dispatch('toast', {
              message: _('Failed to download book: {{title}}', {
                title: book.title,
              }),
              type: 'error',
            });
          }
          return false;
        }
      }

      // Use transfer queue for normal downloads - priority 1 for manual downloads.
      // A silent (bulk) download also stays quiet when each transfer completes.
      const transferId = transferManager.queueDownload(book, 1, silent);
      if (transferId) {
        if (!silent) {
          eventDispatcher.dispatch('toast', {
            type: 'info',
            timeout: 2000,
            message: _('Download queued: {{title}}', {
              title: book.title,
            }),
          });
        }
        return true;
      }
      return false;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [appService],
  );

  return { handleBookUpload, handleBookDownload };
};
