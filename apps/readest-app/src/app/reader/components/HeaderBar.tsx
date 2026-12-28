import clsx from 'clsx';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PiScribbleLoop } from 'react-icons/pi';
import { VscLibrary } from 'react-icons/vsc';
import { MdOutlineMenu } from 'react-icons/md';

import { Insets } from '@/types/misc';
import { useEnv } from '@/context/EnvContext';
import { useThemeStore } from '@/store/themeStore';
import { useReaderStore } from '@/store/readerStore';
import { useBookViewState } from '@/app/reader/hooks/useBookViewState';
import { useFirstPageShown } from '@/app/reader/hooks/useFirstPageShown';
import { useBookData, useBookDataStore } from '@/store/bookDataStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { useNotebookStore } from '@/store/notebookStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { useTrafficLightStore } from '@/store/trafficLightStore';
import { useTrafficLight } from '@/hooks/useTrafficLight';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { useAnnotationHovered } from '@/app/reader/hooks/useAnnotationHovered';
import { useSpatialNavigation } from '@/app/reader/hooks/useSpatialNavigation';
import { useWindowFocusRestore } from '@/app/reader/hooks/useWindowFocusRestore';
import { getHighlightColorHex } from '../utils/annotatorUtil';
import { annotationToolQuickActions } from './annotator/AnnotationTools';
import { AnnotationToolType } from '@/types/annotator';
import { saveViewSettings } from '@/helpers/settings';
import { getHeaderTriggerHeight, getHorizontalInsetStyle } from '@/utils/insets';
import { getBookDataAttributes } from '@/utils/book';
import { eventDispatcher } from '@/utils/event';
import { getDirFromUILanguage } from '@/utils/rtl';
import { isForcedMobileLayout } from '../utils/mobileLayout';
import { HighlighterIcon } from '@/components/HighlighterIcon';
import Button from '@/components/Button';
import Dropdown from '@/components/Dropdown';
import ModalPortal from '@/components/ModalPortal';
import WindowButtons from '@/components/WindowButtons';
import QuickActionMenu from './annotator/QuickActionMenu';
import AppearanceToggler from './AppearanceToggler';
import SidebarToggler from './SidebarToggler';
import BookmarkToggler from './BookmarkToggler';
import NotebookToggler from './NotebookToggler';
import TranslationToggler from './TranslationToggler';
import DuoBookModeToggler from './DuoBookModeToggler';
import ViewMenu from './ViewMenu';
import SyncInfoDialog from './SyncInfoDialog';

interface HeaderBarProps {
  bookKey: string;
  bookTitle: string;
  isTopLeft: boolean;
  isHoveredAnim: boolean;
  gridInsets: Insets;
  screenInsets: Insets;
  onCloseBook: (bookKey: string) => void;
  onGoToLibrary: () => void;
  onDropdownOpenChange?: (isOpen: boolean) => void;
}

