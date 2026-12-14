import { useCallback, useEffect } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { syncBookOrbitLibrary } from '@/services/bookorbit/librarySync';
import { eventDispatcher } from '@/utils/event';

const AUTO_CHECK_INTERVAL_MS = 5 * 60 * 1000;

export function useBookOrbitLibrarySync() {
  const { appService } = useEnv();
  const libraryLoaded = useLibraryStore((s) => s.libraryLoaded);
  const enabled = useSettingsStore((s) => Boolean(s.settings.bookorbit?.enabled));
  const syncLibrary = useSettingsStore((s) => Boolean(s.settings.bookorbit?.syncLibrary));
  const serverUrl = useSettingsStore((s) => s.settings.bookorbit?.serverUrl ?? '');
  const hasCreds = useSettingsStore((s) =>
    Boolean(
      (s.settings.bookorbit?.username && s.settings.bookorbit?.password) ||
        s.settings.bookorbit?.apiKey,
    ),
  );
  const libraryIdsKey = useSettingsStore(
    (s) => s.settings.bookorbit?.libraryIds?.join(',') ?? '__ALL__',
  );

  const isSyncConfigured = enabled && syncLibrary && Boolean(serverUrl) && hasCreds;

  const checkBookOrbitLibrary = useCallback(async () => {
    if (!appService || !useLibraryStore.getState().libraryLoaded) return;
    const { bookorbit } = useSettingsStore.getState().settings;
    if (!bookorbit?.enabled || !bookorbit.syncLibrary) return;
    if (!bookorbit.serverUrl || !((bookorbit.username && bookorbit.password) || bookorbit.apiKey)) {
      return;
    }

    try {
      await syncBookOrbitLibrary(appService);
    } catch (error) {
      console.error('BookOrbit library sync error:', error);
    }
  }, [appService]);

  // Auto-trigger on startup and whenever active BookOrbit sync configuration changes.
  useEffect(() => {
    if (!appService || !libraryLoaded || !isSyncConfigured) return;
    void checkBookOrbitLibrary();
  }, [appService, libraryLoaded, isSyncConfigured, libraryIdsKey, checkBookOrbitLibrary]);

  // Listen for explicit sync requests (settings form "Sync now" and toggle on).
  useEffect(() => {
    const handler = () => {
      void checkBookOrbitLibrary();
    };
    eventDispatcher.on('sync-bookorbit-library', handler);
    return () => eventDispatcher.off('sync-bookorbit-library', handler);
  }, [checkBookOrbitLibrary]);

  // Periodic background sync (only active when BookOrbit library sync is configured).
  useEffect(() => {
    if (!appService || !libraryLoaded || !isSyncConfigured) return;
    const intervalId = setInterval(() => {
      void checkBookOrbitLibrary();
    }, AUTO_CHECK_INTERVAL_MS);
    return () => clearInterval(intervalId);
  }, [appService, libraryLoaded, isSyncConfigured, checkBookOrbitLibrary]);

  return { checkBookOrbitLibrary };
}
