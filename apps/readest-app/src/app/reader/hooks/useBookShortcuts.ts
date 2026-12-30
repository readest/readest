import { useEffect, useRef } from 'react';
import { useReaderStore } from '@/store/readerStore';
import { useNotebookStore } from '@/store/notebookStore';
import { isTauriAppPlatform } from '@/services/environment';
import { useSidebarStore } from '@/store/sidebarStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { tauriHandleClose, tauriHandleToggleFullScreen, tauriQuitApp } from '@/utils/window';
import { eventDispatcher } from '@/utils/event';
import { useEnv } from '@/context/EnvContext';
import { saveViewSettings } from '@/helpers/settings';
import { ViewSettings } from '@/types/book';
import {
  DEFAULT_BOOK_FONT,
  FONT_SIZE_STEP,
  MAX_FONT_SIZE,
  MAX_ZOOM_LEVEL,
  MIN_FONT_SIZE,
  MIN_TRANSLATION_OPACITY,
  MIN_ZOOM_LEVEL,
  TRANSLATION_OPACITY_STEP,
  ZOOM_STEP,
} from '@/services/constants';
import { getParagraphActionForKey } from '@/utils/paragraphPresentation';
import { getScrollGapAttr } from '@/utils/webtoon';
import { applyVimMotion, extendSelectionFromContents, KeyModifiers } from '@/utils/sel';
import { getLiveVimFind, useVimFindStore } from '@/store/vimFindStore';
import { getReadingAreaRect, keyboardTurnDirection } from './useAutoPageTurn';
import { viewPagination } from './usePagination';
import { applyPageTurnAttributes } from './useCapturedTurn';
import { GAMEPAD_INPUT_EVENT } from '@/hooks/useGamepad';
import useShortcuts from '@/hooks/useShortcuts';
import { loadShortcuts } from '@/helpers/shortcuts';
import { matchesShortcut } from '@/utils/shortcutKeys';
import useBooksManager from './useBooksManager';
import { closePanel } from '../utils/comicPanels';
import { hasReaderControlsOverlay, hasReaderOverlay } from '../utils/readerOverlay';
import { isTurnTaken } from '../utils/readerTurn';
import { getReadingRulerMoveDirection, isReadingRulerMoveKey } from '../utils/readingRuler';

interface UseBookShortcutsProps {
  sideBarBookKey: string | null;
  bookKeys: string[];
}

