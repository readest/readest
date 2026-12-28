import { useEffect } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useSettingsStore } from '@/store/settingsStore';
import { useCustomFontStore } from '@/store/customFontStore';
import { useWindowActiveChanged } from '@/app/reader/hooks/useWindowActiveChanged';

/**
 * Lists the fonts of `settings.fontFolders` in the font store, and reads the
 * folders again when the app comes back, for fonts other apps added or removed.
 * Mount once per window.
 */
export const useFontFolders = () => {
  const { appService } = useEnv();
  const folders = useSettingsStore((s) => s.settings.fontFolders);

  const scan = () => {
    if (appService && folders) {
      void useCustomFontStore.getState().scanFontFolders(appService, folders);
    }
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(scan, [appService, folders]);
  useWindowActiveChanged((isActive) => {
    if (isActive) scan();
  });
};