const HeaderBar: React.FC<HeaderBarProps> = ({
  bookKey,
  bookTitle,
  isTopLeft,
  isHoveredAnim,
  gridInsets,
  screenInsets,
  onCloseBook,
  onGoToLibrary,
  onDropdownOpenChange,
}) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { settings } = useSettingsStore();
  const headerRef = useRef<HTMLDivElement>(null);
  const { isTrafficLightVisible } = useTrafficLight(headerRef);
  const { trafficLightInFullscreen, setTrafficLightVisibility } = useTrafficLightStore();
  // Selected, not whole stores: an opening book updates the reader store many times, and this
  // re-renders with all its buttons. It follows its book's view state (its settings, the view).
  const bookKeys = useReaderStore((s) => s.bookKeys);
  const hoveredBookKey = useReaderStore((s) => s.hoveredBookKey);
  const getView = useReaderStore((s) => s.getView);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const setHoveredBookKey = useReaderStore((s) => s.setHoveredBookKey);
  useBookViewState(bookKey);
  const firstPageShown = useFirstPageShown(bookKey);
  const { isDarkMode, systemUIVisible, statusBarHeight, isIPhoneDuo, navigationBarInsets } =
    useThemeStore();
  const isSideBarVisible = useSidebarStore((s) => s.isSideBarVisible);
  const getIsSideBarVisible = useSidebarStore((s) => s.getIsSideBarVisible);
  const isNotebookVisible = useNotebookStore((s) => s.isNotebookVisible);
  const getIsNotebookVisible = useNotebookStore((s) => s.getIsNotebookVisible);
  // macOS draws the traffic lights at the window's top left, over the panel
  // on that edge: the sidebar, or the notebook in an RTL UI.
  const uiRtl = getDirFromUILanguage() === 'rtl';
  const isTopLeftPanelVisible = uiRtl ? isNotebookVisible : isSideBarVisible;
  const viewSettings = getViewSettings(bookKey);
  const bookData = useBookData(bookKey);
  // Readest Cloud's per-book stamps. Includes the PUSH stamps so this agrees
  // with the View menu's sync row, which has always counted them — otherwise
  // the row could read "Synced 2 minutes ago" while this dialog said "Never
  // synced" for the same book. Selected as one number: the config itself
  // changes on every progress save (updatedAt), which the header doesn't show.
  const nativeLastSyncedAt = useBookDataStore((s) => {
    const bookConfig = s.getConfig(bookKey);
    return (
      Math.max(
        bookConfig?.lastSyncedAtConfig || 0,
        bookConfig?.lastSyncedAtNotes || 0,
        bookConfig?.lastPushedAtConfig || 0,
        bookConfig?.lastPushedAtNotes || 0,
      ) || undefined
    );
  });

  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [isMetaHashDialogOpen, setIsMetaHashDialogOpen] = useState(false);
  const [headerWidth, setHeaderWidth] = useState(0);
  const view = getView(bookKey);
  const iconSize18 = useResponsiveSize(18);

  const annotationHovered = useAnnotationHovered(view);
  const isWindowFocusRestore = useWindowFocusRestore();

  const enableAnnotationQuickActions = viewSettings?.enableAnnotationQuickActions;
  const annotationQuickActionButton =
    annotationToolQuickActions.find(
      (button) => button.type === viewSettings?.annotationQuickAction,
    ) || annotationToolQuickActions[0]!;
  const annotationQuickAction = viewSettings?.annotationQuickAction;
  const AnnotationToolQuickActionIcon = annotationQuickActionButton.Icon;
  const highlightStyle = settings.globalReadSettings.highlightStyle;
  const highlightColor = settings.globalReadSettings.highlightStyles[highlightStyle];
  const highlightHexColor = getHighlightColorHex(settings, highlightColor);

  const handleToggleDropdown = (isOpen: boolean) => {
    setIsDropdownOpen(isOpen);
    onDropdownOpenChange?.(isOpen);
    if (!isOpen) setHoveredBookKey('');
  };

  const handleAnnotationQuickActionSelect = (action: AnnotationToolType | null) => {
    if (viewSettings?.annotationQuickAction === action) action = null;
    saveViewSettings(envConfig, bookKey, 'annotationQuickAction', action, false, true);
  };

  useEffect(() => {
    if (!appService?.hasTrafficLight) return;

    if (hoveredBookKey === bookKey && isTopLeft) {
      setTrafficLightVisibility(true);
      return;
    }
    if (hoveredBookKey) return;
    // The hide is deferred so a pointer crossing from one hover target to the
    // next doesn't flash the buttons off. Cancel it on unmount: closing the
    // last book writes `hoveredBookKey = null` and then routes to the library,
    // so an uncancelled timer comes due after the library header has already
    // asked for the buttons and hides them there (#6222). `getIsSideBarVisible`
    // is why an open sidebar masked this — it short-circuits the same hide.
    const timeout = setTimeout(() => {
      if (!(getDirFromUILanguage() === 'rtl' ? getIsNotebookVisible() : getIsSideBarVisible())) {
        setTrafficLightVisibility(false);
      }
    }, 100);
    return () => clearTimeout(timeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appService, hoveredBookKey]);

  useEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setHeaderWidth(entry.contentRect.width);
    });
    observer.observe(header);
    return () => observer.disconnect();
  }, []);

  // Check if mouse is outside header area to avoid false positive event of MouseLeave when clicking inside header on Windows
  // The top edge itself counts as inside: a pointer pushed against the top of a
  // maximized window sits at y=0 and can't leave upward (#7015).
  const isMouseOutsideHeader = useCallback((clientX: number, clientY: number) => {
    if (!headerRef.current) return true;

    const rect = headerRef.current.getBoundingClientRect();
    return (
      clientX <= rect.left || clientX >= rect.right || clientY < rect.top || clientY >= rect.bottom
    );
  }, []);

  const isHeaderCompact = headerWidth > 0 && headerWidth < 350;
  const insets = window.innerWidth < 640 ? screenInsets : gridInsets;
  const isHeaderVisible = hoveredBookKey === bookKey || isDropdownOpen;
  // The hidden header builds its tools once the book's first page is on screen, so they don't
  // hold the page back (or at once if shown before that). The bookmark toggler marks the page's
  // bookmark and takes the bookmark shortcut, so it is there from the start.
  const showTools = firstPageShown || isHeaderVisible;
  const isMobile = appService?.isMobile || window.innerWidth < 640;
  const forceMobileLayout = isForcedMobileLayout(appService?.isMobile, isIPhoneDuo);
  const triggerHeight = viewSettings ? getHeaderTriggerHeight(gridInsets.top, viewSettings) : 0;

  useSpatialNavigation(headerRef, isHeaderVisible);
  const trafficLightInHeader =
    appService?.hasTrafficLight && !trafficLightInFullscreen && !isTopLeftPanelVisible && isTopLeft;
  const windowButtonVisible =
    appService?.hasWindowBar && !isTrafficLightVisible && !trafficLightInHeader;
  // Centered on the whole bar, a title takes up to half of it. On a narrower bar the
  // buttons reach into that half, so there it gets the space between them.
  const isTitleCentered = !windowButtonVisible && headerWidth >= 1200;

  return (
    <div
      className={clsx(
        // pointer-events-none: the wrapper is as tall as its safe-area
        // padding, so on notch devices its box covers the top inset strip and
        // swallowed long presses on text rendered there (#5429) — children
        // that take input restore pointer-events themselves.
        'pointer-events-none left-0 top-0 w-full',
        isHeaderVisible && 'bg-base-100',
        window.innerWidth < 640 ? 'fixed z-20' : 'absolute',
      )}
      style={{
        paddingTop: appService?.hasSafeAreaInset ? `${insets.top}px` : '0px',
      }}
    >
      {/*
        Hover trigger area. Mobile has no hover and toggles the bars by tapping
        the page (usePagination), so this must not take pointer events there —
        it used to be a fixed 44px tall, the same as the default page-header
        margin, so with the page header off (compact 16px margin) it covered the
        first line of text and swallowed long presses on it (#5429). Mirrors the
        footer's trigger. Its height now tracks the content top on every
        platform, so the strip can never reach past where the text starts and
        block a selection (#4977).
      */}
      <div
        role='none'
        tabIndex={-1}
        className={clsx(
          'absolute top-0 z-10 w-full',
          isMobile || annotationHovered ? 'pointer-events-none' : 'pointer-events-auto',
        )}
        style={{ height: `${triggerHeight}px` }}
        onClick={() => setHoveredBookKey(bookKey)}
        onMouseEnter={() => !appService?.isMobile && setHoveredBookKey(bookKey)}
        onTouchStart={() => !appService?.isMobile && setHoveredBookKey(bookKey)}
        // A pointer that crosses the strip straight into the book never enters
        // the header, so the header's own mouseleave never comes (#6999).
        onMouseLeave={(e) => {
          if (!appService?.isMobile && isMouseOutsideHeader(e.clientX, e.clientY)) {
            setHoveredBookKey('');
          }
        }}
      />
      <div
        className={clsx(
          'bg-base-100 absolute left-0 right-0 top-0 z-10',
          appService?.hasRoundedWindow &&
            (uiRtl ? 'rounded-window-top-left' : 'rounded-window-top-right'),
          isHeaderVisible ? 'visible' : 'hidden',
        )}
        style={{
          height: systemUIVisible ? `${Math.max(insets.top, statusBarHeight)}px` : '0px',
        }}
      />
      <div
        ref={headerRef}
        role='banner'
        aria-label={_('Header Bar')}
        className={clsx(
          `header-bar bg-base-100 absolute top-0 flex h-11 w-full items-center`,
          // The desktop wrapper has no z-index, so at z-10 the open menu ties
          // with the page chrome rendered later (the footer's tap strip) and
          // loses where they overlap (#7966).
          isDropdownOpen ? 'z-20' : 'z-10',
          `shadow-xs eink:border-b eink:border-base-content transition-[opacity,margin-top] duration-300`,
          // The traffic lights sit on the left: the header's start, or its end
          // in an RTL UI.
          trafficLightInHeader && !uiRtl ? 'pl-20' : isSideBarVisible ? 'ps-4' : 'ps-4 sm:ps-1.5',
          trafficLightInHeader && uiRtl ? 'pl-20' : 'pe-4',
          appService?.hasRoundedWindow &&
            (uiRtl ? 'rounded-window-top-left' : 'rounded-window-top-right'),
          !isSideBarVisible &&
            appService?.hasRoundedWindow &&
            (uiRtl ? 'rounded-window-top-right' : 'rounded-window-top-left'),
          isHoveredAnim && 'hover-bar-anim',
          isHeaderVisible ? 'pointer-events-auto visible' : 'pointer-events-none opacity-0',
          isDropdownOpen && 'header-bar-pinned',
        )}
        style={{
          marginTop: systemUIVisible
            ? `${Math.max(insets.top, statusBarHeight)}px`
            : `${insets.top}px`,
          // iPhone Duo's status-bar strip reports as a large left/right inset
          // (#6307); clear it without losing the header's own ps-4/pr-4 padding.
          // Android's navigation buttons take a side of a phone in landscape.
          ...getHorizontalInsetStyle(insets, isIPhoneDuo || !!navigationBarInsets, 16),
        }}
        onFocus={() =>
          !appService?.isMobile && !isWindowFocusRestore() && setHoveredBookKey(bookKey)
        }
        onMouseLeave={(e) => {
          if (!appService?.isMobile && isMouseOutsideHeader(e.clientX, e.clientY)) {
            setHoveredBookKey('');
          }
        }}
      >
        <div className='header-tools-start bg-base-100 sidebar-bookmark-toggler z-20 flex h-full min-w-0 items-center gap-x-4 pe-2 max-[350px]:gap-x-2'>
          {/* h-full so this scroller spans the whole bar: `overflow-x-auto`
              also clips vertically, and shrink-wrapped to the 32px icons it
              cut the buttons' touch halos back down to 32px (#5401). */}
          {/* no-scrollbar: the overlay scrollbar of `overflow-x-auto` owns a
              hit-test strip at the scroller's bottom edge on Android, which
              cut the touch halos short of the 44px target (#5401) —
              `scrollbar-width: none` alone does not remove that strip.
              px-1.5 reserves the 6px each 44px halo extends past its 32px
              button, so the halos do not create a draggable scroll range. */}
          <div className='no-scrollbar flex h-full min-w-0 items-center gap-x-4 overflow-x-auto px-1.5 max-[350px]:gap-x-2'>
            {/* Tablets keep the toggle top-left in every orientation, where
                it sits on desktop, so it is not mistaken for Go to Library
                (#7292). Phones are hidden by `sm:`; iPhone Duo keeps the
                phone bars, whose TOC tab opens this sidebar (#5634). */}
            {showTools && !isSideBarVisible && !(forceMobileLayout && isIPhoneDuo) && (
              <div className='hidden sm:flex'>
                <SidebarToggler bookKey={bookKey} />
              </div>
            )}
            {showTools && (
              <button
                title={_('Go to Library')}
                className='btn btn-ghost hidden h-8 min-h-8 w-8 p-0 sm:flex'
                onClick={onGoToLibrary}
              >
                <VscLibrary size={iconSize18} className='fill-base-content' />
              </button>
            )}
            <BookmarkToggler bookKey={bookKey} />
            {showTools && <DuoBookModeToggler bookKey={bookKey} />}
            {/* Last in the scroller, so it sits beside the Quick Action
                button: the two instant tools stay together (#8044). */}
            {showTools && viewSettings?.showInstantDrawButton && (
              <Button
                icon={<PiScribbleLoop size={iconSize18} />}
                label={_('Instant {{action}}', { action: _('Draw') })}
                onClick={() =>
                  eventDispatcher.dispatch('handwriting', { action: 'toggle', bookKey })
                }
              />
            )}
          </div>
          {showTools && enableAnnotationQuickActions && (
            <Dropdown
              label={
                annotationQuickAction
                  ? _('Disable Quick Action')
                  : _('Enable Quick Action on Selection')
              }
              className='exclude-title-bar-mousedown dropdown-bottom dropdown-center'
              menuClassName='relative!'
              buttonClassName={clsx(
                'btn btn-ghost h-8 min-h-8 w-8 p-0',
                viewSettings?.annotationQuickAction && 'bg-base-300/50',
              )}
              toggleButton={
                annotationQuickAction === 'highlight' || annotationQuickAction === null ? (
                  <HighlighterIcon
                    size={iconSize18}
                    tipColor={annotationQuickAction === null ? '#8F8F8F' : highlightHexColor}
                    tipStyle={{
                      opacity: annotationQuickAction === null ? 0.5 : 0.8,
                      mixBlendMode: isDarkMode ? 'screen' : 'multiply',
                    }}
                  />
                ) : (
                  <AnnotationToolQuickActionIcon size={iconSize18} />
                )
              }
              onToggle={handleToggleDropdown}
            >
              <QuickActionMenu
                bookKey={bookKey}
                selectedAction={viewSettings.annotationQuickAction}
                onActionSelect={handleAnnotationQuickActionSelect}
              />
            </Dropdown>
          )}
        </div>

        {showTools && (
          <>
            <div
              role='contentinfo'
              aria-label={_('Title') + ' - ' + bookTitle}
              className={clsx(
                'header-title z-15 bg-base-100 pointer-events-none hidden min-w-0 flex-1 items-center justify-center sm:flex',
                isTitleCentered && 'absolute inset-0',
                isHeaderCompact && 'hidden!',
              )}
              {...getBookDataAttributes(bookTitle, bookData?.book?.metadata)}
            >
              <div
                aria-hidden='true'
                className={clsx(
                  'line-clamp-1 text-center text-xs font-semibold',
                  isTitleCentered && 'max-w-[50%]',
                )}
              >
                {bookTitle}
              </div>
            </div>

            <div className='header-tools-end bg-base-100 z-20 ms-auto flex h-full min-w-max items-center gap-x-4 ps-2 max-[350px]:gap-x-2'>
              <AppearanceToggler
                bookKey={bookKey}
                hasFooterPanels={forceMobileLayout || window.innerWidth < 640}
                onToggle={handleToggleDropdown}
              />
              <TranslationToggler bookKey={bookKey} />
              <NotebookToggler bookKey={bookKey} />
              <Dropdown
                label={_('View Options')}
                containerClassName='h-8'
                className='exclude-title-bar-mousedown dropdown-bottom dropdown-end'
                buttonClassName='btn btn-ghost h-8 min-h-8 w-8 p-0 mt-0'
                toggleButton={<MdOutlineMenu />}
                onToggle={handleToggleDropdown}
              >
                <ViewMenu
                  bookKey={bookKey}
                  onShowMetaHashDialog={() => setIsMetaHashDialogOpen(true)}
                />
              </Dropdown>
              {isMetaHashDialogOpen && (
                <ModalPortal showOverlay={false}>
                  <SyncInfoDialog
                    isOpen={isMetaHashDialogOpen}
                    bookKey={bookKey}
                    metadata={bookData?.bookDoc?.metadata ?? bookData?.book?.metadata}
                    storedMetaHash={bookData?.book?.metaHash}
                    nativeLastSyncedAt={nativeLastSyncedAt}
                    onClose={() => setIsMetaHashDialogOpen(false)}
                  />
                </ModalPortal>
              )}
              <WindowButtons
                className='window-buttons flex items-center'
                headerRef={headerRef}
                showMinimize={bookKeys.length == 1 && windowButtonVisible}
                showMaximize={bookKeys.length == 1 && windowButtonVisible}
                closeButtonLabel={_('Close Book')}
                onClose={() => {
                  setHoveredBookKey(null);
                  onCloseBook(bookKey);
                }}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
};

// Memoized: its props hold still while pages turn, so a turn's re-render of the
// book cell skips the header and its buttons.
export default React.memo(HeaderBar);
