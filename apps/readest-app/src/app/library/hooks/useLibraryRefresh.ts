import { useAuth } from '@/context/AuthContext';
import { useAppRouter } from '@/hooks/useAppRouter';
import { useABSSync } from '@/hooks/useABSSync';
import { useOPDSShelves } from '@/hooks/useOPDSShelves';
import { useOPDSSubscriptions } from '@/hooks/useOPDSSubscriptions';
import { usePullToRefresh } from '@/hooks/usePullToRefresh';
import { useBookOrbitLibrarySync, useGrimmoryLibrarySync } from '@/hooks/useServerLibrarySync';
import { useSettingsStore } from '@/store/settingsStore';
import { readBookshelves } from '@/services/bookshelves/state';
import { getActiveFileSyncBackends } from '@/services/sync/cloudSyncProvider';
import { navigateToLogin } from '@/utils/nav';

export function useLibraryRefresh(
  scroller: HTMLDivElement | null,
  pullLibrary: (fullRefresh?: boolean, verbose?: boolean) => Promise<void>,
) {
  const { user } = useAuth();
  const router = useAppRouter();
  const { checkOPDSSubscriptions } = useOPDSSubscriptions();
  const refreshOPDSShelves = useOPDSShelves();
  const { checkABSServers } = useABSSync();
  const { checkBookOrbitLibrary } = useBookOrbitLibrarySync();
  const { checkGrimmoryLibrary } = useGrimmoryLibrarySync();

  const refresh = async (fullRefresh: boolean) => {
    const { settings } = useSettingsStore.getState();
    const hasExternalSources =
      getActiveFileSyncBackends(settings).length > 0 ||
      settings.opdsCatalogs?.some((c) => !c.disabled && !c.deletedAt) ||
      readBookshelves(settings).some((shelf) => shelf.enabled && shelf.opds) ||
      settings.absServers?.some((s) => !s.disabled && !s.deletedAt) ||
      settings.kosync?.enabled ||
      settings.bookorbit?.enabled ||
      settings.grimmory?.enabled;
    if (!user && !hasExternalSources) {
      navigateToLogin(router);
      return;
    }
    await pullLibrary(fullRefresh, true);
    await checkOPDSSubscriptions(true);
    await refreshOPDSShelves();
    await checkABSServers();
    await checkBookOrbitLibrary();
    await checkGrimmoryLibrary();
  };

  usePullToRefresh(
    scroller,
    () => refresh(false),
    () => refresh(true),
  );
}
