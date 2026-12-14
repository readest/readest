import { type RefObject, useRef } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useAppRouter } from '@/hooks/useAppRouter';
import { useABSSync } from '@/hooks/useABSSync';
import { useBookOrbitLibrarySync } from '@/hooks/useBookOrbitLibrarySync';
import { useOPDSSubscriptions } from '@/hooks/useOPDSSubscriptions';
import { usePullToRefresh } from '@/hooks/usePullToRefresh';
import { useSettingsStore } from '@/store/settingsStore';
import { getActiveFileSyncBackends } from '@/services/sync/cloudSyncProvider';
import { navigateToLogin } from '@/utils/nav';

export function useLibraryRefresh(
  scrollRef: RefObject<HTMLDivElement | null>,
  pullLibrary: (fullRefresh?: boolean, verbose?: boolean) => Promise<void>,
) {
  const { user } = useAuth();
  const router = useAppRouter();
  const { checkOPDSSubscriptions } = useOPDSSubscriptions();
  const { checkABSServers } = useABSSync();
  const { checkBookOrbitLibrary } = useBookOrbitLibrarySync();

  const refresh = async (fullRefresh: boolean) => {
    const { settings } = useSettingsStore.getState();
    const hasExternalSources =
      getActiveFileSyncBackends(settings).length > 0 ||
      settings.opdsCatalogs?.some((c) => !c.disabled && !c.deletedAt) ||
      settings.absServers?.some((s) => !s.disabled && !s.deletedAt) ||
      settings.kosync?.enabled ||
      settings.bookorbit?.enabled;
    if (!user && !hasExternalSources) {
      navigateToLogin(router);
      return;
    }
    await pullLibrary(fullRefresh, true).catch((err) =>
      console.warn('[LibraryRefresh] pullLibrary failed:', err),
    );
    await checkOPDSSubscriptions(true).catch((err) =>
      console.warn('[LibraryRefresh] checkOPDSSubscriptions failed:', err),
    );
    await checkABSServers().catch((err) =>
      console.warn('[LibraryRefresh] checkABSServers failed:', err),
    );
    await checkBookOrbitLibrary().catch((err) =>
      console.warn('[LibraryRefresh] checkBookOrbitLibrary failed:', err),
    );
  };

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  usePullToRefresh(
    scrollRef,
    () => refreshRef.current(false),
    () => refreshRef.current(true),
  );
}
