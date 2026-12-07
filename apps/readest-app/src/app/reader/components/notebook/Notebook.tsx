import clsx from 'clsx';
import dynamic from 'next/dynamic';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import { useSettingsStore } from '@/store/settingsStore';
import { useBookDataStore, useBookData, useBookConfig } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { NotebookTab, useNotebookStore } from '@/store/notebookStore';
import { dismissXRayError } from '@/services/xray/xrayService';
import { useAIChatStore } from '@/store/aiChatStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useThemeStore } from '@/store/themeStore';
import { useEnv } from '@/context/EnvContext';
import { useSwipeToDismiss } from '@/hooks/useSwipeToDismiss';
import { usePanelResize } from '@/hooks/usePanelResize';
import { eventDispatcher } from '@/utils/event';
import { BookNote } from '@/types/book';
import { getBookDirFromLanguage } from '@/utils/book';
import { getDirFromUILanguage } from '@/utils/rtl';
import { getPanelHorizontalInsetStyle, getPanelTopInset } from '@/utils/insets';
import { nextBooknoteStamp } from '@/utils/booknoteStamp';
import { Overlay } from '@/components/Overlay';
import { saveSysSettings } from '@/helpers/settings';
import useShortcuts from '@/hooks/useShortcuts';
import {
  flushNotebookDocument,
  useNotebookDocumentCoordinator,
} from '../../hooks/useNotebookDocumentCoordinator';
import AIAssistant from './AIAssistant';
import DictionaryView from './DictionaryView';
import NotebookHeader from './Header';
import NotebookEditor from './NotebookEditor';
import NotebookTabNavigation from './NotebookTabNavigation';

const XRayView = dynamic(() => import('./XRayView'), { ssr: false });

const MIN_NOTEBOOK_WIDTH = 0.15;
const MAX_NOTEBOOK_WIDTH = 0.45;

