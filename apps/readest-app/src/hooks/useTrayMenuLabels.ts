import { useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import i18n from '@/i18n/i18n';
import { useEnv } from '@/context/EnvContext';

// Not the useTranslation hook: Providers renders before react-i18next is
// set up, and that hook changes its hook count once it is, which crashes the
// app. The detected language and its strings arrive after the first render.
const _ = (key: string) => i18n.t(key, { defaultValue: key });

/**
 * Gives the Windows tray menu its labels in the UI language (#8727). The menu
 * is native and the shell can't read the translations, so it shows English
 * until they are sent, and again whenever the UI language changes.
 */
export function useTrayMenuLabels() {
  const { appService } = useEnv();

  useEffect(() => {
    if (!appService?.isWindowsApp) return;
    const update = () => {
      invoke('set_tray_labels', { show: _('Show Readest'), quit: _('Quit Readest') }).catch(
        () => {},
      );
    };
    update();
    i18n.on('languageChanged', update);
    i18n.on('loaded', update);
    return () => {
      i18n.off('languageChanged', update);
      i18n.off('loaded', update);
    };
  }, [appService?.isWindowsApp]);
}
