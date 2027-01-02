import { useCallback, useEffect, useRef } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { syncBookOrbitLibrary } from '@/services/bookorbit/librarySync';
import { syncGrimmoryLibrary } from '@/services/grimmory/librarySync';
import type { AppService } from '@/types/system';
import { eventDispatcher } from '@/utils/event';

const AUTO_SYNC_INTERVAL_MS = 5 * 60 * 1000;

/** Keeps a book server's libraries on the shelf. `sync-<server>-library` asks for a sync now. */
const useServerLibrarySync = (
  server: 'bookorbit' | 'grimmory',
  syncLibrary: (appService: AppService) => Promise<void>,
) => {
  const { appService } = useEnv();
  const libraryLoaded = useLibraryStore((s) => s.libraryLoaded);
  const isSyncingRef = useRef(false);
  const syncAgainRef = useRef(false);

  const checkLibrary = useCallback(async () => {
    if (!appService || isSyncingRef.current) return;
    const { [server]: settings } = useSettingsStore.getState().settings;
    if (!settings?.enabled || !settings.syncLibrary) return;

    isSyncingRef.current = true;
    do {
      syncAgainRef.current = false;
      try {
        await syncLibrary(appService);
      } catch (error) {
        console.error(`[${server}] library sync error:`, error);
      }
    } while (syncAgainRef.current);
    isSyncingRef.current = false;
  }, [appService, server, syncLibrary]);

  useEffect(() => {
    if (libraryLoaded) checkLibrary();
  }, [libraryLoaded, checkLibrary]);

  useEffect(() => {
    const handler = () => {
      // Asked for by hand, as after a changed setting: a running sync doesn't have it.
      syncAgainRef.current = isSyncingRef.current;
      void checkLibrary();
    };
    eventDispatcher.on(`sync-${server}-library`, handler);
    return () => eventDispatcher.off(`sync-${server}-library`, handler);
  }, [server, checkLibrary]);

  useEffect(() => {
    if (!appService) return;
    const intervalId = setInterval(() => {
      void checkLibrary();
    }, AUTO_SYNC_INTERVAL_MS);
    return () => clearInterval(intervalId);
  }, [appService, checkLibrary]);

  return checkLibrary;
};

export const useBookOrbitLibrarySync = () => ({
  checkBookOrbitLibrary: useServerLibrarySync('bookorbit', syncBookOrbitLibrary),
});

export const useGrimmoryLibrarySync = () => ({
  checkGrimmoryLibrary: useServerLibrarySync('grimmory', syncGrimmoryLibrary),
});
