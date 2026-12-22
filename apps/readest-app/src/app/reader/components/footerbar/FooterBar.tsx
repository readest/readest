import clsx from 'clsx';
import React, {
  useCallback,
  useMemo,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useEnv } from '@/context/EnvContext';
import { useAnnotationHovered } from '@/app/reader/hooks/useAnnotationHovered';
import { useSpatialNavigation } from '@/app/reader/hooks/useSpatialNavigation';
import { useWindowFocusRestore } from '@/app/reader/hooks/useWindowFocusRestore';
import { getBookProgress, useReaderProgressStore } from '@/store/readerProgressStore';
import { useReaderStore } from '@/store/readerStore';
import { useBookViewState } from '@/app/reader/hooks/useBookViewState';
import { useFirstPageShown } from '@/app/reader/hooks/useFirstPageShown';
import { useSidebarStore } from '@/store/sidebarStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { FIXED_LAYOUT_FORMATS } from '@/types/book';
import { useTranslation } from '@/hooks/useTranslation';
import { getDirFromUILanguage } from '@/utils/rtl';
import { useDeviceControlStore } from '@/store/deviceStore';
import { useThemeStore } from '@/store/themeStore';
import { eventDispatcher } from '@/utils/event';
import type { FooterBarProps, NavigationHandlers, FooterBarChildProps } from './types';
import { debounce } from '@/utils/debounce';
import { getChapterScreensVersion, subscribeChapterScreens } from '@/utils/chapterScreens';
import { getScreenPageFraction, getScreenPageInfo, usesScreenPages } from '../../utils/screenPages';
import { isForcedMobileLayout } from '../../utils/mobileLayout';
import { RSVPControl } from '../rsvp';
import MobileFooterBar from './MobileFooterBar';
import DesktopFooterBar from './DesktopFooterBar';
import { getFooterBarPosition, HORIZONTAL_SCROLLBAR_LIFT } from './position';
import TTSControl from '../tts/TTSControl';

const NextComicChapter = React.lazy(() => import('./NextComicChapter'));

