import { useCallback, useEffect, useRef } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { syncBookOrbitLibrary } from '@/services/bookorbit/librarySync';
import { eventDispatcher } from '@/utils/event';

const AUTO_SYNC_INTERVAL_MS = 5 * 60 * 1000;

export function useBookOrbitLibrarySync() {
  const { appService } = useEnv();
  const libraryLoaded = useLibraryStore((s) => s.libraryLoaded);
  const isSyncingRef = useRef(false);
  const syncAgainRef = useRef(false);

  const checkBookOrbitLibrary = useCallback(async () => {
    if (!appService || isSyncingRef.current) return;
    const { bookorbit } = useSettingsStore.getState().settings;
    if (!bookorbit?.enabled || !bookorbit.syncLibrary) return;

    isSyncingRef.current = true;
    do {
      syncAgainRef.current = false;
      try {
        await syncBookOrbitLibrary(appService);
      } catch (error) {
        console.error('[BookOrbit] library sync error:', error);
      }
    } while (syncAgainRef.current);
    isSyncingRef.current = false;
  }, [appService]);

  useEffect(() => {
    if (libraryLoaded) checkBookOrbitLibrary();
  }, [libraryLoaded, checkBookOrbitLibrary]);

  useEffect(() => {
    const handler = () => {
      // Asked for by hand, as after a changed setting: a running sync doesn't have it.
      syncAgainRef.current = isSyncingRef.current;
      void checkBookOrbitLibrary();
    };
    eventDispatcher.on('sync-bookorbit-library', handler);
    return () => eventDispatcher.off('sync-bookorbit-library', handler);
  }, [checkBookOrbitLibrary]);

  useEffect(() => {
    if (!appService) return;
    const intervalId = setInterval(() => {
      void checkBookOrbitLibrary();
    }, AUTO_SYNC_INTERVAL_MS);
    return () => clearInterval(intervalId);
  }, [appService, checkBookOrbitLibrary]);

  return { checkBookOrbitLibrary };
}
