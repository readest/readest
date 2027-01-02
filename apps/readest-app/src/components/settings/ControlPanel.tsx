import React, { useEffect, useRef, useState } from 'react';
import { MdOutlineScreenRotation } from 'react-icons/md';
import { IoPhoneLandscapeOutline, IoPhonePortraitOutline } from 'react-icons/io5';
import { invoke } from '@tauri-apps/api/core';
import { useEnv } from '@/context/EnvContext';
import { useReaderStore } from '@/store/readerStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useBookDataStore } from '@/store/bookDataStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useResetViewSettings } from '@/hooks/useResetSettings';
import { useEinkMode } from '@/hooks/useEinkMode';
import { getStyles } from '@/utils/style';
import { getMaxInlineSize } from '@/utils/config';
import { lockScreenOrientation } from '@/utils/bridge';
import { saveSysSettings, saveViewSettings } from '@/helpers/settings';
import { ImageViewerGesture, PageTurnStyle } from '@/types/book';
import { SettingsPanelPanelProp } from './SettingsDialog';
import { getOfferedQuickActions } from '@/app/reader/components/annotator/AnnotationTools';
import { applyPageTurnAttributes } from '@/app/reader/hooks/useCapturedTurn';
import { resolveImageViewerGesture } from '@/app/reader/utils/iframeEventHandlers';
import { isTauriAppPlatform } from '@/services/environment';
import { DEFAULT_SYSTEM_SETTINGS } from '@/services/constants';
import {
  BoxedList,
  NavigationRow,
  SettingsRow,
  SettingsSelect,
  SettingsSwitchRow,
} from './primitives';
import NumberInput from './NumberInput';
import PageTurnerSettings from './PageTurnerSettings';
import AnnotationToolbarCustomizer from './AnnotationToolbarCustomizer';
import { DEFAULT_ANNOTATION_TOOLBAR_ITEMS } from '@/utils/annotationToolbar';
import { canShareText } from '@/utils/share';
import { useEinkRefreshSupported } from '@/hooks/useEinkRefreshSupported';
import { optInTelemetry, optOutTelemetry } from '@/utils/telemetry';
import KeyboardShortcutsSettings from './KeyboardShortcutsSettings';
import CoverScreenSettings from './CoverScreenSettings';

// Mirrors `TraySettings` in src-tauri/src/windows/tray.rs.
type TraySettings = {
  trayIcon: boolean;
  closeToTray: boolean;
  launchAtSignIn: boolean;
  startInTray: boolean;
};

