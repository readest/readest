import { useCallback, useEffect } from 'react';
import type { Book } from '@/types/book';
import { useAuth } from '@/context/AuthContext';
import { useEnv } from '@/context/EnvContext';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useTransferManager } from '@/hooks/useTransferQueue';
import { useTranslation } from '@/hooks/useTranslation';
import { syncSubscribedCatalogs } from '@/services/opds';
import { queueOPDSBookUploads } from '@/services/opds/cloudUpload';
import { saveImportedBooks } from '@/services/opds/saveImported';
import { AUTO_CHECK_INTERVAL_MS } from '@/services/opds/types';
import { eventDispatcher } from '@/utils/event';

declare global {
  interface Window {
    /** Called by BackgroundRefresh.swift when iOS lets the app run in the background (#9378). */
    __readestBackgroundRefresh?: {
      isWanted: () => boolean;
      run: () => Promise<void>;
      stop: () => void;
    };
  }
}

/** The running check, shared by the library page and the background refresh. */
let current: { controller: AbortController; done: Promise<void> } | null = null;
/** Settles once the books found so far are queued for cloud upload. */
let uploadsQueued = Promise.resolve();

function useSubscriptionCheck() {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { user } = useAuth();
  const libraryLoaded = useLibraryStore((s) => s.libraryLoaded);

  return useCallback(
    async (verbose = false) => {
      if (!appService || !libraryLoaded) return;
      if (current) return;

      const { settings } = useSettingsStore.getState();
      const catalogs = settings.opdsCatalogs ?? [];
      const hasSubscription = catalogs.some((c) => (c.autoDownload || c.showNew) && !c.disabled);
      if (!hasSubscription) return;

      console.log(`[OPDS] checking subscriptions`);
      const controller = new AbortController();
      let finish = () => {};
      current = { controller, done: new Promise((resolve) => (finish = resolve)) };
      try {
        const librarySnapshot = [...useLibraryStore.getState().library];
        // importBook appends rows to the snapshot past this point.
        const snapshotSize = librarySnapshot.length;

        // Runs per catalog, BEFORE the service records the downloaded entries
        // in knownEntryIds — an entry in there is never downloaded again, so
        // the library rows must reach disk first or a kill between the two
        // writes loses the books for good (#5658).
        const persistImportedBooks = (imported: Book[]) =>
          saveImportedBooks(appService, librarySnapshot, snapshotSize, imported);

        const { newBooks, totalNewBooks, errors } = await syncSubscribedCatalogs(
          catalogs,
          appService,
          librarySnapshot,
          persistImportedBooks,
          controller.signal,
        );

        if (totalNewBooks > 0) {
          uploadsQueued = queueOPDSBookUploads(
            !!user,
            useSettingsStore.getState().settings,
            newBooks,
          );
        }

        if (verbose && totalNewBooks > 0) {
          eventDispatcher.dispatch('toast', {
            type: 'info',
            message: _('{{count}} new item(s) downloaded from OPDS', { count: totalNewBooks }),
          });
        }
        if (verbose && errors.length > 0) {
          eventDispatcher.dispatch('toast', {
            type: 'error',
            timeout: 4000,
            message: _('Failed to sync {{count}} OPDS catalog(s)', { count: errors.length }),
          });
        }
      } catch (error) {
        console.error('OPDS subscription sync error:', error);
      } finally {
        current = null;
        finish();
        // CatalogManager listens for this to refresh the per-catalog status
        // (last-checked time, failed-entries count) without polling.
        eventDispatcher.dispatch('opds-sync-complete');
      }
    },
    [_, appService, libraryLoaded, user],
  );
}

/** Lets iOS run the check while the app is in the background, whatever page is open. */
export function useOPDSBackgroundRefresh() {
  const { appService } = useEnv();
  const libraryLoaded = useLibraryStore((s) => s.libraryLoaded);
  const checkOPDSSubscriptions = useSubscriptionCheck();
  // Not every page starts it. Late, as in the reader, which it would slow down.
  useTransferManager(libraryLoaded, 5000);

  useEffect(() => {
    if (!appService?.isIOSApp || !libraryLoaded) return;
    window.__readestBackgroundRefresh = {
      isWanted: () =>
        !!useSettingsStore
          .getState()
          .settings.opdsCatalogs?.some((c) => c.autoDownload && !c.disabled),
      run: async () => {
        if (!current) void checkOPDSSubscriptions();
        await current?.done;
        await uploadsQueued;
      },
      stop: () => current?.controller.abort(),
    };
    return () => {
      delete window.__readestBackgroundRefresh;
    };
  }, [appService, libraryLoaded, checkOPDSSubscriptions]);
}

export function useOPDSSubscriptions() {
  const libraryLoaded = useLibraryStore((s) => s.libraryLoaded);
  const checkOPDSSubscriptions = useSubscriptionCheck();

  // Auto-trigger on startup after library is loaded
  useEffect(() => {
    if (!libraryLoaded) return;
    checkOPDSSubscriptions();
  }, [libraryLoaded, checkOPDSSubscriptions]);

  // Listen for explicit re-check requests (e.g. user enables auto-download
  // on a catalog and we want to sync immediately rather than wait for the
  // next app launch).
  useEffect(() => {
    const handler = () => checkOPDSSubscriptions(true);
    eventDispatcher.on('check-opds-subscriptions', handler);
    return () => eventDispatcher.off('check-opds-subscriptions', handler);
  }, [checkOPDSSubscriptions]);

  // Periodic background check. Silent (no toasts) so it doesn't surprise the
  // user with notifications every 5 minutes; new books just appear in the
  // library when they finish downloading. The function is a no-op when no
  // catalogs have New books on, so the timer is cheap.
  useEffect(() => {
    if (!libraryLoaded) return;
    const intervalId = setInterval(() => {
      checkOPDSSubscriptions(false);
    }, AUTO_CHECK_INTERVAL_MS);
    return () => clearInterval(intervalId);
  }, [libraryLoaded, checkOPDSSubscriptions]);

  return { checkOPDSSubscriptions };
}
