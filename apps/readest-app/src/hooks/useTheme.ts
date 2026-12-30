import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useThemeStore } from '@/store/themeStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useSafeAreaInsets } from './useSafeAreaInsets';
import { applyCustomTheme, Palette, ThemeScope } from '@/styles/themes';
import { getStatusBarHeight, setSystemUIVisibility } from '@/utils/bridge';
import { getOverlayerBlendMode, getOverlayerOpacity } from '@/utils/style';
import { getOSPlatform } from '@/utils/misc';
import { isStatusBarHiddenBySystem } from '@/utils/insets';

type UseThemeProps = {
  systemUIVisible?: boolean;
  /**
   * Whether Android's navigation buttons show, on a device that navigates with
   * them (#9231). Every page shows them; the reader only with its toolbars.
   */
  navigationBarVisible?: boolean;
  appThemeColor?: keyof Palette;
  /**
   * Which page's theme this route paints (issue #5945). Only the reader owns
   * its own scope; the library, OPDS, player, auth and user pages all share
   * the library's so no route paints a third look.
   */
  themeScope?: ThemeScope;
};

export const useTheme = ({
  systemUIVisible = true,
  navigationBarVisible = true,
  appThemeColor = 'base-100',
  themeScope = 'library',
}: UseThemeProps = {}) => {
  const { appService } = useEnv();
  const { settings } = useSettingsStore();
  const isEink = settings?.globalViewSettings?.isEink;
  const isColorEink = settings?.globalViewSettings?.isColorEink;
  const isBwEink = isEink && !isColorEink;
  const highlightOpacity = settings?.globalViewSettings?.highlightOpacity ?? 0.4;
  const {
    themeColor,
    isDarkMode,
    showSystemUI,
    dismissSystemUI,
    updateAppTheme,
    setStatusBarHeight,
    systemUIAlwaysHidden,
    isIPhoneDuo,
    navigationBarInsets,
    setSystemUIAlwaysHidden,
    setThemeScope,
    ambientIsDarkMode,
    getScopedTheme,
  } = useThemeStore();
  // The app opens on the library, also when it is closed from a book.
  const { themeMode: launchMode } = getScopedTheme('library');
  const launchTheme =
    launchMode === 'ambient' ? (ambientIsDarkMode ? 'dark' : 'light') : launchMode;
  const { onUpdateInsets } = useSafeAreaInsets();
  // The reader sends its own request as its toolbars toggle; the ones below
  // only have to agree with it.
  const navigationBarVisibleRef = useRef(navigationBarVisible);
  navigationBarVisibleRef.current = navigationBarVisible;

  // Point the store at this route's scope. `themeColor`/`isDarkMode` below
  // are the resolved values for whichever scope is active, so the data-theme
  // effect repaints for free when the user moves between library and reader.
  useEffect(() => {
    setThemeScope(themeScope);
  }, [themeScope, setThemeScope]);

  // Pages are laid out beside the navigation buttons; the reader keeps the
  // whole screen, so showing them over it never reflows the book. The layout
  // is in globals.css.
  useLayoutEffect(() => {
    if (!navigationBarInsets) return;
    const { right, bottom, left } = navigationBarInsets;
    const root = document.documentElement;
    root.style.setProperty('--navigation-bar-right', `${right}px`);
    root.style.setProperty('--navigation-bar-bottom', `${bottom}px`);
    root.style.setProperty('--navigation-bar-left', `${left}px`);
    root.style.setProperty(
      '--navigation-bar-color',
      `var(--color-${isEink ? 'base-100' : themeScope === 'reader' ? 'base-200' : appThemeColor})`,
    );
    if (navigationBarVisible) {
      root.dataset['navigationBar'] = themeScope === 'reader' ? 'over' : 'beside';
    }
    return () => {
      delete root.dataset['navigationBar'];
      root.style.removeProperty('--navigation-bar-right');
      root.style.removeProperty('--navigation-bar-bottom');
      root.style.removeProperty('--navigation-bar-left');
      root.style.removeProperty('--navigation-bar-color');
    };
  }, [navigationBarInsets, navigationBarVisible, themeScope, appThemeColor, isEink]);

  useEffect(() => {
    if (appService?.isAndroidApp) {
      getStatusBarHeight().then((res) => {
        if (res.height && res.height > 0) {
          setStatusBarHeight(res.height / window.devicePixelRatio);
        }
      });
      handleSystemUIVisibility(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appService?.isAndroidApp]);

  const handleSystemUIVisibility = useCallback(
    (updateInsets = false) => {
      if (!appService?.isMobileApp) return;

      // iPhone Duo's rule sets systemUIAlwaysHidden and calls this in one tick,
      // so read it fresh there; other devices keep the render's value.
      const state = useThemeStore.getState();
      const alwaysHidden = state.isIPhoneDuo ? state.systemUIAlwaysHidden : systemUIAlwaysHidden;
      const visible = !!(systemUIVisible && !alwaysHidden);
      if (visible) {
        showSystemUI();
      } else {
        dismissSystemUI();
      }
      setSystemUIVisibility({
        visible,
        navigationBarVisible: navigationBarVisibleRef.current,
        darkMode: isDarkMode,
        launchTheme,
      }).then(() => {
        // iPhone Duo's status bar carries a side safe-area inset of its own
        // (its strip), so re-read the insets for the new state. Other iOS
        // devices never did, and a re-read would change their top inset.
        if (updateInsets || useThemeStore.getState().isIPhoneDuo) {
          onUpdateInsets();
        }
      });
    },
    // The native side can only show the navigation buttons once it knows them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [appService, isDarkMode, launchTheme, systemUIVisible, !!navigationBarInsets],
  );

  useEffect(() => {
    if (appService?.isMobileApp) {
      handleSystemUIVisibility();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handleSystemUIVisibility]);

  useEffect(() => {
    if (!appService?.isMobileApp) return;

    handleSystemUIVisibility();
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        handleSystemUIVisibility();
      }
    };
    // iPhone Duo: a status bar is hidden by the system only in a compact-height
    // window (its cover display, not the 669pt inner one). innerHeight can still
    // be stale when the orientation event fires; the resize that follows
    // re-evaluates, and covers folding between two landscape displays, which
    // fires no orientation event.
    const updateDuoStatusBarRule = () => {
      const hidden = isStatusBarHiddenBySystem(screen.orientation?.type, window.innerHeight);
      if (hidden === useThemeStore.getState().systemUIAlwaysHidden) return;
      setSystemUIAlwaysHidden(hidden);
      handleSystemUIVisibility();
    };
    const handleOrientationChange = () => {
      if (appService?.isIOSApp && getOSPlatform() === 'ios') {
        if (isIPhoneDuo) {
          updateDuoStatusBarRule();
          return;
        }
        // FIXME: This is a workaround for iPhone apps where the system UI is not visible in landscape mode
        // when the app is in fullscreen mode until we find a better solution to override the prefersStatusBarHidden
        // in the ViewController. Note that screen.orientation.type is not abailable in iOS before 16.4.
        const systemUIAlwaysHidden = screen.orientation?.type.includes('landscape');
        setSystemUIAlwaysHidden(systemUIAlwaysHidden);
        handleSystemUIVisibility();
      }
    };
    const handleResize = () => {
      if (isIPhoneDuo && appService?.isIOSApp && getOSPlatform() === 'ios') {
        updateDuoStatusBarRule();
      }
    };
    handleResize();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    screen.orientation?.addEventListener('change', handleOrientationChange);
    window.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      screen.orientation?.removeEventListener('change', handleOrientationChange);
      window.removeEventListener('resize', handleResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handleSystemUIVisibility, isIPhoneDuo]);

  useEffect(() => {
    // The open windows share the stored list: leave it until the settings are loaded.
    if (!settings.globalReadSettings) return;
    const customThemes = settings.globalReadSettings.customThemes ?? [];
    customThemes.forEach((customTheme) => {
      applyCustomTheme(customTheme);
    });
    localStorage.setItem('customThemes', JSON.stringify(customThemes));
  }, [settings.globalReadSettings?.customThemes]);

  useEffect(() => {
    updateAppTheme(isEink ? 'base-100' : appThemeColor);
  }, [isEink, appThemeColor, updateAppTheme]);

  useEffect(() => {
    const colorScheme = isDarkMode ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', `${themeColor}-${colorScheme}`);
    document.documentElement.style.setProperty('color-scheme', colorScheme);
    // Re-resolve the active key (an open panel's, if any) in the new palette.
    updateAppTheme();
    document.documentElement.style.setProperty('--scroll-bg-opacity', isBwEink ? '1.0' : '0.5');
    document.documentElement.style.setProperty(
      '--overlayer-highlight-opacity',
      String(getOverlayerOpacity({ isBwEink: !!isBwEink, highlightOpacity })),
    );
    // The global default assumes a page painted in the theme colors. Books that
    // keep their own page (PDFs, comics) override it per view in FoliateViewer.
    document.documentElement.style.setProperty(
      '--overlayer-highlight-blend-mode',
      getOverlayerBlendMode({ isDarkMode, isBwEink: !!isBwEink }),
    );
    document.documentElement.style.setProperty(
      '--bg-texture-blend-mode',
      isDarkMode ? 'lighten' : 'multiply',
    );
  }, [
    themeColor,
    isDarkMode,
    isBwEink,
    highlightOpacity,
    updateAppTheme,
    settings.globalReadSettings?.customThemes,
  ]);

  return { onUpdateInsets };
};
