import { useCallback, useEffect } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useLibraryStore } from '@/store/libraryStore';
import { useOPDSShelfStore } from '@/store/opdsShelfStore';
import { useSettingsStore } from '@/store/settingsStore';
import { AUTO_CHECK_INTERVAL_MS } from '@/services/opds/types';

/** Keeps the catalog lists on the bookshelf up to date while the library is open (#8688). */
export function useOPDSShelves() {
  const { appService } = useEnv();
  const libraryLoaded = useLibraryStore((s) => s.libraryLoaded);
  const bookshelves = useSettingsStore((s) => s.settings.bookshelves);
  const refresh = useOPDSShelfStore((s) => s.refresh);

  // Also when the shelves change: one may be new here from another device, or turned on.
  useEffect(() => {
    if (!appService || !libraryLoaded) return;
    const check = () => void refresh(appService);
    check();
    const intervalId = setInterval(check, AUTO_CHECK_INTERVAL_MS);
    return () => clearInterval(intervalId);
  }, [appService, libraryLoaded, bookshelves, refresh]);

  return useCallback(
    async () => (appService ? refresh(appService, true) : undefined),
    [appService, refresh],
  );
}