const FooterBar: React.FC<FooterBarProps> = ({
  bookKey,
  bookFormat,
  isHoveredAnim,
  gridInsets,
  overlayInsets = gridInsets,
}) => {
  const _ = useTranslation();
  const isUiRtl = getDirFromUILanguage() === 'rtl';
  const { appService } = useEnv();
  const isIPhoneDuo = useThemeStore((s) => s.isIPhoneDuo);
  const navigationBarInsets = useThemeStore((s) => s.navigationBarInsets);
  // The book's config and progress change on every page turn and progress
  // save; the footer shows neither, and its callbacks read them when they run.
  const getConfig = useBookDataStore((s) => s.getConfig);
  const setConfig = useBookDataStore((s) => s.setConfig);
  const isFixedLayout = useBookDataStore((s) => !!s.getBookData(bookKey)?.isFixedLayout);
  const singleBook = useReaderStore((s) => s.bookKeys?.length === 1);
  const book = useBookDataStore((s) => s.getBookData(bookKey)?.book);
  const sections = useBookDataStore((s) => s.getBookData(bookKey)?.bookDoc?.sections);
  // Selected, not whole stores: an opening book updates the reader store many times, and this
  // re-renders with its panels and buttons. It follows its book's view state (settings, the view).
  const hoveredBookKey = useReaderStore((s) => s.hoveredBookKey);
  const setHoveredBookKey = useReaderStore((s) => s.setHoveredBookKey);
  const bottomBarTab = useReaderStore((s) => s.bottomBarTab);
  const setBottomBarTab = useReaderStore((s) => s.setBottomBarTab);
  const getView = useReaderStore((s) => s.getView);
  const getViewState = useReaderStore((s) => s.getViewState);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  useBookViewState(bookKey);
  const firstPageShown = useFirstPageShown(bookKey);
  const isSideBarVisible = useSidebarStore((s) => s.isSideBarVisible);
  const isSideBarPinned = useSidebarStore((s) => s.isSideBarPinned);
  const setSideBarVisible = useSidebarStore((s) => s.setSideBarVisible);
  const setSideBarBookKey = useSidebarStore((s) => s.setSideBarBookKey);
  const setSearchBarVisible = useSidebarStore((s) => s.setSearchBarVisible);
  const acquireBackKeyInterception = useDeviceControlStore((s) => s.acquireBackKeyInterception);
  const releaseBackKeyInterception = useDeviceControlStore((s) => s.releaseBackKeyInterception);

  const view = getView(bookKey);
  const viewState = getViewState(bookKey);
  const viewSettings = getViewSettings(bookKey);

  const actionTab = hoveredBookKey === bookKey ? bottomBarTab : '';
  const isVisible = hoveredBookKey === bookKey;
  // The hidden footer builds its bars and panels once the book's first page is on screen, so they
  // don't hold the page back (or at once if shown before that).
  const showTools = firstPageShown || isVisible;

  const annotationHovered = useAnnotationHovered(view);
  const isWindowFocusRestore = useWindowFocusRestore();

  // A hidden footer keeps the position it last showed and catches up in the
  // render that shows it: following every page turn re-rendered all its
  // panels and buttons for nothing. A shown footer follows the turns.
  const progress = useReaderProgressStore((s) =>
    isVisible ? (s.progresses[bookKey] ?? null) : null,
  );
  const [shown, setShown] = useState(() => getBookProgress(bookKey));
  if (isVisible && progress !== shown) setShown(progress);
  const shownProgress = isVisible ? progress : shown;
  const { section: shownSection, pageinfo: shownPageinfo } = shownProgress ?? {};
  // With Stable Page Numbers off the slider moves through the screen pages
  // its label and the footer count.
  const screenPages = usesScreenPages(viewSettings, isFixedLayout, sections);
  const screensVersion = useSyncExternalStore(subscribeChapterScreens, getChapterScreensVersion);
  const progressInfo = useMemo(
    () =>
      FIXED_LAYOUT_FORMATS.has(bookFormat)
        ? shownSection
        : screenPages && shownProgress
          ? getScreenPageInfo(bookKey, view, sections!, shownProgress)
          : shownPageinfo,
    [
      bookFormat,
      shownSection,
      shownPageinfo,
      screenPages,
      bookKey,
      view,
      sections,
      shownProgress,
      screensVersion,
    ],
  );

  const progressValid = !!progressInfo && progressInfo.total > 0 && progressInfo.current >= 0;
  const progressFraction = useMemo(() => {
    if (progressValid && progressInfo.total > 0 && progressInfo.current >= 0) {
      return (progressInfo.current + 1) / progressInfo.total;
    }
    return 0;
  }, [progressValid, progressInfo]);

  const handleProgressChange = useMemo(
    () =>
      debounce((value: number) => {
        if (!view) return;
        // Each move is a step of one run, so Back returns to where the drag began.
        if (screenPages) {
          // The page the label previews: (page + 1) / total is the slider's
          // position for a page.
          const { total } = getScreenPageInfo(bookKey, view, sections!, getBookProgress(bookKey));
          const page = Math.max(0, Math.ceil((value / 100) * total) - 1);
          const fraction = getScreenPageFraction(bookKey, view, sections!, page);
          if (fraction !== null) view.goTo({ fraction }, { step: 'slider' });
        } else {
          view.goTo({ fraction: value / 100.0 }, { step: 'slider' });
        }
      }, 100),
    [view, screenPages, bookKey, sections],
  );

  const handleGoPrevPage = useCallback(() => {
    view?.renderer.prev(undefined, { discrete: true });
  }, [view]);

  const handleGoNextPage = useCallback(() => {
    view?.renderer.next(undefined, { discrete: true });
  }, [view]);

  const handleGoPrevSection = useCallback(() => {
    view?.renderer.prevSection?.();
  }, [view]);

  const handleGoNextSection = useCallback(() => {
    view?.renderer.nextSection?.();
  }, [view]);

  const handleGoBack = useCallback(() => {
    view?.history.back();
  }, [view]);

  const handleGoForward = useCallback(() => {
    view?.history.forward();
  }, [view]);

  const handleSpeakText = useCallback(async () => {
    const viewState = getViewState(bookKey);
    if (!view || !getBookProgress(bookKey) || !viewState) return;

    const eventType = viewState.ttsEnabled ? 'tts-stop' : 'tts-speak';
    eventDispatcher.dispatch(eventType, { bookKey });
  }, [view, getViewState, bookKey]);

  const handleSetActionTab = useCallback(
    (tab: string) => {
      const config = getConfig(bookKey);
      setBottomBarTab(bottomBarTab === tab ? '' : tab);

      if (tab === 'tts') {
        if (viewState?.ttsEnabled) {
          setHoveredBookKey('');
        }
        handleSpeakText();
      } else if (tab === 'toc') {
        setHoveredBookKey('');
        if (config?.viewSettings) {
          setConfig(bookKey, { viewSettings: { ...config.viewSettings, sideBarTab: 'toc' } });
        }
        setSideBarBookKey(bookKey);
        setSearchBarVisible(false);
        setSideBarVisible(true);
      } else if (tab === 'note') {
        setHoveredBookKey('');
        setSideBarBookKey(bookKey);
        setSideBarVisible(true);
        if (config?.viewSettings) {
          setConfig(bookKey, {
            viewSettings: { ...config.viewSettings, sideBarTab: 'annotations' },
          });
        }
      }
    },
    [
      getConfig,
      bookKey,
      bottomBarTab,
      viewState?.ttsEnabled,
      setConfig,
      setBottomBarTab,
      setSideBarVisible,
      setSideBarBookKey,
      setSearchBarVisible,
      setHoveredBookKey,
      handleSpeakText,
    ],
  );

  const navigationHandlers: NavigationHandlers = useMemo(
    () => ({
      onPrevPage: handleGoPrevPage,
      onNextPage: handleGoNextPage,
      onPrevSection: handleGoPrevSection,
      onNextSection: handleGoNextSection,
      onGoBack: handleGoBack,
      onGoForward: handleGoForward,
      onProgressChange: handleProgressChange,
    }),
    [
      handleGoPrevPage,
      handleGoNextPage,
      handleGoPrevSection,
      handleGoNextSection,
      handleGoBack,
      handleGoForward,
      handleProgressChange,
    ],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent | CustomEvent) => {
      if (event instanceof CustomEvent) {
        if (event.detail.keyName === 'Back') {
          setHoveredBookKey('');
          (document.activeElement as HTMLElement)?.blur();
          return true;
        }
      } else {
        if (event.key === 'Escape') {
          setHoveredBookKey('');
          (document.activeElement as HTMLElement)?.blur();
        }
        event.stopPropagation();
      }
      return false;
    },
    [setHoveredBookKey],
  );

  useEffect(() => {
    if (!appService?.isAndroidApp) return;

    if (hoveredBookKey) {
      acquireBackKeyInterception();
      eventDispatcher.onSync('native-key-down', handleKeyDown);
    }
    return () => {
      if (hoveredBookKey) {
        releaseBackKeyInterception();
        eventDispatcher.offSync('native-key-down', handleKeyDown);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hoveredBookKey]);

  const footerBarRef = useRef<HTMLDivElement>(null);
  useSpatialNavigation(footerBarRef, isVisible);

  const forceMobileLayout = isForcedMobileLayout(appService?.isMobile, isIPhoneDuo);

  const hasMobileLayout = forceMobileLayout || window.innerWidth < 640;
  const position = getFooterBarPosition(hasMobileLayout, isSideBarPinned);

  // A fixed bar spans the screen, so it meets Android's navigation buttons
  // whichever book it is for.
  const barInsets = useMemo(
    () =>
      navigationBarInsets && position === 'fixed'
        ? { ...gridInsets, left: navigationBarInsets.left, right: navigationBarInsets.right }
        : gridInsets,
    [gridInsets, navigationBarInsets, position],
  );

  const commonProps: FooterBarChildProps = {
    bookKey,
    gridInsets: barInsets,
    actionTab,
    progressValid,
    progressFraction,
    navigationHandlers,
    forceMobileLayout,
    onSetActionTab: handleSetActionTab,
    onSpeakText: handleSpeakText,
  };

  const needHorizontalScroll =
    (viewSettings?.vertical && viewSettings?.scrolled) ||
    (isFixedLayout && viewSettings?.zoomLevel && viewSettings.zoomLevel > 100);

  const containerClasses = clsx(
    'footer-bar shadow-xs bottom-0 start-0 z-10 flex w-full flex-col',
    !forceMobileLayout && 'sm:h-[52px] sm:bg-base-100 not-eink:sm:border-none',
    'not-eink:border-base-300/50 eink:border-base-content border-t',
    'transition-[opacity,transform] duration-300',
    position,
    appService?.hasRoundedWindow &&
      (isUiRtl ? 'rounded-window-bottom-left' : 'rounded-window-bottom-right'),
    !isSideBarVisible &&
      appService?.hasRoundedWindow &&
      (isUiRtl ? 'rounded-window-bottom-right' : 'rounded-window-bottom-left'),
    isHoveredAnim && 'hover-bar-anim',
    !forceMobileLayout &&
      (needHorizontalScroll
        ? [HORIZONTAL_SCROLLBAR_LIFT, 'sm:h-10! sm:justify-end']
        : 'sm:justify-center'),
    isVisible
      ? 'pointer-events-auto translate-y-0 opacity-100'
      : forceMobileLayout
        ? 'pointer-events-none translate-y-full opacity-0'
        : 'pointer-events-none translate-y-full opacity-0 sm:translate-y-0',
  );

  const isMobile = appService?.isMobile || window.innerWidth < 640;

  return (
    <>
      {/* Hover trigger area */}
      <div
        role='none'
        tabIndex={-1}
        className={clsx(
          'absolute bottom-0 start-0 z-10 flex h-[52px] w-full',
          needHorizontalScroll && [HORIZONTAL_SCROLLBAR_LIFT, 'sm:h-7!'],
          isMobile || annotationHovered ? 'pointer-events-none' : '',
        )}
        onMouseEnter={() => !isMobile && setHoveredBookKey(bookKey)}
        onTouchStart={() => !isMobile && setHoveredBookKey(bookKey)}
        // A pointer that crosses the strip straight into the book (coming up
        // from a taskbar that covers most of it) never enters the footer, so
        // the footer's own mouseleave never comes (#6999).
        onMouseLeave={(e) => {
          const rect = footerBarRef.current?.getBoundingClientRect();
          const inFooter =
            !!rect &&
            e.clientX >= rect.left &&
            e.clientX < rect.right &&
            e.clientY >= rect.top &&
            e.clientY < rect.bottom;
          if (!isMobile && !inFooter) setHoveredBookKey('');
        }}
      />

      {/* Main footer container */}
      <div
        ref={footerBarRef}
        role='contentinfo'
        aria-label={_('Footer Bar')}
        className={containerClasses}
        // Android's navigation buttons (#9231): the desktop row, on a tablet in
        // landscape, sits above them. The mobile layout reaches behind them and
        // pads its rows; a fixed one meets them whichever book it is for.
        style={
          !navigationBarInsets
            ? undefined
            : !hasMobileLayout
              ? { marginBottom: 'var(--cell-navigation-bar-bottom)' }
              : position === 'fixed'
                ? ({
                    '--cell-navigation-bar-bottom': `${navigationBarInsets.bottom}px`,
                  } as React.CSSProperties)
                : undefined
        }
        onFocus={() =>
          !appService?.isMobile && !isWindowFocusRestore() && setHoveredBookKey(bookKey)
        }
        onMouseLeave={() => window.innerWidth >= 640 && setHoveredBookKey('')}
      >
        {showTools && (
          <>
            {isVisible &&
              singleBook &&
              book?.format === 'CBZ' &&
              book.metadata?.series &&
              shownSection &&
              shownSection.current + 1 === shownSection.total && (
                <React.Suspense fallback={null}>
                  <NextComicChapter key={book.hash} book={book} />
                </React.Suspense>
              )}
            <MobileFooterBar {...commonProps} />
            <DesktopFooterBar {...commonProps} />
          </>
        )}
      </div>
      {isVisible && needHorizontalScroll && (
        <div className='bg-base-100 pointer-events-none absolute bottom-0 start-0 hidden h-[17px] w-full sm:block' />
      )}

      <TTSControl bookKey={bookKey} gridInsets={gridInsets} />
      <RSVPControl bookKey={bookKey} gridInsets={overlayInsets} />
    </>
  );
};

export default FooterBar;
