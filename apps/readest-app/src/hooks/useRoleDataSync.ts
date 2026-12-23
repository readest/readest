import { useEffect } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import { initRoleDataSync } from '@/services/tts/roleDataFile';

// Boot-load the global character table registry and adopt saves from other
// windows, mirroring useSettingsSync.
export const useRoleDataWindowSync = () => {
  const { envConfig } = useEnv();

  useEffect(() => {
    if (!envConfig || typeof envConfig.getAppService !== 'function') return;
    void useTTSRoleStore.getState().loadGlobalData(envConfig);
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void initRoleDataSync(() => {
      void useTTSRoleStore.getState().reloadGlobalData(envConfig);
    }).then((fn) => {
      if (cancelled) fn?.();
      else unlisten = fn ?? undefined;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [envConfig]);
};
