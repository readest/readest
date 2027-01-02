'use client';

import clsx from 'clsx';
import React, { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';

import { Book } from '@/types/book';
import { useEnv } from '@/context/EnvContext';
import { useAppShellVisible } from '@/context/AppShellContext';
import { useSettingsStore } from '@/store/settingsStore';
import { flushPendingLibrarySave, useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore } from '@/store/readerStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { useAndroidGamepadConnection } from '@/hooks/useAndroidGamepadConnection';
import { useGamepad } from '@/hooks/useGamepad';
import { useTranslation } from '@/hooks/useTranslation';
import { SystemSettings } from '@/types/settings';
import { parseOpenWithFiles } from '@/helpers/openWith';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { UnlistenFn } from '@tauri-apps/api/event';
import { tauriHandleClose, tauriHandleOnCloseWindow } from '@/utils/window';
import { isTauriAppPlatform } from '@/services/environment';
import { ttsSessionManager } from '@/services/tts/TTSSessionManager';
import { splitLibraryOpenIds } from '@/utils/audiobook';
import { uniqueId } from '@/utils/misc';
import { notifyLaunchReady } from '@/utils/launchReady';
import { eventDispatcher } from '@/utils/event';
import { releaseScreen } from '@/utils/holdScreen';
import { transitionAway } from '@/utils/viewTransition';
import {
  closeReaderWindowOrGoToLibrary,
  ensureMainLibraryWindow,
  navigateToLibrary,
  navigateToReader,
} from '@/utils/nav';
import { clearDiscordPresence } from '@/utils/discord';
import { getLockedPanX } from '../utils/lockedPan';
import { BOOK_IDS_SEPARATOR } from '@/services/constants';
import { saveBookMetadataEdit } from '@/services/bookMetadataEdit';
import { BookDetailModal } from '@/components/metadata';
import ShareBookDialog from '@/app/library/components/ShareBookDialog';
import { useAuth } from '@/context/AuthContext';
import { useNotebookDocumentStore } from '@/store/notebookDocumentStore';
import { canTransitionWithNotebookRecovery } from '../services/notebookDocumentCoordinator';
import {
  discardNotebookDocument,
  flushNotebookDocument,
} from '../hooks/useNotebookDocumentCoordinator';
import { writeTextToClipboard } from '@/utils/clipboard';

import useBooksManager from '../hooks/useBooksManager';
import useBookShortcuts from '../hooks/useBookShortcuts';
import Spinner from '@/components/Spinner';
import SideBar from './sidebar/SideBar';
import Notebook from './notebook/Notebook';
import LocalSendManager from '@/components/localsend/LocalSendManager';
import BooksGrid from './BooksGrid';
import AudiobookPairingDialog from './audiobook/AudiobookPairingDialog';
import GrimmoryUploadDialog from './grimmory/GrimmoryUploadDialog';
import HardcoverLinkDialog from './hardcover/HardcoverLinkDialog';
import PageboundLinkDialog from './pagebound/PageboundLinkDialog';
import NeoDBLinkDialog from './neodb/NeoDBLinkDialog';
import AniListLinkDialog from './anilist/AniListLinkDialog';
import ModalPortal from '@/components/ModalPortal';
import NotebookTransitionAlert from './notebook/NotebookTransitionAlert';
import OpeningCover from './OpeningCover';

// Loaded when it opens: it brings the AI providers, highlight.js and the Notion export with it.
const SettingsDialog = dynamic(() => import('@/components/settings/SettingsDialog'), {
  ssr: false,
});

/**
 * How long the close path waits for the Notion flush before giving up on it.
 * `tauriHandleOnCloseWindow` preventDefaults the close and awaits our callback,
 * so an unbounded flush would leave the window unclosable on a dead network.
 */
const NOTION_FLUSH_TIMEOUT_MS = 3000;

// The library has mounted. Its shelf rows can't be awaited: the virtual list
// measures before placing rows, and nothing is measured while the transition
// holds the old page on screen. The app may also serve the library at `/`.
const libraryArrived = () => !!document.querySelector('.bookshelf');

const ReaderContent: React.FC<{ ids?: string; settings: SystemSettings }> = ({ ids, settings }) => {
  const _ = useTranslation();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { envConfig, appService } = useEnv();
  const { bookKeys, dismissBook, getNextBookKey } = useBooksManager();
  // Selected, not whole stores: this renders the whole reader, and an opening book updates the
  // reader store many times.
  const sideBarBookKey = useSidebarStore((s) => s.sideBarBookKey);
  const setSideBarBookKey = useSidebarStore((s) => s.setSideBarBookKey);
  const saveSettings = useSettingsStore((s) => s.saveSettings);
  const getConfig = useBookDataStore((s) => s.getConfig);
  const setConfig = useBookDataStore((s) => s.setConfig);
  const getBookData = useBookDataStore((s) => s.getBookData);
  const saveConfig = useBookDataStore((s) => s.saveConfig);
  const getView = useReaderStore((s) => s.getView);
  const setBookKeys = useReaderStore((s) => s.setBookKeys);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const initViewState = useReaderStore((s) => s.initViewState);
  const getViewState = useReaderStore((s) => s.getViewState);
  const clearViewState = useReaderStore((s) => s.clearViewState);
  const isSettingsDialogOpen = useSettingsStore((s) => s.isSettingsDialogOpen);
  const settingsDialogBookKey = useSettingsStore((s) => s.settingsDialogBookKey);
  const [showDetailsBook, setShowDetailsBook] = useState<Book | null>(null);
  const [audiobookBookKey, setAudiobookBookKey] = useState<string | null>(null);
  const [grimmoryUploadBookKey, setGrimmoryUploadBookKey] = useState<string | null>(null);
  const [hardcoverLinkBookKey, setHardcoverLinkBookKey] = useState<string | null>(null);
  const [pageboundLinkBookKey, setPageboundLinkBookKey] = useState<string | null>(null);
  const [neodbLinkBookKey, setNeoDBLinkBookKey] = useState<string | null>(null);
  const [anilistLinkBookKey, setAniListLinkBookKey] = useState<string | null>(null);
  // What the render reads from the book data: which books are loaded, not their configs, which
  // change on every page turn.
  useBookDataStore((s) => s.getBookData(bookKeys?.[0] ?? '')?.book);
  useBookDataStore((s) => s.getBookData(bookKeys?.[0] ?? '')?.bookDoc);
  // ...and whether the first book's view settings are ready.
  useReaderStore((s) => !!s.viewStates[bookKeys?.[0] ?? '']?.viewSettings);
  useBookDataStore((s) => (audiobookBookKey ? s.getBookData(audiobookBookKey)?.bookDoc : null));
  const [shareDialogState, setShareDialogState] = useState<{
    book: Book;
    cfi: string | null;
  } | null>(null);
  const { user } = useAuth();
  const isInitiating = useRef(false);
  const [loading, setLoading] = useState(false);
  const [errorLoading, setErrorLoading] = useState(false);
  // A book whose document isn't in memory yet opens from its file, the long
  // wait, so its cover shows instead of the spinner until its first page is up
  // (#8902). A book reopened from memory is quick and keeps the spinner.
  const [opening, setOpening] = useState<{ key: string; book: Book } | null>(null);
  const openingView = useReaderStore((state) =>
    opening ? state.viewStates[opening.key]?.view : null,
  );
  const [blockedNotebookBookKey, setBlockedNotebookBookKey] = useState<string | null>(null);
  const pendingNotebookTransitionRef = useRef<(() => Promise<void>) | null>(null);

  useBookShortcuts({ sideBarBookKey, bookKeys });
  const isAndroidApp = appService?.isAndroidApp === true;
  // Settings > Behavior > Device > Gamepad Support. Off when the device's own
  // remapper already binds the controller to keys (issue #5979).
  const gamepadEnabled = useSettingsStore((state) => state.settings.gamepadEnabled) !== false;
  const androidGamepadConnected = useAndroidGamepadConnection(isAndroidApp && gamepadEnabled);
  // Android's native bridge gates the Web Gamepad API so Chromium polls only
  // while a controller exists. Other platforms retain the existing behavior.
  useGamepad({
    enabled: appService !== null && gamepadEnabled && (!isAndroidApp || androidGamepadConnected),
  });

  const loadBook = (id: string, key: string, isPrimary: boolean) =>
    initViewState(envConfig, id, key, isPrimary).catch((error) => {
      console.log('Error initializing book', key, error);
      setErrorLoading(true);
      releaseScreen();
      eventDispatcher.dispatch('toast', {
        message: _('Unable to open book'),
        callback: async () => {
          const service = await envConfig.getAppService();
          await closeReaderWindowOrGoToLibrary(service, router);
        },
        timeout: 2000,
        type: 'error',
      });
    });

  useEffect(() => {
    if (isInitiating.current) return;
    isInitiating.current = true;

    const pathname = window.location.pathname;
    const bookIds = ids || searchParams?.get('ids') || pathname.split('/reader/')[1] || '';
    const requestedIds = bookIds.split(BOOK_IDS_SEPARATOR).filter(Boolean);

    // A streaming audiobook has no document to load - a deep link naming one
    // (a stale bookmark, an "Open With" link, etc.) must not reach
    // initViewState/loadBookContent. A lone audiobook id redirects to the
    // player; one mixed into a multi-book deep link is just dropped, and the
    // rest of the reader opens normally. Same split the library's own open
    // paths use (src/utils/audiobook.ts), so a stray ABS id is handled
    // identically everywhere it could turn up.
    const { getBookByHash } = useLibraryStore.getState();
    const { audiobookHash, readerIds: initialIds } = splitLibraryOpenIds(
      requestedIds,
      getBookByHash,
    );
    if (audiobookHash) {
      router.replace(`/player?id=${audiobookHash}`);
      return;
    }
    // Back from a page opened over the reader, e.g. the account page (#6607):
    // the books are still open, so show them again instead of loading anew.
    if (useReaderStore.getState().areBooksOpen(initialIds)) return;
    const initialBookKeys = initialIds.map((id) => `${id}-${uniqueId()}`);
    const [firstId] = initialIds;
    const firstBook = firstId && !getBookData(firstId)?.bookDoc && getBookByHash(firstId);
    if (firstBook) setOpening({ key: initialBookKeys[0]!, book: firstBook });
    setBookKeys(initialBookKeys);
    const uniqueIds = new Set<string>();
    console.log('Initialize books', initialBookKeys);
    initialBookKeys.forEach((key, index) => {
      const id = key.split('-')[0]!;
      const isPrimary = !uniqueIds.has(id);
      uniqueIds.add(id);
      if (!getViewState(key)) {
        loadBook(id, key, isPrimary);
        if (index === 0) setSideBarBookKey(key);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const handleManageAudiobook = (event: CustomEvent) => {
      const detail = event.detail as { bookKey?: string } | undefined;
      if (detail?.bookKey) setAudiobookBookKey(detail.bookKey);
    };
    const handleUploadToGrimmory = (event: CustomEvent) => {
      const detail = event.detail as { bookKey?: string } | undefined;
      if (detail?.bookKey) setGrimmoryUploadBookKey(detail.bookKey);
    };
    const handleLinkHardcoverBook = (event: CustomEvent) => {
      const detail = event.detail as { bookKey?: string } | undefined;
      if (detail?.bookKey) setHardcoverLinkBookKey(detail.bookKey);
    };
    const handleLinkPageboundBook = (event: CustomEvent) => {
      const detail = event.detail as { bookKey?: string } | undefined;
      if (detail?.bookKey) setPageboundLinkBookKey(detail.bookKey);
    };
    const handleLinkNeoDBBook = (event: CustomEvent) => {
      const detail = event.detail as { bookKey?: string } | undefined;
      if (detail?.bookKey) setNeoDBLinkBookKey(detail.bookKey);
    };
    const handleLinkAniListSeries = (event: CustomEvent) => {
      const detail = event.detail as { bookKey?: string } | undefined;
      if (detail?.bookKey) setAniListLinkBookKey(detail.bookKey);
    };
    eventDispatcher.on('manage-audiobook', handleManageAudiobook);
    eventDispatcher.on('grimmory-upload-book', handleUploadToGrimmory);
    eventDispatcher.on('hardcover-link-book', handleLinkHardcoverBook);
    eventDispatcher.on('pagebound-link-book', handleLinkPageboundBook);
    eventDispatcher.on('neodb-link-book', handleLinkNeoDBBook);
    eventDispatcher.on('anilist-link-series', handleLinkAniListSeries);
    return () => {
      eventDispatcher.off('manage-audiobook', handleManageAudiobook);
      eventDispatcher.off('grimmory-upload-book', handleUploadToGrimmory);
      eventDispatcher.off('hardcover-link-book', handleLinkHardcoverBook);
      eventDispatcher.off('pagebound-link-book', handleLinkPageboundBook);
      eventDispatcher.off('neodb-link-book', handleLinkNeoDBBook);
      eventDispatcher.off('anilist-link-series', handleLinkAniListSeries);
    };
  }, []);

  useEffect(() => {
    const handleShowBookDetails = (event: CustomEvent) => {
      setShowDetailsBook(event.detail as Book);
      return true;
    };
    eventDispatcher.onSync('show-book-details', handleShowBookDetails);

    return () => {
      eventDispatcher.offSync('show-book-details', handleShowBookDetails);
    };
  }, []);

  useEffect(() => {
    const handleShareIntent = (event: CustomEvent) => {
      const detail = event.detail as { book: Book; cfi?: string | null } | undefined;
      if (!detail?.book) return;
      if (!user) {
        eventDispatcher.dispatch('toast', {
          type: 'info',
          message: _('Sign in to share books'),
          timeout: 2500,
        });
        return;
      }
      setShareDialogState({
        book: detail.book,
        cfi: detail.cfi ?? null,
      });
    };
    eventDispatcher.on('show-share-dialog', handleShareIntent);
    return () => {
      eventDispatcher.off('show-share-dialog', handleShareIntent);
    };
  }, [user, _]);

  useEffect(() => {
    if (bookKeys && bookKeys.length > 0) {
      const settings = useSettingsStore.getState().settings;
      const lastOpenBooks = bookKeys.map((key) => key.split('-')[0]!);
      if (settings.lastOpenBooks?.toString() !== lastOpenBooks.toString()) {
        settings.lastOpenBooks = lastOpenBooks;
        saveSettings(envConfig, settings);
      }
    }

    let unlistenOnCloseWindow: Promise<UnlistenFn>;
    if (appService?.hasWindow) {
      unlistenOnCloseWindow = tauriHandleOnCloseWindow(handleCloseBooks).catch((error) => {
        console.info('Failed to register close-window listener:', error);
        return () => {};
      });
    }
    window.addEventListener('beforeunload', handleCloseBooks);
    eventDispatcher.on('beforereload', handleCloseBooks);
    eventDispatcher.on('close-reader', handleCloseReaderToLibrary);
    eventDispatcher.on('go-to-library', handleCloseBooksToLibrary);
    eventDispatcher.on('read-next-book', handleReadNextBook);
    eventDispatcher.on('quit-app', handleCloseBooks);
    return () => {
      window.removeEventListener('beforeunload', handleCloseBooks);
      eventDispatcher.off('beforereload', handleCloseBooks);
      eventDispatcher.off('close-reader', handleCloseReaderToLibrary);
      eventDispatcher.off('go-to-library', handleCloseBooksToLibrary);
      eventDispatcher.off('read-next-book', handleReadNextBook);
      eventDispatcher.off('quit-app', handleCloseBooks);
      unlistenOnCloseWindow?.then((fn) => fn());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKeys, appService?.hasWindow]);

  // Closing waits for its saves, so one that fails (a full disk, say) would
  // keep the window open with the book already torn down. Its other saves then
  // fail as well: they share the question, and a No stands for all of them.
  const retrySaveRef = useRef<Promise<boolean> | undefined>(undefined);
  const saveOrAsk = async (save: () => Promise<void>) => {
    try {
      await save();
    } catch (error) {
      console.error('Failed to save on closing:', error);
      retrySaveRef.current ??= appService?.ask(
        _('Your latest changes could not be saved. Try again before closing?'),
      );
      if (!(await retrySaveRef.current)) return;
      retrySaveRef.current = undefined;
      await saveOrAsk(save);
    }
  };

  const saveBookConfig = async (bookKey: string) => {
    const { isPrimary } = getViewState(bookKey) || {};
    // Answers typed in the book's form fields wait for the reader to pause. A
    // second pane, which saves nothing here, saves its own as it unmounts.
    if (isPrimary) await eventDispatcher.dispatch('flush-form-fields', { bookKey });
    const config = getConfig(bookKey);
    const { book } = getBookData(bookKey) || {};
    if (isPrimary && book && config) {
      eventDispatcher.dispatch('sync-book-progress', { bookKey });
      eventDispatcher.dispatch('flush-kosync', { bookKey });
      eventDispatcher.dispatch('flush-hardcover-sync', { bookKey });
      // Persist locally before any remote flush. `beforeunload` and `quit-app`
      // can unload the document while a flush is still in flight, and losing
      // the reading position costs the user more than deferring a Notion push
      // (the push is idempotent and resumes on the next sync).
      await saveOrAsk(async () => {
        // Read at each try: they can change in another window while it asks.
        await saveConfig(envConfig, bookKey, config, useSettingsStore.getState().settings);
        // saveConfig defers the library.json write by minutes, and closing the
        // last window quits the app on Windows/Linux before it lands: the shelf
        // then shows the old progress on the next launch (#6623).
        await flushPendingLibrarySave();
      });
      await Promise.race([
        Promise.all([
          eventDispatcher.dispatch('flush-notion-sync', { bookKey }),
          eventDispatcher.dispatch('flush-obsidian-sync', { bookKey }),
        ]),
        new Promise<void>((resolve) => setTimeout(resolve, NOTION_FLUSH_TIMEOUT_MS)),
      ]);
    }
  };

  const saveConfigAndCloseBook = async (bookKey: string, keepTTSAlive = false) => {
    console.log('Closing book', bookKey);

    const viewState = getViewState(bookKey);
    if (viewState?.isPrimary && appService?.isDesktopApp) {
      await clearDiscordPresence(appService);
    }

    // Read before close() tears the pages down: a pan made since the last
    // page turn hasn't reached the config yet. Primary only, like the location.
    const panX = getLockedPanX(getView(bookKey), getViewSettings(bookKey));
    if (viewState?.isPrimary && panX !== undefined) setConfig(bookKey, { panX });
    try {
      getView(bookKey)?.close();
      getView(bookKey)?.remove();
    } catch {
      console.info('Error closing book', bookKey);
    }
    // Closes that keep the webview alive (back to library, Android back, pane
    // dismiss) let a live TTS session continue in the background;
    // webview-destroying closes (quit, window close, reload) hard-stop so the
    // media session and Android foreground service tear down with the page.
    eventDispatcher.dispatch(keepTTSAlive ? 'tts-close-book' : 'tts-stop', {
      bookKey,
    });
    await saveBookConfig(bookKey);
    clearViewState(bookKey);
  };

  const navigateBackToLibrary = () => {
    // A reader window never mounted the library, so its launch-only restores
    // are still armed and would reopen the book just closed.
    const { setCheckOpenWithBooks, setCheckLastOpenBooks } = useLibraryStore.getState();
    setCheckOpenWithBooks(false);
    setCheckLastOpenBooks(false);
    navigateToLibrary(router, '', undefined, true);
  };

  // Closing tears the book down before the library mounts, which flashed a
  // blank reader and an empty shelf. Capture the open book first so the
  // library slides in over it once its shelves are drawn.
  const leaveToLibrary = (leave: () => Promise<void>) =>
    appService?.supportsViewTransitionsAPI
      ? transitionAway(leave, libraryArrived, 'back')
      : leave();

  const saveSettingsAndGoToLibrary = () => {
    saveSettings(envConfig, settings);
    navigateBackToLibrary();
  };

  const runNotebookTransition = async (
    keys: string[],
    transition: () => Promise<void>,
  ): Promise<boolean> => {
    for (const key of keys) {
      await flushNotebookDocument(key);
      const bookHash = key.split('-')[0]!;
      if (!canTransitionWithNotebookRecovery(bookHash)) {
        pendingNotebookTransitionRef.current = async () => {
          await runNotebookTransition(keys, transition);
        };
        setBlockedNotebookBookKey(key);
        return false;
      }
    }
    pendingNotebookTransitionRef.current = null;
    setBlockedNotebookBookKey(null);
    await transition();
    return true;
  };

  const closeBooks = async (keepTTSAlive: boolean) => {
    await Promise.all(bookKeys.map((key) => saveConfigAndCloseBook(key, keepTTSAlive)));
    // Read at each try, as above.
    await saveOrAsk(() => saveSettings(envConfig, useSettingsStore.getState().settings));
  };

  const handleCloseReaderToLibrary = async (event: CustomEvent): Promise<void> => {
    const onClose = (event.detail as { onClose?: () => void } | undefined)?.onClose;
    await runNotebookTransition(bookKeys, async () => {
      const close = async () => {
        await closeBooks(true);
        onClose?.();
      };
      await (onClose ? leaveToLibrary(close) : close());
    });
  };

  // The next book of the series takes the place of the one just finished, in the
  // same window and history entry, so Back leaves it for the library. Its Read
  // Aloud stops: the player that could pause it goes with it.
  const handleReadNextBook = async (event: CustomEvent) => {
    const { bookHash } = event.detail as { bookHash: string };
    await runNotebookTransition(bookKeys, async () => {
      await closeBooks(false);
      retrySaveRef.current = undefined;
      const key = `${bookHash}-${uniqueId()}`;
      const book = useLibraryStore.getState().getBookByHash(bookHash);
      if (book && !getBookData(bookHash)?.bookDoc) setOpening({ key, book });
      setBookKeys([key]);
      loadBook(bookHash, key, true);
      setSideBarBookKey(key);
      navigateToReader(router, [bookHash], '', { scroll: false, replace: true });
    });
  };

  // Also wired directly to beforeunload/quit-app/window-close, which pass an
  // event object: only a literal `true` keeps TTS alive. Returns the close so
  // the window-close and quit paths can await it before the app exits; a
  // trigger that arrives mid-close joins the one already running.
  const closingBooksRef = useRef<Promise<void> | null>(null);
  const handleCloseBooks = (keepTTSAlive?: unknown) => {
    closingBooksRef.current ??= runNotebookTransition(bookKeys, () =>
      closeBooks(keepTTSAlive === true),
    )
      .then(() => {})
      .finally(() => {
        closingBooksRef.current = null;
      });
    return closingBooksRef.current;
  };

  // Leave once (B is easy to press twice): the reader is still mounted while the
  // books close and then while the library loads. Only a leave that didn't
  // happen can be tried again.
  const leavingToLibraryRef = useRef(false);
  const handleCloseBooksToLibrary = async () => {
    if (leavingToLibraryRef.current) return;
    leavingToLibraryRef.current = true;
    let left = false;
    try {
      left = await closeBooksToLibrary();
    } finally {
      leavingToLibraryRef.current = left;
    }
  };

  const closeBooksToLibrary = async () => {
    // SPA navigation in the main window (or on web) keeps the webview alive:
    // TTS may continue headless. Non-main Tauri windows close their webview
    // below, unless Read Aloud is live: its session and mini player belong to
    // this webview, so they go to the library here as well (#7523).
    return runNotebookTransition(bookKeys, async () => {
      if (
        isTauriAppPlatform() &&
        getCurrentWindow().label !== 'main' &&
        !ttsSessionManager.getActiveSession()
      ) {
        await closeBooks(true);
        if (appService) {
          await ensureMainLibraryWindow(appService);
        }
        await getCurrentWindow().close();
      } else {
        await leaveToLibrary(async () => {
          await closeBooks(true);
          navigateBackToLibrary();
        });
      }
    });
  };

  const handleCloseBook = async (bookKey: string) => {
    // Header X / pane close: an SPA-side close on web and the main window.
    // The Tauri window branches below destroy their webview, so they are
    // skipped while Read Aloud is live: the session keeps playing after the
    // book closes, and its mini player lives in this webview's library (#7523).
    const closeBook = async () => {
      await saveConfigAndCloseBook(bookKey, true);
      if (sideBarBookKey === bookKey) {
        setSideBarBookKey(getNextBookKey(sideBarBookKey));
      }
      dismissBook(bookKey);
    };
    await runNotebookTransition([bookKey], async () => {
      const isLastBook = bookKeys.every((key) => key === bookKey);
      // Without windows, closing the last book always returns to the library.
      if (isLastBook && !appService?.hasWindow) {
        await leaveToLibrary(async () => {
          await closeBook();
          saveSettingsAndGoToLibrary();
        });
        return;
      }
      await closeBook();
      // The books still open ask for themselves when they close.
      if (!isLastBook) retrySaveRef.current = undefined;
      if (isLastBook) {
        const openWithFiles = (await parseOpenWithFiles(appService)) || [];
        if (appService?.hasWindow && !ttsSessionManager.getActiveSession()) {
          if (openWithFiles.length > 0) {
            void tauriHandleOnCloseWindow(handleCloseBooks).catch((error) => {
              console.info('Failed to register close-window listener:', error);
            });
            await tauriHandleClose();
            return;
          }
          const currentWindow = getCurrentWindow();
          if (currentWindow.label.startsWith('reader')) {
            await currentWindow.close();
            return;
          }
        }
        saveSettingsAndGoToLibrary();
      }
    });
  };

  // The view relocates as its first page shows. Only that first page: a
  // viewer rebuilt later loads under the spinner.
  useEffect(() => {
    if (!openingView) return;
    const shown = () => setOpening(null);
    if (openingView.lastLocation) return shown();
    openingView.addEventListener('relocate', shown);
    return () => openingView.removeEventListener('relocate', shown);
  }, [openingView]);

  // A book parsed before the spinner's delay ends is as quick as a reopen, and
  // a book another replaces before its first page (Open With) is gone.
  const openedQuickly =
    !!opening && !loading && !!getBookData(opening.key)?.bookDoc && !!getViewSettings(opening.key);
  const openingReplaced = useReaderStore(
    (state) => !!opening && !state.bookKeys.includes(opening.key),
  );
  useEffect(() => {
    if (openedQuickly || openingReplaced) setOpening(null);
  }, [openedQuickly, openingReplaced]);

  // The book, its cover or spinner, or the error toast.
  const appShellVisible = useAppShellVisible();
  const firstBookKey = bookKeys?.[0];
  const hasVisibleContent =
    errorLoading ||
    (!!firstBookKey &&
      (loading || (!!getBookData(firstBookKey)?.bookDoc && !!getViewSettings(firstBookKey))));
  useEffect(() => {
    if (hasVisibleContent && appShellVisible) notifyLaunchReady();
  }, [hasVisibleContent, appShellVisible]);

  const isWebPwa = appService?.appPlatform === 'web' && appService.hasSafeAreaInset;
  if (!bookKeys || bookKeys.length === 0) return null;
  // Rendered at the same place in both branches below, so the cover stays up
  // as the reader mounts beneath it. A tap hides it, so a first page that
  // never shows can't keep the reader's header out of reach.
  const openingCover = opening && loading && !errorLoading && (
    <OpeningCover key='opening-cover' book={opening.book} onClick={() => setOpening(null)} />
  );
  const bookData = getBookData(bookKeys[0]!);
  const viewSettings = getViewSettings(bookKeys[0]!);
  if (!bookData || !bookData.book || !bookData.bookDoc || !viewSettings) {
    setTimeout(() => setLoading(true), 200);
    return (
      <>
        {loading && !errorLoading && (
          <div
            className={clsx(
              'hero hero-content full-height',
              isWebPwa && 'bg-base-100 fixed inset-0',
            )}
          >
            <Spinner loading={true} />
          </div>
        )}
        {openingCover}
      </>
    );
  }

  return (
    <>
      <div className='reader-content full-height flex'>
        <SideBar />
        <BooksGrid
          bookKeys={bookKeys}
          onCloseBook={handleCloseBook}
          onGoToLibrary={handleCloseBooksToLibrary}
        />
        {isSettingsDialogOpen && <SettingsDialog bookKey={settingsDialogBookKey} />}
        {audiobookBookKey && getBookData(audiobookBookKey)?.bookDoc && (
          <AudiobookPairingDialog
            bookKey={audiobookBookKey}
            bookDoc={getBookData(audiobookBookKey)!.bookDoc!}
            onClose={() => setAudiobookBookKey(null)}
          />
        )}
        {grimmoryUploadBookKey && (
          <GrimmoryUploadDialog
            key={grimmoryUploadBookKey}
            bookKey={grimmoryUploadBookKey}
            // Another book's can have taken its place by now.
            onClose={() =>
              setGrimmoryUploadBookKey((key) => (key === grimmoryUploadBookKey ? null : key))
            }
          />
        )}
        {hardcoverLinkBookKey && (
          <HardcoverLinkDialog
            bookKey={hardcoverLinkBookKey}
            onClose={() => setHardcoverLinkBookKey(null)}
          />
        )}
        {pageboundLinkBookKey && (
          <PageboundLinkDialog
            bookKey={pageboundLinkBookKey}
            onClose={() => setPageboundLinkBookKey(null)}
          />
        )}
        {neodbLinkBookKey && (
          <NeoDBLinkDialog bookKey={neodbLinkBookKey} onClose={() => setNeoDBLinkBookKey(null)} />
        )}
        {anilistLinkBookKey && (
          <AniListLinkDialog
            bookKey={anilistLinkBookKey}
            onClose={() => setAniListLinkBookKey(null)}
          />
        )}
        <Notebook />
        <LocalSendManager />
        {showDetailsBook && (
          <BookDetailModal
            isOpen={!!showDetailsBook}
            book={showDetailsBook}
            onClose={() => setShowDetailsBook(null)}
            handleBookMetadataUpdate={(book, metadata, tags) =>
              saveBookMetadataEdit(envConfig, book, metadata, tags, !!user)
            }
          />
        )}
        <ShareBookDialog
          isOpen={!!shareDialogState}
          book={shareDialogState?.book ?? null}
          cfi={shareDialogState?.cfi ?? null}
          onClose={() => setShareDialogState(null)}
        />
        {blockedNotebookBookKey && (
          <ModalPortal>
            <NotebookTransitionAlert
              onKeepOpen={() => {
                pendingNotebookTransitionRef.current = null;
                setBlockedNotebookBookKey(null);
              }}
              onCopy={() => {
                const bookHash = blockedNotebookBookKey.split('-')[0]!;
                const content =
                  useNotebookDocumentStore.getState().sessions[bookHash]?.content ?? '';
                void writeTextToClipboard(content);
                eventDispatcher.dispatch('toast', {
                  type: 'info',
                  message: _('Notebook draft copied to clipboard'),
                  timeout: 2000,
                });
              }}
              onDiscard={() => {
                const pending = pendingNotebookTransitionRef.current;
                discardNotebookDocument(blockedNotebookBookKey);
                setBlockedNotebookBookKey(null);
                if (pending) void pending();
              }}
              onRetry={() => {
                const pending = pendingNotebookTransitionRef.current;
                if (pending) void pending();
              }}
            />
          </ModalPortal>
        )}
      </div>
      {openingCover}
    </>
  );
};

export default ReaderContent;