const useBookShortcuts = ({ sideBarBookKey, bookKeys }: UseBookShortcutsProps) => {
  // Selected, not whole stores: the reader page calls this, and an opening book updates the reader
  // store many times. The shortcuts are registered again only when the books change (below).
  const getView = useReaderStore((s) => s.getView);
  const getViewState = useReaderStore((s) => s.getViewState);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const setViewSettings = useReaderStore((s) => s.setViewSettings);
  const setHoveredBookKey = useReaderStore((s) => s.setHoveredBookKey);
  const toggleSideBar = useSidebarStore((s) => s.toggleSideBar);
  const setSideBarBookKey = useSidebarStore((s) => s.setSideBarBookKey);
  const setSideBarVisible = useSidebarStore((s) => s.setSideBarVisible);
  const setSearchBarVisible = useSidebarStore((s) => s.setSearchBarVisible);
  const settings = useSettingsStore((s) => s.settings);
  const setSettingsDialogOpen = useSettingsStore((s) => s.setSettingsDialogOpen);
  const setSettingsDialogBookKey = useSettingsStore((s) => s.setSettingsDialogBookKey);
  const { envConfig } = useEnv();
  const getBookData = useBookDataStore((s) => s.getBookData);
  const getConfig = useBookDataStore((s) => s.getConfig);
  const setConfig = useBookDataStore((s) => s.setConfig);
  const toggleNotebook = useNotebookStore((s) => s.toggleNotebook);
  const { getNextBookKey } = useBooksManager();
  const lastParagraphToggleRef = useRef(0);
  const viewSettings = getViewSettings(sideBarBookKey ?? '');
  const fontSize = viewSettings?.defaultFontSize ?? 16;
  const lineHeight = viewSettings?.lineHeight ?? 1.6;
  const distance = fontSize * lineHeight * 3;

  const moveReadingRuler = (side: 'left' | 'right' | 'up' | 'down') => {
    if (!sideBarBookKey) return false;

    const viewSettings = getViewSettings(sideBarBookKey);
    if (!viewSettings?.readingRulerEnabled) return false;
    // In vertical layout, only Up/Down move the ruler; Left/Right turn pages.
    if (!isReadingRulerMoveKey(side, !!viewSettings.vertical)) return false;

    return eventDispatcher.dispatchSync('reading-ruler-move', {
      bookKey: sideBarBookKey,
      direction: getReadingRulerMoveDirection(side, getView(sideBarBookKey)?.book.dir),
    });
  };

  const toggleScrollMode = () => {
    const viewSettings = getViewSettings(sideBarBookKey ?? '');
    if (viewSettings && sideBarBookKey) {
      viewSettings.scrolled = !viewSettings.scrolled;
      // Webtoon Mode requires scrolled flow; leaving scrolled exits Webtoon Mode
      // and restores the default page gap (mirror the View menu's behavior).
      if (!viewSettings.scrolled && viewSettings.webtoonMode) {
        viewSettings.webtoonMode = false;
        getView(sideBarBookKey)?.renderer.setAttribute('scroll-gap', getScrollGapAttr(false));
      }
      setViewSettings(sideBarBookKey, viewSettings!);
      const flowMode = viewSettings.scrolled ? 'scrolled' : 'paginated';
      const view = getView(sideBarBookKey);
      view?.renderer.setAttribute('flow', flowMode);
      // Recompute no-swipe as ViewMenu does: a captured paginated turn's
      // no-swipe would otherwise block single-section boundary swipes.
      if (view)
        applyPageTurnAttributes(view, viewSettings, !!getBookData(sideBarBookKey)?.isFixedLayout);
    }
    return true;
  };

  const switchSideBar = () => {
    if (sideBarBookKey) setSideBarBookKey(getNextBookKey(sideBarBookKey));
  };

  const openTableOfContents = (event?: KeyboardEvent | MessageEvent) => {
    const eventBookKey =
      event instanceof MessageEvent && typeof event.data?.bookKey === 'string'
        ? event.data.bookKey
        : null;
    const bookKey = eventBookKey || sideBarBookKey;
    if (!bookKey) return false;
    const config = getConfig(bookKey);
    const {
      isSideBarPinned,
      isSideBarVisible,
      sideBarBookKey: visibleBookKey,
    } = useSidebarStore.getState();
    const isCurrentTableOfContents =
      isSideBarVisible && visibleBookKey === bookKey && config?.viewSettings?.sideBarTab === 'toc';
    if (isCurrentTableOfContents) {
      if (!isSideBarPinned) setSideBarVisible(false);
      return true;
    }
    if (config?.viewSettings) {
      setConfig(bookKey, {
        viewSettings: { ...config.viewSettings, sideBarTab: 'toc' },
      });
    }
    setSideBarBookKey(bookKey);
    setSearchBarVisible(false);
    setHoveredBookKey('');
    setSideBarVisible(true);
    return true;
  };

  // Standard desktop selection shortcuts (#4728). Returning true stops the
  // page-turn shortcut from firing. After a selection the focus is in the reader
  // container on desktop and in the book on phones and tablets. A key pressed in
  // the book gets here before the browser acts on it, and is then cancelled, so
  // the selection is ours to extend. Only a key the book posted afterwards has
  // been through the browser: that one just reports that a selection exists.
  const adjustTextSelection = (event?: KeyboardEvent | MessageEvent) => {
    const isNative = event instanceof KeyboardEvent;
    const src: KeyModifiers | undefined = isNative ? event : event?.data;
    if (!src?.key) return false;
    const bookKey = (!isNative && event?.data?.bookKey) || sideBarBookKey || '';
    const view = getView(bookKey);
    // The page the key was pressed on comes first: another can hold an older selection.
    const contents = [...(view?.renderer?.getContents?.() ?? [])].sort(
      (a, b) => Number(b.doc.hasFocus()) - Number(a.doc.hasFocus()),
    );
    const extended = extendSelectionFromContents(contents, src, event?.type !== 'message');
    // Keyboard turn-on-cross (#4741): when the extended selection's focus leaves
    // the visible page in paginated mode, turn the page so the growing selection
    // stays in view. Only for keys that reach the parent: the paginator follows
    // the ones pressed in the book.
    const viewSettings = getViewSettings(sideBarBookKey ?? '');
    if (extended && isNative && !viewSettings?.scrolled) {
      const area = getReadingAreaRect(sideBarBookKey ?? '');
      const dir = keyboardTurnDirection(contents, area, viewSettings?.rtl);
      if (dir === 'next') view?.next();
      else if (dir === 'prev') view?.prev();
    }
    return extended;
  };

  // Vim-style find (#7281). Each returns false unless this book's search is
  // live, so the same keys turn pages and open the Notebook otherwise.
  const openVimFind = () => {
    if (!sideBarBookKey) return false;
    useVimFindStore.getState().openFind(sideBarBookKey);
    return true;
  };

  const stepVimMatch = (step: 1 | -1) => {
    const find = getLiveVimFind(sideBarBookKey);
    if (!find) return false;
    const { matches, searching } = find;
    const next = Math.max(find.index, 0) + step;
    // Wrap around only once every match is in: mid-search, the end of the
    // list so far isn't the end of the book.
    if (matches.length === 0 || (searching && (next < 0 || next >= matches.length))) return true;
    const index = (next + matches.length) % matches.length;
    useVimFindStore.setState({ index });
    getView(sideBarBookKey)?.select(matches[index]!);
    return true;
  };

  const extendVimSelection = (event?: KeyboardEvent | MessageEvent) => {
    if (!getLiveVimFind(sideBarBookKey)) return false;
    const key = event instanceof KeyboardEvent ? event.key : event?.data?.key;
    const view = getView(sideBarBookKey);
    const contents = view?.renderer?.getContents?.() ?? [];
    const sel = contents.map(({ doc }) => doc.getSelection()).find((s) => s && !s.isCollapsed);
    if (!sel || !key || !applyVimMotion(sel, key)) return false;
    // Turn the page when the moving end leaves it, as Shift+←/→ does (#4741).
    const viewSettings = getViewSettings(sideBarBookKey ?? '');
    if (!viewSettings?.scrolled) {
      const area = getReadingAreaRect(sideBarBookKey ?? '');
      const dir = keyboardTurnDirection(contents, area, viewSettings?.rtl);
      if (dir === 'next') view?.next();
      else if (dir === 'prev') view?.prev();
    }
    return true;
  };

  const exitVimFind = () => {
    if (!getLiveVimFind(sideBarBookKey)) return false;
    useVimFindStore.getState().closeFind();
    getView(sideBarBookKey)?.deselect();
    return true;
  };

  const showWholeComicPage = () => {
    if (hasReaderOverlay()) return false;
    const pages = getView(sideBarBookKey)?.renderer.getContents() ?? [];
    return pages.some(({ doc }) => closePanel(doc));
  };

  const goLeft = () => {
    const viewSettings = getViewSettings(sideBarBookKey ?? '');
    // If paragraph mode is enabled, navigate to previous paragraph instead
    if (viewSettings?.paragraphMode?.enabled && sideBarBookKey) {
      const action = getParagraphActionForKey('ArrowLeft', viewSettings);
      eventDispatcher.dispatch(action === 'next' ? 'paragraph-next' : 'paragraph-prev', {
        bookKey: sideBarBookKey,
      });
      return;
    }
    if (moveReadingRuler('left')) return;
    viewPagination(getView(sideBarBookKey), viewSettings, 'left', 'pan', distance, true);
  };

  const goRight = () => {
    const viewSettings = getViewSettings(sideBarBookKey ?? '');
    // If paragraph mode is enabled, navigate to next paragraph instead
    if (viewSettings?.paragraphMode?.enabled && sideBarBookKey) {
      const action = getParagraphActionForKey('ArrowRight', viewSettings);
      eventDispatcher.dispatch(action === 'prev' ? 'paragraph-prev' : 'paragraph-next', {
        bookKey: sideBarBookKey,
      });
      return;
    }
    if (moveReadingRuler('right')) return;
    viewPagination(getView(sideBarBookKey), viewSettings, 'right', 'pan', distance, true);
  };

  const goUp = (event?: KeyboardEvent | MessageEvent) => {
    const view = getView(sideBarBookKey);
    const viewSettings = getViewSettings(sideBarBookKey ?? '');
    // If paragraph mode is enabled, navigate to previous paragraph instead
    if (viewSettings?.paragraphMode?.enabled && sideBarBookKey) {
      const action = getParagraphActionForKey('ArrowUp', viewSettings);
      eventDispatcher.dispatch(action === 'next' ? 'paragraph-next' : 'paragraph-prev', {
        bookKey: sideBarBookKey,
      });
      return true;
    }
    if (moveReadingRuler('up')) return true;
    if (view?.renderer.scrolled && event instanceof MessageEvent) return isTurnTaken(view, false);
    viewPagination(view, viewSettings, 'up', 'pan', distance, true);
    return true;
  };

  const goDown = (event?: KeyboardEvent | MessageEvent) => {
    const view = getView(sideBarBookKey);
    const viewSettings = getViewSettings(sideBarBookKey ?? '');
    // If paragraph mode is enabled, navigate to next paragraph instead
    if (viewSettings?.paragraphMode?.enabled && sideBarBookKey) {
      const action = getParagraphActionForKey('ArrowDown', viewSettings);
      eventDispatcher.dispatch(action === 'prev' ? 'paragraph-prev' : 'paragraph-next', {
        bookKey: sideBarBookKey,
      });
      return true;
    }
    if (moveReadingRuler('down')) return true;
    if (view?.renderer.scrolled && event instanceof MessageEvent) return isTurnTaken(view, true);
    viewPagination(view, viewSettings, 'down', 'pan', distance, true);
    return true;
  };

  const goPrevSection = () => {
    const viewSettings = getViewSettings(sideBarBookKey ?? '');
    viewPagination(getView(sideBarBookKey), viewSettings, 'up', 'section');
  };

  const goNextSection = () => {
    const viewSettings = getViewSettings(sideBarBookKey ?? '');
    viewPagination(getView(sideBarBookKey), viewSettings, 'down', 'section');
  };

  const goLeftSection = () => {
    const viewSettings = getViewSettings(sideBarBookKey ?? '');
    viewPagination(getView(sideBarBookKey), viewSettings, 'left', 'section');
  };

  const goRightSection = () => {
    const viewSettings = getViewSettings(sideBarBookKey ?? '');
    viewPagination(getView(sideBarBookKey), viewSettings, 'right', 'section');
  };

  const goPrev = () => {
    if (moveReadingRuler('up')) return;
    const view = getView(sideBarBookKey);
    if (view?.renderer.scrolled) {
      viewPagination(view, getViewSettings(sideBarBookKey ?? ''), 'up', 'page', undefined, true);
    } else if (view && !isTurnTaken(view, false)) {
      view.prev(distance, { discrete: true });
    }
  };

  const goNext = () => {
    if (moveReadingRuler('down')) return;
    const view = getView(sideBarBookKey);
    // `distance` is a few lines, which is all Page Down would scroll by.
    if (view?.renderer.scrolled) {
      viewPagination(view, getViewSettings(sideBarBookKey ?? ''), 'down', 'page', undefined, true);
    } else if (view && !isTurnTaken(view, true)) {
      view.next(distance, { discrete: true });
    }
  };

  // One page of a two-page view (#9705). It turns the page anywhere else, so a
  // key moved here from Next Page, such as a pedal's, works in every book.
  const turnOnePage = (forward: boolean) => {
    const view = getView(sideBarBookKey);
    if (!view?.renderer.turnOnePage || view.renderer.scrolled) return forward ? goNext() : goPrev();
    if (moveReadingRuler(forward ? 'down' : 'up')) return;
    if (!isTurnTaken(view, forward)) view.renderer.turnOnePage(forward);
  };

  // Home / End (#5660). The view is registered in the store before its opening
  // navigation runs, so a jump fired in that window is discarded by it anyway —
  // after needlessly paging in the far end of the book. Wait for `inited`.
  const goBookStart = () => {
    if (!getViewState(sideBarBookKey ?? '')?.inited) return;
    getView(sideBarBookKey)?.goToFraction(0);
  };

  const goBookEnd = () => {
    if (!getViewState(sideBarBookKey ?? '')?.inited) return;
    getView(sideBarBookKey)?.goToFraction(1);
  };

  const goBack = () => {
    getView(sideBarBookKey)?.history.back();
  };

  const goHalfPageDown = () => {
    const view = getView(sideBarBookKey);
    const viewSettings = getViewSettings(sideBarBookKey ?? '');
    if (view && viewSettings && viewSettings.scrolled && !isTurnTaken(view, true)) {
      view.next(view.renderer.size / 2);
    }
  };

  const goHalfPageUp = () => {
    const view = getView(sideBarBookKey);
    const viewSettings = getViewSettings(sideBarBookKey ?? '');
    if (view && viewSettings && viewSettings.scrolled && !isTurnTaken(view, false)) {
      view.prev(view.renderer.size / 2);
    }
  };

  const goForward = () => {
    getView(sideBarBookKey)?.history.forward();
  };

  const reloadPage = () => {
    window.location.reload();
  };

  const toggleFullscreen = () => {
    if (!isTauriAppPlatform()) return false;
    return tauriHandleToggleFullScreen().then(() => true);
  };

  const closeWindow = () => {
    if (!isTauriAppPlatform()) return false;
    return tauriHandleClose().then(() => true);
  };

  const quitApp = () => {
    // on web platform use browser's default shortcut to close the tab
    if (!isTauriAppPlatform()) return false;
    return tauriQuitApp().then(() => true);
  };

  const showSearchBar = () => {
    setTimeout(() => {
      eventDispatcher.dispatch('search-term', { term: null, bookKey: sideBarBookKey });
    }, 100);
  };

  const applyZoomLevel = (zoomLevel: number, bookKey = sideBarBookKey) => {
    if (!bookKey) return;
    const view = getView(bookKey);
    const bookData = getBookData(bookKey);
    const viewSettings = getViewSettings(bookKey)!;
    if (bookData?.isFixedLayout) {
      view?.renderer.setAttribute('scale-factor', zoomLevel);
      viewSettings!.zoomLevel = zoomLevel;
      setViewSettings(bookKey, viewSettings!);
    }
  };

  // Reflowable books scale by text, not by page (issue #5694). The new size is
  // saved with skipGlobal so zooming one book never resizes the whole library.
  const applyFontSize = (fontSize: number, bookKey = sideBarBookKey) => {
    const viewSettings = bookKey ? getViewSettings(bookKey) : null;
    if (!bookKey || !viewSettings) return;
    const clamped = Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, Math.round(fontSize)));
    if (clamped === viewSettings.defaultFontSize) return;
    saveViewSettings(envConfig, bookKey, 'defaultFontSize', clamped, true);
  };

  const isFixedLayout = (bookKey: string) => !!getBookData(bookKey)?.isFixedLayout;

  // A Ctrl+wheel gesture names the book it was made on; a keyboard shortcut
  // zooms the sidebar's book (#8213).
  const zoomInFactor = (factor = 1.0, bookKey = sideBarBookKey) => {
    if (!bookKey) return;
    const viewSettings = getViewSettings(bookKey)!;
    if (!isFixedLayout(bookKey)) {
      applyFontSize(viewSettings.defaultFontSize + FONT_SIZE_STEP * factor, bookKey);
      return;
    }
    const zoomLevel = viewSettings!.zoomLevel + ZOOM_STEP * factor;
    applyZoomLevel(Math.min(zoomLevel, MAX_ZOOM_LEVEL), bookKey);
  };

  const zoomOutFactor = (factor = 1.0, bookKey = sideBarBookKey) => {
    if (!bookKey) return;
    const viewSettings = getViewSettings(bookKey)!;
    if (!isFixedLayout(bookKey)) {
      applyFontSize(viewSettings.defaultFontSize - FONT_SIZE_STEP * factor, bookKey);
      return;
    }
    const zoomLevel = viewSettings!.zoomLevel - ZOOM_STEP * factor;
    applyZoomLevel(Math.max(zoomLevel, MIN_ZOOM_LEVEL), bookKey);
  };

  const zoomIn = () => {
    zoomInFactor();
  };

  const zoomOut = () => {
    zoomOutFactor();
  };

  const handleZoomIn = (event: CustomEvent) => {
    const factor = event.detail?.factor || 1.0;
    zoomInFactor(factor, event.detail?.bookKey);
  };

  const handleZoomOut = (event: CustomEvent) => {
    const factor = event.detail?.factor || 1.0;
    zoomOutFactor(factor, event.detail?.bookKey);
  };

  const resetZoom = () => {
    if (!sideBarBookKey) return;
    if (!isFixedLayout(sideBarBookKey)) {
      applyFontSize(
        settings.globalViewSettings?.defaultFontSize ?? DEFAULT_BOOK_FONT.defaultFontSize,
      );
      return;
    }
    applyZoomLevel(100);
  };

  const toggleToolbar = () => {
    // Don't intercept Enter when a button is focused (let native click fire)
    const active = document.activeElement;
    if (active && active.tagName === 'BUTTON') return false;
    return flipToolbar();
  };

  const flipToolbar = () => {
    if (!sideBarBookKey) return false;
    const { hoveredBookKey, setHoveredBookKey } = useReaderStore.getState();
    setHoveredBookKey(hoveredBookKey === sideBarBookKey ? '' : sideBarBookKey);
    return true;
  };

  const toggleTTS = () => {
    if (!sideBarBookKey) return;
    const bookKey = sideBarBookKey;
    const viewState = getViewState(bookKey);
    eventDispatcher.dispatch(viewState?.ttsEnabled ? 'tts-stop' : 'tts-speak', { bookKey });
  };

  const ttsPlayPause = () => {
    if (!sideBarBookKey) return false;
    const viewState = getViewState(sideBarBookKey);
    if (!viewState?.ttsEnabled) return false;
    eventDispatcher.dispatch('tts-toggle-play', { bookKey: sideBarBookKey });
    return true;
  };

  const ttsGoNextSentence = () => {
    if (!sideBarBookKey) return;
    eventDispatcher.dispatch('tts-forward', { bookKey: sideBarBookKey, byMark: true });
  };

  const ttsGoPreviousSentence = () => {
    if (!sideBarBookKey) return;
    eventDispatcher.dispatch('tts-backward', { bookKey: sideBarBookKey, byMark: true });
  };

  const ttsGoNextParagraph = () => {
    if (!sideBarBookKey) return;
    eventDispatcher.dispatch('tts-forward', { bookKey: sideBarBookKey, byMark: false });
  };

  const ttsGoPreviousParagraph = () => {
    if (!sideBarBookKey) return;
    eventDispatcher.dispatch('tts-backward', { bookKey: sideBarBookKey, byMark: false });
  };

  // The media highlight button names the book Read Aloud plays.
  const ttsHighlight =
    (unit: 'sentence' | 'paragraph') => (event?: KeyboardEvent | MessageEvent) => {
      const eventBookKey =
        event instanceof MessageEvent && typeof event.data?.bookKey === 'string'
          ? event.data.bookKey
          : null;
      const bookKey = eventBookKey || sideBarBookKey;
      if (!bookKey) return;
      eventDispatcher.dispatch('tts-highlight', { bookKey, unit });
    };

  const toggleBookmark = () => {
    if (!sideBarBookKey) return;
    eventDispatcher.dispatch('toggle-bookmark', { bookKey: sideBarBookKey });
  };

  const toggleParagraphMode = (event?: KeyboardEvent | MessageEvent) => {
    if (!sideBarBookKey) return false;
    if (event instanceof KeyboardEvent && event.repeat) return true;

    const now = Date.now();
    if (now - lastParagraphToggleRef.current < 300) return true;
    lastParagraphToggleRef.current = now;

    eventDispatcher.dispatch('toggle-paragraph-mode', { bookKey: sideBarBookKey });
    return true;
  };

  const startRSVP = () => {
    if (!sideBarBookKey) return;
    eventDispatcher.dispatch('rsvp-start', { bookKey: sideBarBookKey });
  };

  const toggleAutoScroll = () => {
    if (!sideBarBookKey) return;
    // useAutoScroll no-ops where the View menu item is disabled: paginated
    // vertical and fixed-layout books (#7575).
    eventDispatcher.dispatch('autoscroll-toggle', { bookKey: sideBarBookKey });
  };

  // Saved like Settings > Language > Translated Text, which shows the same values,
  // one save at a time: in parallel read a global save updates this book only
  // after writing the other book's settings, and a held key presses again meanwhile.
  const translationSaveRef = useRef<Promise<unknown>>(Promise.resolve());
  const queueTranslationSave = (save: (bookKey: string, viewSettings: ViewSettings) => unknown) => {
    const bookKey = sideBarBookKey;
    if (!bookKey || !getViewSettings(bookKey)) return false;
    translationSaveRef.current = translationSaveRef.current
      .then(() => {
        const viewSettings = getViewSettings(bookKey);
        return viewSettings && save(bookKey, viewSettings);
      })
      .catch(console.error);
    return true;
  };

  const toggleEmbeddedTranslation = () =>
    queueTranslationSave((bookKey, viewSettings) =>
      saveViewSettings(
        envConfig,
        bookKey,
        'hideEmbeddedTranslation',
        !viewSettings.hideEmbeddedTranslation,
      ),
    );

  const stepTranslationOpacity = (direction: 1 | -1) =>
    queueTranslationSave((bookKey, viewSettings) => {
      const current = viewSettings.translationOpacity ?? 1;
      const next = current + direction * TRANSLATION_OPACITY_STEP;
      const opacity = Math.round(Math.max(MIN_TRANSLATION_OPACITY, Math.min(1, next)) * 100) / 100;
      if (opacity === current) return;
      return saveViewSettings(envConfig, bookKey, 'translationOpacity', opacity);
    });

  const handlePinchZoom = (event: CustomEvent) => {
    const zoomLevel = event.detail?.zoomLevel;
    if (zoomLevel != null) {
      applyZoomLevel(zoomLevel, event.detail?.bookKey);
    }
  };

  useEffect(() => {
    eventDispatcher.on('zoom-in', handleZoomIn);
    eventDispatcher.on('zoom-out', handleZoomOut);
    eventDispatcher.on('reset-zoom', resetZoom);
    eventDispatcher.on('pinch-zoom', handlePinchZoom);
    return () => {
      eventDispatcher.off('zoom-in', handleZoomIn);
      eventDispatcher.off('zoom-out', handleZoomOut);
      eventDispatcher.off('reset-zoom', resetZoom);
      eventDispatcher.off('pinch-zoom', handlePinchZoom);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sideBarBookKey]);

  // A controller's Select toggles the toolbar wherever focus is, but not under
  // a dialog or an open menu.
  useEffect(() => {
    const handleToggleToolbar = () => !hasReaderControlsOverlay() && flipToolbar();
    eventDispatcher.onSync('toggle-toolbar', handleToggleToolbar);
    return () => eventDispatcher.offSync('toggle-toolbar', handleToggleToolbar);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sideBarBookKey]);

  // X, Y and Start open the reader's panels and Settings, so under a dialog or
  // an open menu they do nothing: claim the press and no key is sent.
  useEffect(() => {
    const handleGamepadInput = (event: CustomEvent) =>
      ['Button2', 'Button3', 'Button9'].includes(event.detail?.id) && hasReaderControlsOverlay();
    eventDispatcher.onSync(GAMEPAD_INPUT_EVENT, handleGamepadInput);
    return () => eventDispatcher.offSync(GAMEPAD_INPUT_EVENT, handleGamepadInput);
  }, []);

  // A mouse Back/Forward release on the page is handled in the iframe
  // (handleMouseup in iframeEventHandlers). One outside it, on a bar, a
  // sidebar or the gap between pages, reaches this document, where the
  // webview would go back out of the reader (#6960). Go back in the book
  // instead, unless the button is bound to an action useShortcuts runs.
  useEffect(() => {
    const handleMouseUp = (event: MouseEvent) => {
      if (event.button !== 3 && event.button !== 4) return;
      if (!sideBarBookKey) return;
      event.preventDefault();
      const { ctrlKey, altKey, metaKey, shiftKey } = event;
      const key = event.button === 3 ? 'MouseX1' : 'MouseX2';
      const eventLike = { key, ctrlKey, altKey, metaKey, shiftKey };
      const bound = Object.values(loadShortcuts()).some(({ keys }) =>
        matchesShortcut(eventLike, keys),
      );
      if (bound) return;
      if (event.button === 3) goBack();
      else goForward();
    };
    window.addEventListener('mouseup', handleMouseUp);
    return () => window.removeEventListener('mouseup', handleMouseUp);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sideBarBookKey]);

  useShortcuts(
    {
      // Listed first so an active selection intercepts Shift+←/→ before the
      // page-navigation actions below can turn the page (#4728).
      onAdjustTextSelection: adjustTextSelection,
      // Ahead of page navigation and the Notebook for the same reason (#7281).
      onVimFind: openVimFind,
      onVimNextMatch: () => stepVimMatch(1),
      onVimPrevMatch: () => stepVimMatch(-1),
      onVimExtendSelection: extendVimSelection,
      onEscape: () => exitVimFind() || showWholeComicPage(),
      onSwitchSideBar: switchSideBar,
      onToggleSideBar: toggleSideBar,
      onOpenTableOfContents: openTableOfContents,
      onToggleNotebook: toggleNotebook,
      onToggleScrollMode: toggleScrollMode,
      onToggleBookmark: toggleBookmark,
      onToggleParagraphMode: toggleParagraphMode,
      onStartRSVP: startRSVP,
      onToggleAutoScroll: toggleAutoScroll,
      onToggleToolbar: toggleToolbar,
      onOpenFontLayoutSettings: () => {
        if (sideBarBookKey) setSettingsDialogBookKey(sideBarBookKey);
        setSettingsDialogOpen(true);
      },
      onShowSearchBar: showSearchBar,
      onToggleFullscreen: toggleFullscreen,
      onToggleTTS: toggleTTS,
      onTTSPlayPause: ttsPlayPause,
      onTTSGoNextSentence: ttsGoNextSentence,
      onTTSGoPreviousSentence: ttsGoPreviousSentence,
      onTTSGoNextParagraph: ttsGoNextParagraph,
      onTTSGoPreviousParagraph: ttsGoPreviousParagraph,
      onTTSHighlightSentence: ttsHighlight('sentence'),
      onTTSHighlightParagraph: ttsHighlight('paragraph'),
      onReloadPage: reloadPage,
      onCloseWindow: closeWindow,
      onQuitApp: quitApp,
      onGoLeft: goLeft,
      onGoRight: goRight,
      onGoUp: goUp,
      onGoDown: goDown,
      // Ahead of Previous and Next Page, which share its keys (#9705).
      onGoNextOnePage: () => turnOnePage(true),
      onGoPrevOnePage: () => turnOnePage(false),
      onGoPrev: goPrev,
      onGoNext: goNext,
      onGoHalfPageDown: goHalfPageDown,
      onGoHalfPageUp: goHalfPageUp,
      onGoPrevSection: goPrevSection,
      onGoNextSection: goNextSection,
      onGoLeftSection: goLeftSection,
      onGoRightSection: goRightSection,
      onGoBookStart: goBookStart,
      onGoBookEnd: goBookEnd,
      onGoBack: goBack,
      onGoForward: goForward,
      onZoomIn: zoomIn,
      onZoomOut: zoomOut,
      onResetZoom: resetZoom,
      onToggleEmbeddedTranslation: toggleEmbeddedTranslation,
      onIncreaseTranslationOpacity: () => stepTranslationOpacity(1),
      onDecreaseTranslationOpacity: () => stepTranslationOpacity(-1),
    },
    [sideBarBookKey, bookKeys],
  );
};

export default useBookShortcuts;