const Notebook: React.FC = () => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { settings } = useSettingsStore();
  const { updateAppTheme, safeAreaInsets, systemUIVisible, statusBarHeight, isIPhoneDuo } =
    useThemeStore();
  const { sideBarBookKey, setSideBarVisible, setSearchBarVisible, clearBooknotesNav } =
    useSidebarStore();
  const {
    notebookWidth,
    isNotebookVisible,
    isNotebookPinned,
    notebookActiveTab,
    getNotebookWidth,
    setNotebookWidth,
    setNotebookVisible,
    setNotebookPin,
    toggleNotebookPin,
    setNotebookActiveTab,
  } = useNotebookStore();
  const getConfig = useBookDataStore((s) => s.getConfig);
  const setConfig = useBookDataStore((s) => s.setConfig);
  const updateBooknotes = useBookDataStore((s) => s.updateBooknotes);
  const saveConfig = useBookDataStore((s) => s.saveConfig);
  const bookData = useBookData(sideBarBookKey);
  const hasBookDoc = Boolean(bookData?.bookDoc);
  const { getViewSettings } = useReaderStore();
  const { activeConversationId, activeConversationBookHash, currentBookHash } = useAIChatStore();
  const sideBarBookHash = sideBarBookKey?.split('-')[0] || '';
  const activeBookHash = activeConversationBookHash ?? currentBookHash;
  const scopedActiveConversationId =
    sideBarBookHash && activeConversationId && activeBookHash === sideBarBookHash
      ? activeConversationId
      : null;

  useNotebookDocumentCoordinator(sideBarBookKey);

  // As the sidebar decides it: a sheet on a phone-width window, and on a
  // tablet a panel that can pin beside the page (#7730).
  const isMobile = window.innerWidth < 640;
  const [isFullHeightInMobile, setIsFullHeightInMobile] = useState(isMobile);

  const hideNotebook = useCallback(() => {
    if (sideBarBookKey) void flushNotebookDocument(sideBarBookKey);
    setNotebookVisible(false);
    setIsFullHeightInMobile(isMobile);
  }, [isMobile, setNotebookVisible, sideBarBookKey]);

  const {
    panelRef: notebookRef,
    overlayRef,
    panelHeight: notebookHeight,
    handleVerticalDragStart,
  } = useSwipeToDismiss(hideNotebook, (data) => setIsFullHeightInMobile(data.clientY < 44));

  const handleHideNotebookShortcut = useCallback(() => {
    if (!isNotebookVisible || isNotebookPinned) return false;
    hideNotebook();
    return true;
  }, [hideNotebook, isNotebookPinned, isNotebookVisible]);

  useShortcuts({ onEscape: handleHideNotebookShortcut }, [handleHideNotebookShortcut]);

  const isEink =
    (sideBarBookKey ? getViewSettings(sideBarBookKey)?.isEink : undefined) ??
    settings.globalViewSettings?.isEink;

  useEffect(() => {
    if (isNotebookVisible) updateAppTheme(isEink ? 'base-100' : 'base-200');
  }, [isNotebookVisible, isEink, updateAppTheme]);

  // Only a visibility change resets the color: an e-ink change while hidden
  // must not repaint over an open sidebar.
  useEffect(() => {
    if (isNotebookVisible) {
      overlayRef.current = document.querySelector('.overlay') as HTMLDivElement | null;
    } else {
      updateAppTheme('base-100');
      overlayRef.current = null;
    }
  }, [isNotebookVisible, overlayRef, updateAppTheme]);

  useEffect(() => {
    setNotebookWidth(settings.globalReadSettings.notebookWidth);
    // As the sidebar does, a phone opens the book without the pinned panel over it.
    const pinned = !isMobile && settings.globalReadSettings.isNotebookPinned;
    setNotebookPin(pinned);
    setNotebookVisible(pinned);
    if (settings.globalReadSettings.notebookActiveTab) {
      setNotebookActiveTab(settings.globalReadSettings.notebookActiveTab);
    }
    // The settings store only hydrates the Notebook store when this panel mounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // By book hash, as errors are kept: a reopened book, or the same book in
  // another pane, has a new key but the same X-Ray.
  const viewedXRayBookRef = useRef<string | null>(null);

  useEffect(() => {
    const isXRayVisible = isNotebookVisible && notebookActiveTab === 'xray' && hasBookDoc;
    const book = isXRayVisible && sideBarBookKey ? sideBarBookKey.split('-')[0]! : null;
    const prevBook = viewedXRayBookRef.current;
    if (prevBook && prevBook !== book) dismissXRayError(prevBook);
    viewedXRayBookRef.current = book;
  }, [hasBookDoc, isNotebookVisible, notebookActiveTab, sideBarBookKey]);

  // Leaving the reader leaves the X-Ray tab too.
  useEffect(
    () => () => {
      if (viewedXRayBookRef.current) dismissXRayError(viewedXRayBookRef.current);
    },
    [],
  );

  useEffect(() => {
    const onNavigate = () => {
      if (!useNotebookStore.getState().isNotebookPinned) hideNotebook();
    };
    eventDispatcher.on('navigate', onNavigate);
    return () => eventDispatcher.off('navigate', onNavigate);
  }, [hideNotebook]);

  const handleNotebookResize = (newWidth: string) => {
    setNotebookWidth(newWidth);
    settings.globalReadSettings.notebookWidth = newWidth;
  };

  const handleTogglePin = () => {
    toggleNotebookPin();
    // As the sidebar does: an unpinned Notebook would float over the page.
    if (isNotebookPinned) hideNotebook();
    const globalReadSettings = settings.globalReadSettings;
    saveSysSettings(envConfig, 'globalReadSettings', {
      ...globalReadSettings,
      isNotebookPinned: !isNotebookPinned,
    });
  };

  const handleTabChange = (tab: NotebookTab) => {
    setNotebookActiveTab(tab);
    saveSysSettings(envConfig, 'globalReadSettings', {
      ...settings.globalReadSettings,
      notebookActiveTab: tab,
    });
  };

  const handleOpenAnnotations = () => {
    if (!sideBarBookKey) return;
    setSearchBarVisible(false);
    clearBooknotesNav(sideBarBookKey);
    const config = getConfig(sideBarBookKey);
    if (config) {
      setConfig(sideBarBookKey, {
        viewSettings: { ...config.viewSettings, sideBarTab: 'annotations' },
      });
    }
    setSideBarVisible(true);
    if (isMobile) hideNotebook();
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>('[data-annotations-heading]')?.focus();
    });
  };

  const handleDeleteExcerpt = (excerpt: BookNote) => {
    if (!sideBarBookKey) return;
    const config = getConfig(sideBarBookKey);
    if (!config?.booknotes) return;
    const booknotes = config.booknotes.map((note) =>
      note.id === excerpt.id && note.type === 'excerpt'
        ? { ...note, deletedAt: nextBooknoteStamp(note) }
        : note,
    );
    const updatedConfig = updateBooknotes(sideBarBookKey, booknotes);
    if (updatedConfig) void saveConfig(envConfig, sideBarBookKey, updatedConfig, settings);
  };

  const { handleResizeStart: handleDragStart, handleResizeKeyDown: handleDragKeyDown } =
    usePanelResize({
      side: 'end',
      minWidth: MIN_NOTEBOOK_WIDTH,
      maxWidth: MAX_NOTEBOOK_WIDTH,
      getWidth: getNotebookWidth,
      onResize: handleNotebookResize,
    });

  const bookConfig = useBookConfig(sideBarBookKey);
  if (!sideBarBookKey) return null;
  const excerptNotes = (bookConfig?.booknotes ?? [])
    .filter((note) => note.type === 'excerpt' && note.text && !note.deletedAt)
    .sort((a, b) => a.createdAt - b.createdAt);
  const viewSettings = getViewSettings(sideBarBookKey);
  if (!bookData?.bookDoc) return null;
  const languageDir = getBookDirFromLanguage(bookData.bookDoc.metadata.language);
  const panelDir = viewSettings?.rtl && languageDir === 'rtl' ? 'rtl' : 'ltr';
  // The panel takes the book's `dir`, but its screen edge follows the UI: the
  // right, or the left in an RTL UI.
  const uiRtl = getDirFromUILanguage() === 'rtl';

  return isNotebookVisible ? (
    <>
      {!isNotebookPinned && (
        <Overlay
          className={clsx('z-[45]', viewSettings?.isEink ? '' : 'bg-black/50 sm:bg-black/20')}
          onDismiss={hideNotebook}
        />
      )}
      <div
        ref={notebookRef}
        className={clsx(
          'notebook-container flex min-w-60 select-none flex-col',
          uiRtl ? 'left-0' : 'right-0',
          'full-height font-sans text-base font-normal transition-[padding-top] duration-300 sm:text-sm',
          viewSettings?.isEink ? 'bg-base-100' : 'bg-base-200',
          appService?.hasRoundedWindow &&
            (uiRtl
              ? 'rounded-window-top-left rounded-window-bottom-left'
              : 'rounded-window-top-right rounded-window-bottom-right'),
          isNotebookPinned ? 'z-20' : 'z-[45] shadow-2xl',
          // Physical edge: the rule faces the page whatever the book's `dir`.
          viewSettings?.isEink && clsx('border-base-content', uiRtl ? 'border-r' : 'border-l'),
        )}
        role='group'
        aria-label={_('Notebook')}
        dir={panelDir}
        style={{
          width: isMobile ? '100%' : notebookWidth,
          maxWidth: isMobile ? '100%' : `${MAX_NOTEBOOK_WIDTH * 100}%`,
          position: isMobile ? 'fixed' : isNotebookPinned ? 'relative' : 'absolute',
          paddingTop: `${getPanelTopInset({
            isMobile,
            isFullHeightInMobile,
            systemUIVisible,
            statusBarHeight,
            safeAreaInsets,
          })}px`,
          // iPhone Duo's status-bar strip reports as a large left/right inset
          // (#6307). A side panel is only padded on its screen edge.
          ...getPanelHorizontalInsetStyle(
            safeAreaInsets,
            isIPhoneDuo,
            isMobile,
            uiRtl ? 'left' : 'right',
          ),
        }}
      >
        <style jsx>{`
          @media (max-width: 640px) {
            .notebook-container {
              border-top-left-radius: 16px;
              border-top-right-radius: 16px;
            }
          }
        `}</style>
        <div
          className={clsx(
            'drag-bar absolute top-0 h-full w-0.5 cursor-col-resize bg-transparent p-2',
            uiRtl ? '-right-2' : '-left-2',
            isMobile && 'hidden',
          )}
          role='slider'
          tabIndex={0}
          aria-label={_('Resize Notebook')}
          aria-orientation='horizontal'
          aria-valuenow={parseFloat(notebookWidth)}
          onMouseDown={handleDragStart}
          onTouchStart={handleDragStart}
          onKeyDown={handleDragKeyDown}
        />
        <div className='shrink-0'>
          {isMobile && (
            <div
              role='slider'
              tabIndex={0}
              aria-label={_('Resize Notebook')}
              aria-orientation='vertical'
              aria-valuenow={notebookHeight.current}
              className='drag-handle flex h-6 max-h-6 min-h-6 w-full cursor-row-resize items-center justify-center'
              onMouseDown={handleVerticalDragStart}
              onTouchStart={handleVerticalDragStart}
            >
              <div className='bg-base-content/50 h-1 w-10 rounded-full' />
            </div>
          )}
          <NotebookHeader
            bookKey={sideBarBookKey}
            activeTab={notebookActiveTab}
            isPinned={isNotebookPinned}
            isFullScreenMobile={isMobile && isFullHeightInMobile}
            handleClose={hideNotebook}
            handleTogglePin={handleTogglePin}
          />
        </div>
        {notebookActiveTab === 'ai' ? (
          <div className='flex min-h-0 flex-1 flex-col'>
            <AIAssistant
              key={`${sideBarBookKey}:${scopedActiveConversationId ?? 'new'}`}
              bookKey={sideBarBookKey}
            />
          </div>
        ) : notebookActiveTab === 'dictionary' ? (
          <DictionaryView dir={panelDir} />
        ) : notebookActiveTab === 'xray' ? (
          <XRayView key={sideBarBookKey} bookKey={sideBarBookKey} />
        ) : (
          <NotebookEditor
            bookKey={sideBarBookKey}
            handleOpenAnnotations={handleOpenAnnotations}
            excerpts={excerptNotes}
            onDeleteExcerpt={handleDeleteExcerpt}
          />
        )}
        <div
          className='shrink-0'
          style={{ paddingBottom: `${(safeAreaInsets?.bottom || 0) / 2}px` }}
        >
          <NotebookTabNavigation activeTab={notebookActiveTab} onTabChange={handleTabChange} />
        </div>
      </div>
    </>
  ) : null;
};

export default Notebook;
