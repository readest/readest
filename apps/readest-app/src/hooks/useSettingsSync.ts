import { useEffect } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useABSServerStore } from '@/store/absServerStore';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import { useCustomFontStore } from '@/store/customFontStore';
import { useCustomOPDSStore } from '@/store/customOPDSStore';
import { useCustomTextureStore } from '@/store/customTextureStore';
import { useCustomTranslatorStore } from '@/store/customTranslatorStore';
import { useCustomTTSStore } from '@/store/customTTSStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { STORED_THEME_KEYS, useThemeStore } from '@/store/themeStore';
import { resetFileSyncProviderCache } from '@/services/sync/file/providerRegistry';
import { saveViewSettings } from '@/helpers/settings';
import { useEinkMode } from '@/hooks/useEinkMode';
import type { SystemSettings } from '@/types/settings';
import { mergeSyncedGlobalSettings, subscribeSettingsSync } from '@/utils/settingsSync';

/**
 * Adopt the settings other app windows save (#4580, #8532). Without this, a
 * window that loaded before another window changed a setting would write its
 * stale copy back on its next save.
 */
export const useSettingsSync = () => {
  const { envConfig } = useEnv();
  const { applyEinkMode } = useEinkMode();

  // The theme is kept outside the settings. This event only comes from other windows.
  useEffect(() => {
    const handleStorage = ({ key }: StorageEvent) => {
      if (key && STORED_THEME_KEYS.includes(key)) useThemeStore.getState().loadStoredTheme();
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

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
          const merged = mergeSyncedGlobalSettings(settings, fromDisk, payload);
          // Connect and Disconnect clear the cached providers only in their own
          // window. A provider built here before still holds the old account's
          // tokens, so build them again from the keychain.
          if (payload.cloudSyncProviders) resetFileSyncProviderCache();
          setSettings(merged);
          // The language and E-Ink Mode show only once they are applied (#8546).
          const { uiLanguage, isEink } = merged.globalViewSettings;
          if (uiLanguage !== settings.globalViewSettings.uiLanguage) {
            useSettingsStore.getState().applyUILanguage(uiLanguage);
          }
          if (isEink !== settings.globalViewSettings.isEink) applyEinkMode(!!isEink);
          for (const key of ['isEink', 'isColorEink'] as const) {
            const value = merged.globalViewSettings[key];
            if (value === settings.globalViewSettings[key]) continue;
            for (const bookKey of useReaderStore.getState().bookKeys) {
              // In the book only: saving the settings again would go back and forth.
              await saveViewSettings(envConfig, bookKey, key, value, true).catch((err) =>
                console.warn("Failed to save an open book's E-Ink Mode", err),
              );
            }
          }
          // These stores save their own copy of a list back whole: reload the
          // ones whose list changed (#8548). The merge keeps unchanged lists.
          const changed = (key: keyof SystemSettings) => merged[key] !== settings[key];
          if (changed('globalViewSettings')) useReaderStore.getState().leaveOldDefaults();
          // First the stores that only copy their list, so none is left stale
          // while the font, texture and dictionary reloads read files.
          if (changed('opdsCatalogs')) {
            await useCustomOPDSStore.getState().loadCustomOPDSCatalogs(envConfig);
          }
          if (changed('absServers')) await useABSServerStore.getState().loadABSServers(envConfig);
          if (changed('customTranslators') || changed('translationPrompts')) {
            await useCustomTranslatorStore.getState().loadCustomTranslators(envConfig);
          }
          if (changed('customTTSServices')) {
            await useCustomTTSStore.getState().loadCustomTTSServices(envConfig);
          }
          if (changed('customDictionaries') || changed('dictionarySettings')) {
            await useCustomDictionaryStore.getState().loadCustomDictionaries(envConfig);
          }
          if (changed('customFonts'))
            await useCustomFontStore.getState().loadCustomFonts(envConfig);
          if (changed('customTextures')) {
            await useCustomTextureStore.getState().loadCustomTextures(envConfig);
          }
        })
        .catch((err) => console.warn('Failed to adopt settings saved by another window', err));
    });
    return () => {
      unlistenPromise.then((unlisten) => unlisten());
    };
  }, [envConfig, applyEinkMode]);
};
