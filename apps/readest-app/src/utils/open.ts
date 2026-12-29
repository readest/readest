import { openUrl } from '@tauri-apps/plugin-opener';
import { isTauriAppPlatform } from '@/services/environment';
import { useSettingsStore } from '@/store/settingsStore';

/**
 * Open an external URL in the system browser. On Tauri the in-app webview
 * ignores `target="_blank"`, so route through the opener plugin; on web fall
 * back to `window.open`. Unlike `interceptWindowOpen`, this works without the
 * reader-scoped `window.open` override being installed.
 */
export const openExternalUrl = (url: string, openWith?: 'inAppBrowser') => {
  if (isTauriAppPlatform()) {
    void openUrl(url, openWith).catch((err) =>
      console.warn('Failed to open external URL', url, err),
    );
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
};

/**
 * Follow a link in a book, a note or a dictionary. With Open Links in App on, a
 * web link opens over the reader: in Custom Tabs on Android, in
 * SFSafariViewController on iOS (which throws on other schemes). Desktop has
 * neither and opens the system browser.
 */
export const openReadingLink = (url: string) => {
  const { openLinksInApp } = useSettingsStore.getState().settings;
  openExternalUrl(url, openLinksInApp && /^https?:/i.test(url) ? 'inAppBrowser' : undefined);
};

export const interceptWindowOpen = () => {
  const windowOpen = window.open;
  globalThis.open = function (
    url?: string | URL,
    target?: string,
    features?: string,
  ): Window | null {
    if (isTauriAppPlatform()) {
      openUrl(url?.toString() || '');
      return null;
    } else {
      return windowOpen(url, target, features);
    }
  };
};