const ControlPanel: React.FC<SettingsPanelPanelProp> = ({ bookKey, onRegisterReset }) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { getView, getViews, getViewSettings, recreateViewer } = useReaderStore();
  const { getBookData } = useBookDataStore();
  const { settings } = useSettingsStore();
  const { applyEinkMode } = useEinkMode();
  const bookData = getBookData(bookKey);
  const viewSettings = getViewSettings(bookKey) || settings.globalViewSettings;

  const [isScrolledMode, setScrolledMode] = useState(viewSettings.scrolled);
  const [noContinuousScroll, setNoContinuousScroll] = useState(viewSettings.noContinuousScroll);
  const [scrollingOverlap, setScrollingOverlap] = useState(viewSettings.scrollingOverlap);
  const [overlapLines, setOverlapLines] = useState(viewSettings.overlapLines ?? 0);
  const [hideScrollbar, setHideScrollbar] = useState(viewSettings.hideScrollbar || false);
  const [showPaginationButtons, setShowPaginationButtons] = useState(
    viewSettings.showPaginationButtons,
  );
  const [stablePageNumbers, setStablePageNumbers] = useState(
    viewSettings.stablePageNumbers ?? true,
  );
  const [isDisableClick, setIsDisableClick] = useState(viewSettings.disableClick);
  const [isDisableSwipe, setIsDisableSwipe] = useState(viewSettings.disableSwipe);
  const [isDisableLongPressSelect, setIsDisableLongPressSelect] = useState(
    viewSettings.disableLongPressSelect ?? false,
  );
  const [disablePullDownToBookmark, setDisablePullDownToBookmark] = useState(
    viewSettings.disablePullDownToBookmark ?? false,
  );
  const [fullscreenClickArea, setFullscreenClickArea] = useState(viewSettings.fullscreenClickArea);
  const [swapClickArea, setSwapClickArea] = useState(viewSettings.swapClickArea);
  const [isDisableDoubleClick, setIsDisableDoubleClick] = useState(viewSettings.disableDoubleClick);
  const [imageViewerGesture, setImageViewerGesture] = useState(
    resolveImageViewerGesture(viewSettings, !!bookData?.isFixedLayout),
  );
  const [enableAnnotationQuickActions, setEnableAnnotationQuickActions] = useState(
    viewSettings.enableAnnotationQuickActions,
  );
  const [annotationQuickAction, setAnnotationQuickAction] = useState(
    viewSettings.annotationQuickAction,
  );
  const [keepSelectionAfterLookup, setKeepSelectionAfterLookup] = useState(
    viewSettings.keepSelectionAfterLookup,
  );
  const [copyToNotebook, setCopyToNotebook] = useState(viewSettings.copyToNotebook);
  const [copyWithCitation, setCopyWithCitation] = useState(viewSettings.copyWithCitation);
  const [showInstantDrawButton, setShowInstantDrawButton] = useState(
    viewSettings.showInstantDrawButton,
  );
  const [showToolbarCustomizer, setShowToolbarCustomizer] = useState(false);
  const [showKeyboardShortcuts, setShowKeyboardShortcuts] = useState(false);
  const [animated, setAnimated] = useState(viewSettings.animated);
  const [pageTurnStyle, setPageTurnStyle] = useState(viewSettings.pageTurnStyle || 'push');
  const [isEink, setIsEink] = useState(viewSettings.isEink);
  const [isColorEink, setIsColorEink] = useState(viewSettings.isColorEink);
  const [einkAutoRefreshInterval, setEinkAutoRefreshInterval] = useState(
    viewSettings.einkAutoRefreshInterval,
  );
  // Whether this device exposes a full-refresh mechanism we can drive. The
  // "Auto Full Refresh" row is only offered when true, so it never appears on
  // panels (or phones) where the deep refresh silently does nothing.
  const einkRefreshSupported = useEinkRefreshSupported();
  const [alwaysShowStatusBar, setAlwaysShowStatusBar] = useState(settings.alwaysShowStatusBar);
  const [autoScreenBrightness, setAutoScreenBrightness] = useState(settings.autoScreenBrightness);
  const [swipeBrightnessGesture, setSwipeBrightnessGesture] = useState(
    settings.swipeBrightnessGesture,
  );
  const [screenOrientation, setScreenOrientation] = useState(viewSettings.screenOrientation);
  const [screenWakeLock, setScreenWakeLock] = useState(settings.screenWakeLock);
  const [ttsScreenWakeLock, setTtsScreenWakeLock] = useState(settings.ttsScreenWakeLock);
  const [openLinksInApp, setOpenLinksInApp] = useState(settings.openLinksInApp);
  const [autohideCursor, setAutohideCursor] = useState(settings.autohideCursor);
  const [gamepadEnabled, setGamepadEnabled] = useState(settings.gamepadEnabled);
  const [explorerThumbnails, setExplorerThumbnails] = useState(false);
  const [explorerThumbnailsBusy, setExplorerThumbnailsBusy] = useState(true);
  const [explorerThumbnailsError, setExplorerThumbnailsError] = useState(false);

  useEffect(() => {
    if (!appService?.isWindowsApp) return;
    let cancelled = false;
    invoke<boolean>('get_explorer_thumbnails_enabled')
      .then((enabled) => {
        if (!cancelled) {
          setExplorerThumbnails(enabled);
          setExplorerThumbnailsBusy(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setExplorerThumbnailsError(true);
          setExplorerThumbnailsBusy(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [appService?.isWindowsApp]);

  // Kept in the registry, not settings.json: the shell reads them at launch,
  // before any page loads (#8727).
  const [tray, setTray] = useState<TraySettings>({
    trayIcon: false,
    closeToTray: false,
    launchAtSignIn: false,
    startInTray: false,
  });
  // Disabled until the saved values are read: a write sends all four.
  const [trayBusy, setTrayBusy] = useState(true);
  const [trayError, setTrayError] = useState<'load' | 'save' | null>(null);

  useEffect(() => {
    if (!appService?.isWindowsApp) return;
    let cancelled = false;
    invoke<TraySettings>('get_tray_settings')
      .then((settings) => {
        if (cancelled) return;
        setTray(settings);
        setTrayBusy(false);
      })
      .catch(() => {
        if (!cancelled) setTrayError('load');
      });
    return () => {
      cancelled = true;
    };
  }, [appService?.isWindowsApp]);

  const updateTray = async (changes: Partial<TraySettings>) => {
    const settings = { ...tray, ...changes };
    setTrayBusy(true);
    setTrayError(null);
    try {
      await invoke('set_tray_settings', { settings });
      setTray(settings);
    } catch {
      setTrayError('save');
    } finally {
      setTrayBusy(false);
    }
  };

  const toggleExplorerThumbnails = async () => {
    setExplorerThumbnailsBusy(true);
    setExplorerThumbnailsError(false);
    try {
      await invoke('set_explorer_thumbnails_enabled', { enabled: !explorerThumbnails });
      setExplorerThumbnails(!explorerThumbnails);
    } catch {
      setExplorerThumbnailsError(true);
    } finally {
      setExplorerThumbnailsBusy(false);
    }
  };
  const [reverseWheelPaging, setReverseWheelPaging] = useState(settings.reverseWheelPaging);
  const [hideBookshelfPageButtons, setHideBookshelfPageButtons] = useState(
    settings.hideBookshelfPageButtons,
  );
  const [allowScript, setAllowScript] = useState(viewSettings.allowScript);
  const [isAutoCheckUpdates, setIsAutoCheckUpdates] = useState(settings.autoCheckUpdates);
  const [isNightlyChannel, setIsNightlyChannel] = useState(settings.updateChannel === 'nightly');
  const [isTelemetryEnabled, setIsTelemetryEnabled] = useState(settings.telemetryEnabled);

  const resetToDefaults = useResetViewSettings();
  const pageTurnerResetRef = useRef<() => void>(() => {});
  const canShare = canShareText(appService);

  // The layered styles need an engine with full View Transitions support or
  // the Tauri captured-turn fallback; engines like iOS 18 WebKit crash on
  // the VT turns, so on the web they only get Push (readest#555).
  const turnStyleOptions = [
    { value: 'push', label: _('Push') },
    ...(appService?.supportsViewTransitionGroup || isTauriAppPlatform()
      ? [
          { value: 'slide', label: _('Slide') },
          { value: 'curl', label: _('Page Curl') },
        ]
      : []),
    // Only the captured and native turns draw the flip.
    ...(isTauriAppPlatform() ? [{ value: 'flip', label: _('Page Flip') }] : []),
  ];
  // On the web a synced flip turns as a curl.
  const shownTurnStyle = pageTurnStyle === 'flip' && !isTauriAppPlatform() ? 'curl' : pageTurnStyle;

  const einkAutoRefreshIntervalOptions = [
    { value: '0', label: _('Off') },
    { value: '5', label: _('Every 5 pages') },
    { value: '10', label: _('Every 10 pages') },
    { value: '15', label: _('Every 15 pages') },
    { value: '20', label: _('Every 20 pages') },
  ];
  // A synced value outside the offered set (written by another/newer client) has
  // no matching <option>, so the controlled select would resolve selectedIndex -1
  // and render blank, hiding the active interval. Surface it as an extra option —
  // shown, never rewritten — so the display still matches what noteEinkPageTurn
  // actually reads, without coercing or destroying the stored value.
  const currentInterval = String(einkAutoRefreshInterval);
  const einkAutoRefreshIntervalChoices = einkAutoRefreshIntervalOptions.some(
    (opt) => opt.value === currentInterval,
  )
    ? einkAutoRefreshIntervalOptions
    : [...einkAutoRefreshIntervalOptions, { value: currentInterval, label: currentInterval }];
  const handleReset = () => {
    resetToDefaults({
      scrolled: setScrolledMode,
      noContinuousScroll: setNoContinuousScroll,
      scrollingOverlap: setScrollingOverlap,
      overlapLines: setOverlapLines,
      hideScrollbar: setHideScrollbar,
      showPaginationButtons: setShowPaginationButtons,
      stablePageNumbers: setStablePageNumbers,
      disableClick: setIsDisableClick,
      disableSwipe: setIsDisableSwipe,
      disableLongPressSelect: setIsDisableLongPressSelect,
      disablePullDownToBookmark: setDisablePullDownToBookmark,
      swapClickArea: setSwapClickArea,
      animated: setAnimated,
      pageTurnStyle: setPageTurnStyle,
      isEink: setIsEink,
      einkAutoRefreshInterval: setEinkAutoRefreshInterval,
      allowScript: setAllowScript,
      fullscreenClickArea: setFullscreenClickArea,
      disableDoubleClick: setIsDisableDoubleClick,
      enableAnnotationQuickActions: setEnableAnnotationQuickActions,
      keepSelectionAfterLookup: setKeepSelectionAfterLookup,
      copyToNotebook: setCopyToNotebook,
      copyWithCitation: setCopyWithCitation,
      showInstantDrawButton: setShowInstantDrawButton,
    });
    saveViewSettings(
      envConfig,
      bookKey,
      'annotationToolbarItems',
      DEFAULT_ANNOTATION_TOOLBAR_ITEMS,
      false,
      true,
    );
    saveViewSettings(envConfig, bookKey, 'annotationToolbarMoreItems', [], false, false);
    if (appService?.hasUpdater) {
      const { autoCheckUpdates = true, updateChannel = 'stable' } = DEFAULT_SYSTEM_SETTINGS;
      saveSysSettings(envConfig, 'autoCheckUpdates', autoCheckUpdates);
      saveSysSettings(envConfig, 'updateChannel', updateChannel);
      setIsAutoCheckUpdates(autoCheckUpdates);
      setIsNightlyChannel(updateChannel === 'nightly');
    }
    pageTurnerResetRef.current();
    // Keyboard/mouse bindings are NOT reset here — they are device-local and
    // have their own "Reset all" inside the Keyboard Shortcuts sub-page.
  };

  useEffect(() => {
    onRegisterReset(handleReset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (isScrolledMode === viewSettings.scrolled) return;
    saveViewSettings(envConfig, bookKey, 'scrolled', isScrolledMode);
    getView(bookKey)?.renderer.setAttribute('flow', isScrolledMode ? 'scrolled' : 'paginated');
    getView(bookKey)?.renderer.setAttribute(
      'max-inline-size',
      `${getMaxInlineSize(viewSettings)}px`,
    );
    getView(bookKey)?.renderer.setStyles?.(getStyles(viewSettings!));
    // `scrolled` decides which engine owns a swipe, so it has to push the turn
    // attributes through like every other input to that decision. Left stale,
    // the paginator keeps `turn-style`/no `no-swipe` from scroll flow and
    // animates the swipe itself while the interceptor — which recomputes
    // eligibility live — runs a captured turn over the top: three pages slide.
    applyTurnAttributes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isScrolledMode]);

  useEffect(() => {
    if (noContinuousScroll === viewSettings.noContinuousScroll) return;
    saveViewSettings(envConfig, bookKey, 'noContinuousScroll', noContinuousScroll);
    if (noContinuousScroll) {
      getView(bookKey)?.renderer.setAttribute('no-continuous-scroll', '');
    } else {
      getView(bookKey)?.renderer.removeAttribute('no-continuous-scroll');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noContinuousScroll]);

  useEffect(() => {
    if (hideScrollbar === (viewSettings.hideScrollbar || false)) return;
    saveViewSettings(envConfig, bookKey, 'hideScrollbar', hideScrollbar, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hideScrollbar]);

  useEffect(() => {
    if (scrollingOverlap === viewSettings.scrollingOverlap) return;
    saveViewSettings(envConfig, bookKey, 'scrollingOverlap', scrollingOverlap, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollingOverlap]);

  useEffect(() => {
    if (overlapLines === (viewSettings.overlapLines ?? 0)) return;
    saveViewSettings(envConfig, bookKey, 'overlapLines', overlapLines, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overlapLines]);

  useEffect(() => {
    if (showPaginationButtons === viewSettings.showPaginationButtons) return;
    saveViewSettings(
      envConfig,
      bookKey,
      'showPaginationButtons',
      showPaginationButtons,
      false,
      false,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showPaginationButtons]);

  useEffect(() => {
    if (stablePageNumbers === (viewSettings.stablePageNumbers ?? true)) return;
    saveViewSettings(envConfig, bookKey, 'stablePageNumbers', stablePageNumbers, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stablePageNumbers]);

  useEffect(() => {
    if (isDisableClick === viewSettings.disableClick) return;
    saveViewSettings(envConfig, bookKey, 'disableClick', isDisableClick, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDisableClick]);

  // The renderer reads `turn-style`/`no-swipe` at touchmove/touchend time, so
  // settings changes have to push the attributes through immediately rather
  // than waiting for the next recreateViewer pass.
  const applyTurnAttributes = () => {
    const view = getView(bookKey);
    const freshSettings = getViewSettings(bookKey);
    if (view && freshSettings) {
      applyPageTurnAttributes(view, freshSettings, !!bookData?.isFixedLayout);
    }
  };

  useEffect(() => {
    if (isDisableSwipe === viewSettings.disableSwipe) return;
    saveViewSettings(envConfig, bookKey, 'disableSwipe', isDisableSwipe, false, false);
    applyTurnAttributes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDisableSwipe]);

  useEffect(() => {
    if (isDisableLongPressSelect === (viewSettings.disableLongPressSelect ?? false)) return;
    saveViewSettings(
      envConfig,
      bookKey,
      'disableLongPressSelect',
      isDisableLongPressSelect,
      false,
      false,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDisableLongPressSelect]);

  useEffect(() => {
    if (disablePullDownToBookmark === (viewSettings.disablePullDownToBookmark ?? false)) return;
    saveViewSettings(
      envConfig,
      bookKey,
      'disablePullDownToBookmark',
      disablePullDownToBookmark,
      false,
      false,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disablePullDownToBookmark]);

  useEffect(() => {
    if (isDisableDoubleClick === viewSettings.disableDoubleClick) return;
    saveViewSettings(envConfig, bookKey, 'disableDoubleClick', isDisableDoubleClick, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDisableDoubleClick]);

  useEffect(() => {
    if (fullscreenClickArea === viewSettings.fullscreenClickArea) return;
    saveViewSettings(envConfig, bookKey, 'fullscreenClickArea', fullscreenClickArea, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fullscreenClickArea]);

  useEffect(() => {
    if (swapClickArea === viewSettings.swapClickArea) return;
    saveViewSettings(envConfig, bookKey, 'swapClickArea', swapClickArea, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [swapClickArea]);

  useEffect(() => {
    if (animated === viewSettings.animated) return;
    saveViewSettings(envConfig, bookKey, 'animated', animated, false, false);
    // Mesh-curl eligibility depends on `animated`.
    applyTurnAttributes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animated]);

  useEffect(() => {
    if (animated && !isEink) {
      getView(bookKey)?.renderer.setAttribute('animated', '');
    } else {
      getView(bookKey)?.renderer.removeAttribute('animated');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animated, isEink]);

  useEffect(() => {
    if (pageTurnStyle === (viewSettings.pageTurnStyle || 'push')) return;
    saveViewSettings(envConfig, bookKey, 'pageTurnStyle', pageTurnStyle, false, false);
    applyTurnAttributes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageTurnStyle]);

  useEffect(() => {
    if (isEink === viewSettings.isEink) return;
    const saveEink = async () => {
      await saveViewSettings(envConfig, bookKey, 'isEink', isEink);
      // Captured turns are off in e-ink mode. A global save reaches this book
      // after the ones before it, so refresh once the save is done.
      applyTurnAttributes();
    };
    saveEink();
    if (isEink) {
      getView(bookKey)?.renderer.setAttribute('eink', '');
    } else {
      getView(bookKey)?.renderer.removeAttribute('eink');
    }
    applyEinkMode(isEink);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEink]);

  useEffect(() => {
    if (isColorEink === viewSettings.isColorEink) return;
    saveViewSettings(envConfig, bookKey, 'isColorEink', isColorEink);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isColorEink]);

  useEffect(() => {
    if (einkAutoRefreshInterval === viewSettings.einkAutoRefreshInterval) return;
    saveViewSettings(
      envConfig,
      bookKey,
      'einkAutoRefreshInterval',
      einkAutoRefreshInterval,
      false,
      false,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [einkAutoRefreshInterval]);

  useEffect(() => {
    if (alwaysShowStatusBar === settings.alwaysShowStatusBar) return;
    saveSysSettings(envConfig, 'alwaysShowStatusBar', alwaysShowStatusBar);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alwaysShowStatusBar]);

  useEffect(() => {
    if (autoScreenBrightness === settings.autoScreenBrightness) return;
    saveSysSettings(envConfig, 'autoScreenBrightness', autoScreenBrightness);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoScreenBrightness]);

  useEffect(() => {
    if (swipeBrightnessGesture === settings.swipeBrightnessGesture) return;
    saveSysSettings(envConfig, 'swipeBrightnessGesture', swipeBrightnessGesture);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [swipeBrightnessGesture]);

  useEffect(() => {
    if (screenOrientation === viewSettings.screenOrientation) return;
    saveViewSettings(envConfig, bookKey, 'screenOrientation', screenOrientation, false, false);
    if (appService?.isMobileApp) {
      lockScreenOrientation({ orientation: screenOrientation });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screenOrientation]);

  useEffect(() => {
    if (screenWakeLock === settings.screenWakeLock) return;
    saveSysSettings(envConfig, 'screenWakeLock', screenWakeLock);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screenWakeLock]);

  useEffect(() => {
    if (ttsScreenWakeLock === settings.ttsScreenWakeLock) return;
    saveSysSettings(envConfig, 'ttsScreenWakeLock', ttsScreenWakeLock);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ttsScreenWakeLock]);

  useEffect(() => {
    if (openLinksInApp === settings.openLinksInApp) return;
    saveSysSettings(envConfig, 'openLinksInApp', openLinksInApp);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openLinksInApp]);

  useEffect(() => {
    if (autohideCursor === settings.autohideCursor) return;
    saveSysSettings(envConfig, 'autohideCursor', autohideCursor);
    getViews().forEach((view) => view?.toggleAttribute('autohide-cursor', autohideCursor));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autohideCursor]);

  useEffect(() => {
    if (gamepadEnabled === settings.gamepadEnabled) return;
    saveSysSettings(envConfig, 'gamepadEnabled', gamepadEnabled);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gamepadEnabled]);

  useEffect(() => {
    if (reverseWheelPaging === settings.reverseWheelPaging) return;
    saveSysSettings(envConfig, 'reverseWheelPaging', reverseWheelPaging);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reverseWheelPaging]);

  useEffect(() => {
    if (hideBookshelfPageButtons === settings.hideBookshelfPageButtons) return;
    saveSysSettings(envConfig, 'hideBookshelfPageButtons', hideBookshelfPageButtons);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hideBookshelfPageButtons]);

  useEffect(() => {
    if (viewSettings.allowScript === allowScript) return;
    saveViewSettings(envConfig, bookKey, 'allowScript', allowScript, true, false).then(() => {
      recreateViewer(envConfig, bookKey);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowScript]);

  useEffect(() => {
    if (enableAnnotationQuickActions === viewSettings.enableAnnotationQuickActions) return;
    saveViewSettings(
      envConfig,
      bookKey,
      'enableAnnotationQuickActions',
      enableAnnotationQuickActions,
      false,
      false,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enableAnnotationQuickActions]);

  useEffect(() => {
    if (keepSelectionAfterLookup === viewSettings.keepSelectionAfterLookup) return;
    saveViewSettings(
      envConfig,
      bookKey,
      'keepSelectionAfterLookup',
      keepSelectionAfterLookup,
      false,
      false,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keepSelectionAfterLookup]);

  useEffect(() => {
    if (copyToNotebook === viewSettings.copyToNotebook) return;
    saveViewSettings(envConfig, bookKey, 'copyToNotebook', copyToNotebook, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [copyToNotebook]);

  useEffect(() => {
    if (copyWithCitation === viewSettings.copyWithCitation) return;
    saveViewSettings(envConfig, bookKey, 'copyWithCitation', copyWithCitation, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [copyWithCitation]);

  useEffect(() => {
    if (showInstantDrawButton === viewSettings.showInstantDrawButton) return;
    saveViewSettings(
      envConfig,
      bookKey,
      'showInstantDrawButton',
      showInstantDrawButton,
      false,
      false,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showInstantDrawButton]);

  const toggleAutoCheckUpdates = () => {
    const newValue = !isAutoCheckUpdates;
    saveSysSettings(envConfig, 'autoCheckUpdates', newValue);
    setIsAutoCheckUpdates(newValue);
  };

  const toggleNightlyChannel = () => {
    const newValue = !isNightlyChannel;
    saveSysSettings(envConfig, 'updateChannel', newValue ? 'nightly' : 'stable');
    setIsNightlyChannel(newValue);
  };

  const toggleTelemetry = () => {
    const newValue = !isTelemetryEnabled;
    saveSysSettings(envConfig, 'telemetryEnabled', newValue);
    setIsTelemetryEnabled(newValue);
    if (newValue) {
      optInTelemetry();
    } else {
      optOutTelemetry();
    }
  };

  const getQuickActionOptions = () => {
    return [
      {
        value: '',
        label: _('None'),
      },
      ...getOfferedQuickActions()
        .filter((button) => button.type !== 'share' || canShare)
        .map((button) => ({
          value: button.type,
          label: _(button.label),
        })),
    ];
  };

  // Set for this book only: comics and novels want different gestures (#7145).
  const handleSelectImageViewerGesture = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const gesture = event.target.value as ImageViewerGesture;
    setImageViewerGesture(gesture);
    saveViewSettings(envConfig, bookKey, 'imageViewerGesture', gesture, false, false);
  };

  const handleSelectAnnotationQuickAction = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const action = event.target.value as typeof annotationQuickAction;
    setAnnotationQuickAction(action);
    saveViewSettings(envConfig, bookKey, 'annotationQuickAction', action, false, true);
  };

  if (showToolbarCustomizer) {
    return (
      <AnnotationToolbarCustomizer
        bookKey={bookKey}
        onBack={() => setShowToolbarCustomizer(false)}
      />
    );
  }

  if (showKeyboardShortcuts) {
    return <KeyboardShortcutsSettings onBack={() => setShowKeyboardShortcuts(false)} />;
  }

  return (
    <div className='my-4 w-full space-y-6'>
      <BoxedList title={_('Scroll')} data-setting-id='settings.control.scrolledMode'>
        <SettingsSwitchRow
          label={_('Scrolled Mode')}
          checked={isScrolledMode}
          onChange={() => setScrolledMode(!isScrolledMode)}
        />
        <SettingsSwitchRow
          label={_('Single Section Scroll')}
          checked={noContinuousScroll}
          disabled={!viewSettings.scrolled}
          onChange={() => setNoContinuousScroll(!noContinuousScroll)}
          data-setting-id='settings.control.scroll.noContinuousScroll'
        />
        {bookData?.isFixedLayout ? (
          <NumberInput
            label={_('Overlap Pixels')}
            value={scrollingOverlap}
            onChange={setScrollingOverlap}
            disabled={!viewSettings.scrolled}
            min={0}
            max={200}
            step={10}
            data-setting-id='settings.control.overlapPixels'
          />
        ) : (
          <NumberInput
            label={_('Overlap Lines')}
            value={overlapLines}
            onChange={(lines) => setOverlapLines(Math.round(lines))}
            disabled={!viewSettings.scrolled}
            min={0}
            max={3}
            data-setting-id='settings.control.overlapLines'
          />
        )}
        <SettingsSwitchRow
          label={_('Hide Scrollbar')}
          checked={hideScrollbar}
          disabled={!viewSettings.scrolled}
          onChange={() => setHideScrollbar(!hideScrollbar)}
          data-setting-id='settings.control.scroll.hideScrollbar'
        />
      </BoxedList>

      <BoxedList title={_('Pagination')} data-setting-id='settings.control.clickToPaginate'>
        <SettingsSwitchRow
          label={appService?.isMobileApp ? _('Tap to Paginate') : _('Click to Paginate')}
          checked={!isDisableClick}
          onChange={() => setIsDisableClick(!isDisableClick)}
        />
        <SettingsSwitchRow
          label={_('Swipe to Paginate')}
          checked={!isDisableSwipe}
          onChange={() => setIsDisableSwipe(!isDisableSwipe)}
          data-setting-id='settings.control.swipeToPaginate'
        />
        {appService?.isMobileApp && (
          <SettingsSwitchRow
            label={_('Long Press to Select Text')}
            checked={!isDisableLongPressSelect}
            onChange={() => setIsDisableLongPressSelect(!isDisableLongPressSelect)}
            data-setting-id='settings.control.longPressToSelect'
          />
        )}
        <SettingsSwitchRow
          label={appService?.isMobileApp ? _('Tap Both Sides') : _('Click Both Sides')}
          checked={fullscreenClickArea}
          disabled={isDisableClick}
          onChange={() => setFullscreenClickArea(!fullscreenClickArea)}
          data-setting-id='settings.control.clickBothSides'
        />
        <SettingsSwitchRow
          label={appService?.isMobileApp ? _('Swap Tap Sides') : _('Swap Click Sides')}
          checked={swapClickArea}
          disabled={isDisableClick || fullscreenClickArea}
          onChange={() => setSwapClickArea(!swapClickArea)}
          data-setting-id='settings.control.swapClickSides'
        />
        <SettingsSwitchRow
          label={appService?.isMobileApp ? _('Disable Double Tap') : _('Disable Double Click')}
          checked={isDisableDoubleClick}
          onChange={() => setIsDisableDoubleClick(!isDisableDoubleClick)}
          data-setting-id='settings.control.disableDoubleClick'
        />
        {bookData && (
          <SettingsRow
            label={_('Open Images')}
            data-setting-id='settings.control.imageViewerGesture'
          >
            <SettingsSelect
              value={imageViewerGesture}
              onChange={handleSelectImageViewerGesture}
              ariaLabel={_('Open Images')}
              options={[
                { value: 'tap', label: appService?.isMobileApp ? _('Tap') : _('Click') },
                { value: 'longPress', label: _('Long Press') },
              ]}
            />
          </SettingsRow>
        )}
        <SettingsSwitchRow
          label={_('Show Page Navigation Buttons')}
          checked={showPaginationButtons}
          onChange={() => setShowPaginationButtons(!showPaginationButtons)}
          data-setting-id='settings.control.showPaginationButtons'
        />
        <SettingsSwitchRow
          label={_('Stable Page Numbers')}
          description={_('Turn off to count pages by the screens of this device')}
          checked={stablePageNumbers}
          onChange={() => setStablePageNumbers(!stablePageNumbers)}
          data-setting-id='settings.control.stablePageNumbers'
        />
      </BoxedList>

      <PageTurnerSettings
        bookKey={bookKey}
        onRegisterReset={(fn) => {
          pageTurnerResetRef.current = fn;
        }}
      />

      <BoxedList title={_('Shortcuts')} data-setting-id='settings.control.keyboardShortcuts'>
        <NavigationRow
          title={_('Keyboard Shortcuts')}
          status={_('Customize keyboard and mouse controls')}
          onClick={() => setShowKeyboardShortcuts(true)}
        />
      </BoxedList>

      <BoxedList
        title={_('Annotation Tools')}
        data-setting-id='settings.control.enableQuickActions'
      >
        <SettingsSwitchRow
          label={_('Pull-Down to Bookmark')}
          checked={!disablePullDownToBookmark}
          onChange={() => setDisablePullDownToBookmark(!disablePullDownToBookmark)}
          data-setting-id='settings.control.disablePullDownToBookmark'
        />
        <SettingsSwitchRow
          label={_('Enable Quick Actions')}
          checked={enableAnnotationQuickActions}
          onChange={() => setEnableAnnotationQuickActions(!enableAnnotationQuickActions)}
        />
        <SettingsRow label={_('Quick Action')} data-setting-id='settings.control.quickAction'>
          <SettingsSelect
            value={annotationQuickAction || ''}
            onChange={handleSelectAnnotationQuickAction}
            ariaLabel={_('Quick Action')}
            options={getQuickActionOptions()}
            disabled={!enableAnnotationQuickActions}
          />
        </SettingsRow>
        {annotationQuickAction === 'dictionary' && (
          <SettingsSwitchRow
            label={_('Keep Text Selected After Lookup')}
            checked={keepSelectionAfterLookup}
            disabled={!enableAnnotationQuickActions}
            onChange={() => setKeepSelectionAfterLookup(!keepSelectionAfterLookup)}
            data-setting-id='settings.control.keepSelectionAfterLookup'
          />
        )}
        <SettingsSwitchRow
          label={_('Show Instant Draw Button')}
          checked={showInstantDrawButton}
          onChange={() => setShowInstantDrawButton(!showInstantDrawButton)}
          data-setting-id='settings.control.showInstantDrawButton'
        />
        <SettingsSwitchRow
          label={_('Copy to Notebook')}
          checked={copyToNotebook}
          onChange={() => setCopyToNotebook(!copyToNotebook)}
          data-setting-id='settings.control.copyToNotebook'
        />
        <SettingsSwitchRow
          label={_('Copy with Citation')}
          checked={copyWithCitation}
          onChange={() => setCopyWithCitation(!copyWithCitation)}
          data-setting-id='settings.control.copyWithCitation'
        />
        <NavigationRow
          title={_('Customize Toolbar')}
          onClick={() => setShowToolbarCustomizer(true)}
          data-setting-id='settings.control.customizeToolbar'
        />
      </BoxedList>

      <BoxedList title={_('Animation')} data-setting-id='settings.control.pagingAnimation'>
        <SettingsSwitchRow
          label={_('Paging Animation')}
          checked={animated && !isEink}
          onChange={() => setAnimated(!animated)}
          disabled={isEink}
        />
        <SettingsRow label={_('Animation Style')} data-setting-id='settings.control.pageTurnStyle'>
          <SettingsSelect
            // A synced slide/curl setting from another device still reads as
            // push here when this engine cannot animate it.
            value={
              turnStyleOptions.some((opt) => opt.value === shownTurnStyle) ? shownTurnStyle : 'push'
            }
            onChange={(e) => setPageTurnStyle(e.target.value as PageTurnStyle)}
            ariaLabel={_('Animation Style')}
            options={turnStyleOptions}
            disabled={!animated || isEink}
          />
        </SettingsRow>
      </BoxedList>

      <BoxedList title={_('Device')} data-setting-id='settings.control.device'>
        <SettingsSwitchRow
          label={_('E-Ink Mode')}
          checked={isEink}
          onChange={() => setIsEink(!isEink)}
          data-setting-id='settings.control.einkMode'
        />
        {appService?.isAndroidApp && einkRefreshSupported && (
          <SettingsRow
            label={_('Auto Full Refresh')}
            disabled={!isEink}
            data-setting-id='settings.control.autoFullRefresh'
          >
            <SettingsSelect
              value={String(einkAutoRefreshInterval)}
              onChange={(e) => setEinkAutoRefreshInterval(Number(e.target.value))}
              ariaLabel={_('Auto Full Refresh')}
              disabled={!isEink}
              options={einkAutoRefreshIntervalChoices}
            />
          </SettingsRow>
        )}
        <SettingsSwitchRow
          label={_('Color E-Ink Mode')}
          checked={isColorEink}
          disabled={!isEink}
          onChange={() => setIsColorEink(!isColorEink)}
          data-setting-id='settings.control.colorEinkMode'
        />
        <SettingsSwitchRow
          label={_('Hide Bookshelf Buttons')}
          description={_('Previous and Next in the library')}
          checked={hideBookshelfPageButtons}
          // The library follows the global E-Ink setting, not this book's.
          disabled={!settings.globalViewSettings?.isEink}
          onChange={() => setHideBookshelfPageButtons(!hideBookshelfPageButtons)}
          data-setting-id='settings.control.hideBookshelfPageButtons'
        />
        {appService?.hasOrientationLock && (
          <SettingsRow label={_('Orientation')}>
            <div className='flex gap-4'>
              <div className='lg:tooltip lg:tooltip-bottom' data-tip={_('Auto')}>
                <button
                  className={`btn btn-ghost btn-circle btn-sm ${screenOrientation === 'auto' ? 'btn-active bg-base-300 eink-bordered' : ''}`}
                  onClick={() => setScreenOrientation('auto')}
                >
                  <MdOutlineScreenRotation />
                </button>
              </div>
              <div className='lg:tooltip lg:tooltip-bottom' data-tip={_('Portrait')}>
                <button
                  className={`btn btn-ghost btn-circle btn-sm ${screenOrientation === 'portrait' ? 'btn-active bg-base-300 eink-bordered' : ''}`}
                  onClick={() => setScreenOrientation('portrait')}
                >
                  <IoPhonePortraitOutline />
                </button>
              </div>
              <div className='lg:tooltip lg:tooltip-bottom' data-tip={_('Landscape')}>
                <button
                  className={`btn btn-ghost btn-circle btn-sm ${screenOrientation === 'landscape' ? 'btn-active bg-base-300 eink-bordered' : ''}`}
                  onClick={() => setScreenOrientation('landscape')}
                >
                  <IoPhoneLandscapeOutline />
                </button>
              </div>
            </div>
          </SettingsRow>
        )}
        {appService?.isMobileApp && (
          <SettingsSwitchRow
            label={_('Always Show Status Bar')}
            checked={alwaysShowStatusBar}
            onChange={() => setAlwaysShowStatusBar(!alwaysShowStatusBar)}
            data-setting-id='settings.control.alwaysShowStatusBar'
          />
        )}
        {appService?.isMobileApp && (
          <SettingsSwitchRow
            label={_('System Screen Brightness')}
            checked={autoScreenBrightness}
            onChange={() => setAutoScreenBrightness(!autoScreenBrightness)}
          />
        )}
        {appService?.hasScreenBrightness && (
          <SettingsSwitchRow
            label={_('Swipe for Brightness')}
            description={_('Slide along the left edge')}
            checked={swipeBrightnessGesture}
            onChange={() => setSwipeBrightnessGesture(!swipeBrightnessGesture)}
            data-setting-id='settings.control.swipeBrightnessGesture'
          />
        )}
        <SettingsSwitchRow
          label={_('Keep Screen Awake')}
          description={_('Until nothing happens for 15 minutes')}
          checked={screenWakeLock}
          onChange={() => setScreenWakeLock(!screenWakeLock)}
          data-setting-id='settings.control.screenWakeLock'
        />
        <SettingsSwitchRow
          label={_('Keep Screen Awake During Read Aloud')}
          checked={screenWakeLock || ttsScreenWakeLock}
          disabled={screenWakeLock}
          onChange={() => setTtsScreenWakeLock(!ttsScreenWakeLock)}
          data-setting-id='settings.control.ttsScreenWakeLock'
        />
        <CoverScreenSettings />
        {appService?.isMobileApp && (
          <SettingsSwitchRow
            label={_('Open Links in App')}
            description={_('In books, notes and dictionaries')}
            checked={openLinksInApp}
            onChange={() => setOpenLinksInApp(!openLinksInApp)}
            data-setting-id='settings.control.openLinksInApp'
          />
        )}
        {!appService?.isMobile && (
          <SettingsSwitchRow
            label={_('Auto-hide Cursor')}
            checked={autohideCursor}
            onChange={() => setAutohideCursor(!autohideCursor)}
            data-setting-id='settings.control.autohideCursor'
          />
        )}
        <SettingsSwitchRow
          label={_('Reverse Mouse Wheel')}
          checked={reverseWheelPaging}
          onChange={() => setReverseWheelPaging(!reverseWheelPaging)}
          data-setting-id='settings.control.reverseWheelPaging'
        />
        <SettingsSwitchRow
          label={_('Gamepad Support')}
          checked={gamepadEnabled}
          onChange={() => setGamepadEnabled(!gamepadEnabled)}
          data-setting-id='settings.control.gamepadEnabled'
        />
      </BoxedList>

      {appService?.isWindowsApp && (
        <div>
          <BoxedList title={_('File Explorer')}>
            <SettingsSwitchRow
              label={_('Use Readest for File Explorer thumbnails')}
              description={_('Existing thumbnail providers are preserved')}
              checked={explorerThumbnails}
              disabled={explorerThumbnailsBusy}
              onChange={toggleExplorerThumbnails}
              data-setting-id='settings.control.explorerThumbnails'
            />
          </BoxedList>
          {explorerThumbnailsError && (
            <p role='alert' className='text-error mt-2 ps-4 text-sm'>
              {_('Could not update File Explorer thumbnails')}
            </p>
          )}
        </div>
      )}

      {appService?.isWindowsApp && (
        <BoxedList title={_('System Tray')}>
          <SettingsSwitchRow
            label={_('Show Tray Icon')}
            checked={tray.trayIcon}
            disabled={trayBusy}
            onChange={() => updateTray({ trayIcon: !tray.trayIcon })}
            data-setting-id='settings.control.trayIcon'
          />
          <SettingsSwitchRow
            label={_('Close to Tray')}
            description={_('Keep running when the main window is closed')}
            checked={tray.closeToTray}
            disabled={trayBusy || !tray.trayIcon}
            onChange={() => updateTray({ closeToTray: !tray.closeToTray })}
            data-setting-id='settings.control.closeToTray'
          />
        </BoxedList>
      )}

      {appService?.isWindowsApp && (
        <div>
          <BoxedList title={_('Startup')}>
            <SettingsSwitchRow
              label={_('Launch at Sign-In')}
              checked={tray.launchAtSignIn}
              disabled={trayBusy}
              onChange={() => updateTray({ launchAtSignIn: !tray.launchAtSignIn })}
              data-setting-id='settings.control.launchAtSignIn'
            />
            <SettingsSwitchRow
              label={_('Start in Tray')}
              description={_('Only when launched at sign-in')}
              checked={tray.startInTray}
              disabled={trayBusy || !tray.trayIcon || !tray.launchAtSignIn}
              onChange={() => updateTray({ startInTray: !tray.startInTray })}
              data-setting-id='settings.control.startInTray'
            />
          </BoxedList>
          {trayError && (
            <p role='alert' className='text-error mt-2 ps-4 text-sm'>
              {trayError === 'load'
                ? _('Could not load the system tray settings')
                : _('Could not update the system tray settings')}
            </p>
          )}
        </div>
      )}

      {appService?.hasUpdater && (
        <BoxedList title={_('Update')} data-setting-id='settings.control.checkUpdates'>
          <SettingsSwitchRow
            label={_('Check Updates on Start')}
            checked={isAutoCheckUpdates}
            onChange={toggleAutoCheckUpdates}
          />
          <SettingsSwitchRow
            label={_('Nightly Builds')}
            description={isNightlyChannel ? _('Early daily builds') : ''}
            checked={isNightlyChannel}
            onChange={toggleNightlyChannel}
            data-setting-id='settings.control.nightlyChannel'
          />
        </BoxedList>
      )}

      <BoxedList title={_('Security')} data-setting-id='settings.control.allowJavascript'>
        <SettingsSwitchRow
          label={_('Allow JavaScript')}
          description={_('Enable only if you trust the file.')}
          checked={allowScript}
          disabled={bookData?.book?.format !== 'EPUB'}
          onChange={() => setAllowScript(!allowScript)}
        />
      </BoxedList>

      <BoxedList title={_('Privacy')} data-setting-id='settings.control.telemetry'>
        <SettingsSwitchRow
          label={_('Help improve Readest')}
          description={isTelemetryEnabled ? _('Sharing anonymized statistics') : ''}
          checked={isTelemetryEnabled}
          onChange={toggleTelemetry}
        />
      </BoxedList>
    </div>
  );
};

export default ControlPanel;
