import { useEffect } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useSettingsStore } from '@/store/settingsStore';
import { mergeSyncedGlobalSettings, subscribeSettingsSync } from '@/utils/settingsSync';

/**
 * Adopt the settings other app windows save (#4580, #8532). Without this, a
 * window that loaded before another window changed a setting would write its
 * stale copy back on its next save.
 */
export const useSettingsSync = () => {
  const { envConfig } = useEnv();

  useEffect(() => {
    // One re-read at a time, in arrival order, so an older read never lands last.
    let adopting = Promise.resolve();
    let received = 0;
    const unlistenPromise = subscribeSettingsSync((payload) => {
      const turn = ++received;
      adopting = adopting
        .then(async () => {
          // A later broadcast re-reads the file this save is already in.
          const routine = !payload.cloudSyncProviders && !payload.forgottenConnection;
          if (routine && turn !== received) return;
          // Settings may not be loaded yet on this window; skip until they are.
          if (!useSettingsStore.getState().settings.globalViewSettings) return;
          const appService = await envConfig.getAppService();
          const fromDisk = await appService.loadSettings();
          const { settings, setSettings } = useSettingsStore.getState();
          setSettings(mergeSyncedGlobalSettings(settings, fromDisk, payload));
        })
        .catch((err) => console.warn('Failed to adopt settings saved by another window', err));
    });
    return () => {
      unlistenPromise.then((unlisten) => unlisten());
    };
  }, [envConfig]);
};
