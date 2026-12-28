// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import type { Book } from '@/types/book';

/**
 * A file opened with Readest from a file manager arrives while the library is
 * still loading. The page then loads again under `reload=` and opens it. When
 * the first load ended in between, it took the file for handled, and the app
 * stayed in the library.
 */

const h = vi.hoisted(() => {
  const appService = {
    isMobile: true,
    loadSettings: async () => ({
      globalViewSettings: {},
      openLastBooks: h.openLastBooks,
      lastOpenBooks: ['last'],
      autoImportBooksOnOpen: true,
    }),
    loadLibraryBooks: async () => [{ hash: 'last', title: 'last', format: 'EPUB' }],
    isBookAvailable: async () => true,
    saveLibraryBooks: async () => {},
  };
  return {
    appService,
    env: { appService, envConfig: { getAppService: async () => appService } },
    auth: { user: null, token: null },
    translate: (s: string) => s,
    router: { push: vi.fn(), replace: vi.fn() },
    booksSync: { pullLibrary: vi.fn(), pushLibrary: vi.fn() },
    openLastBooks: false,
    search: new URLSearchParams(),
    getCurrent: vi.fn(async (): Promise<string[] | null> => null),
  };
});

vi.mock('next/navigation', () => ({
  useSearchParams: () => h.search,
  useRouter: () => h.router,
}));
vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({ listen: async () => () => {} }),
}));
vi.mock('@tauri-apps/plugin-deep-link', () => ({ getCurrent: h.getCurrent }));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => true,
  isWebAppPlatform: () => false,
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => h.env }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => h.auth }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => h.translate }));
vi.mock('@/hooks/useAppRouter', () => ({ useAppRouter: () => h.router }));
vi.mock('@/utils/window', () => ({
  isMainAppWindow: () => true,
  tauriSetWindowTitle: vi.fn(),
}));
vi.mock('@/services/ingestService', () => ({
  ingestFile: async ({ file, books }: { file: string; books: Book[] }) => {
    const book = { hash: file, title: file, format: 'EPUB', createdAt: 1, updatedAt: 1 } as Book;
    books.push(book);
    return book;
  },
}));
vi.mock('@/app/library/hooks/useBooksSync', () => ({ useBooksSync: () => h.booksSync }));

// The rest of the page has no part in this.
vi.mock('@/hooks/useReplicaPull', () => ({ useReplicaPull: () => {} }));
vi.mock('@/hooks/useCustomFonts', () => ({ useCustomFonts: () => {} }));
vi.mock('@/hooks/useTheme', () => ({ useTheme: () => {} }));
vi.mock('@/hooks/useUICSS', () => ({ useUICSS: () => {} }));
vi.mock('@/hooks/useBackgroundTexture', () => ({
  useBackgroundTexture: () => ({ applyBackgroundTexture: () => {} }),
}));
vi.mock('@/hooks/useAppUrlIngress', () => ({ useAppUrlIngress: () => {} }));
vi.mock('@/hooks/useOpenLaunchLinks', () => ({ useOpenLaunchLinks: () => {} }));
vi.mock('@/hooks/useHomeScreenWidgets', () => ({ useHomeScreenWidgets: () => {} }));
vi.mock('@/hooks/useOpenShareLink', () => ({ useOpenShareLink: () => {} }));
vi.mock('@/hooks/useOpenDeviceLink', () => ({ useOpenDeviceLink: () => {} }));
vi.mock('@/hooks/useClipUrlIngress', () => ({ useClipUrlIngress: () => {} }));
vi.mock('@/hooks/useWebBrowserDownloads', () => ({ useWebBrowserDownloads: () => {} }));
vi.mock('@/hooks/useTransferQueue', () => ({ useTransferManager: () => {} }));
vi.mock('@/hooks/useKeepOffline', () => ({ useKeepOffline: () => {} }));
vi.mock('@/hooks/useInboxDrainer', () => ({ useInboxDrainer: () => {} }));
vi.mock('@/hooks/useShortcuts', () => ({ default: () => {} }));
vi.mock('@/app/library/hooks/useLibraryGamepad', () => ({ useLibraryGamepad: () => {} }));
vi.mock('@/app/library/hooks/useLibraryRefresh', () => ({ useLibraryRefresh: () => {} }));
vi.mock('@/app/library/hooks/useLibraryFileSync', () => ({ useLibraryFileSync: () => {} }));
vi.mock('@/app/library/hooks/useAutoImportFolders', () => ({ useAutoImportFolders: () => {} }));
vi.mock('@/app/library/hooks/useAudioDownloadResume', () => ({
  useAudioDownloadResume: () => {},
}));
vi.mock('@/app/library/hooks/useDragDropImport', () => ({
  useDragDropImport: () => ({ isDragging: false }),
}));
vi.mock('@/app/library/hooks/useOpenBook', () => ({ useOpenBook: () => ({ openBook: vi.fn() }) }));
vi.mock('@/components/Spinner', () => ({ default: () => <div role='status' /> }));

const none = vi.hoisted(() => () => ({ default: () => null }));
vi.mock('@/app/library/components/Bookshelf', none);
vi.mock('@/app/library/components/LibraryHeader', none);
vi.mock('@/app/library/components/BookshelvesDialog', none);
vi.mock('@/app/library/components/ComicPreview', none);
vi.mock('@/app/library/components/ComicFolder', none);
vi.mock('@/app/library/components/ImportNovelDialog', none);
vi.mock('@/app/library/components/ImportPastedTextDialog', none);
vi.mock('@/app/library/components/NowPlayingBar', none);
vi.mock('@/app/library/components/WebSourcesDialog', none);
vi.mock('@/app/library/components/TransferQueuePanel', none);
vi.mock('@/app/library/components/BackupWindow', () => ({ BackupWindow: () => null }));
vi.mock('@/app/library/components/MigrateDataWindow', () => ({ MigrateDataWindow: () => null }));
vi.mock('@/app/library/components/CacheManagerWindow', () => ({ CacheManagerWindow: () => null }));
vi.mock('@/app/library/components/OPDSDialog', () => ({ CatalogDialog: () => null }));
vi.mock('@/app/library/components/feeds/FeedsView', () => ({ FeedsView: () => null }));
vi.mock('@/components/AboutWindow', () => ({ AboutWindow: () => null }));
vi.mock('@/components/UpdaterWindow', () => ({ UpdaterWindow: () => null }));
vi.mock('@/components/stats/ReadingStatsDialog', none);
vi.mock('@/components/vocabulary/VocabularyDialog', () => ({ VocabularyDialog: () => null }));
vi.mock('@/components/KeyboardShortcutsHelp', () => ({ KeyboardShortcutsHelp: () => null }));
vi.mock('@/components/localsend/LocalSendManager', none);
vi.mock('@/components/ClipSignInAlert', none);

const { default: LibraryPage } = await import('@/app/library/page');
const { useLibraryStore } = await import('@/store/libraryStore');
const { useThemeStore } = await import('@/store/themeStore');
const { eventDispatcher } = await import('@/utils/event');

const FILE = 'content://downloads/book.epub';
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

beforeEach(() => {
  h.router.push.mockClear();
  h.router.replace.mockClear();
  h.search = new URLSearchParams();
  window.OPEN_WITH_FILES = null;
  useThemeStore.setState({ safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 } });
  useLibraryStore.setState({
    library: [],
    libraryLoaded: false,
    checkOpenWithBooks: true,
    checkLastOpenBooks: false,
    checkPendingLaunchLink: false,
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test.each([
  ['', false],
  [' and not the last book', true],
])('opens a file that arrives while the library loads%s', async (_, openLastBooks) => {
  h.openLastBooks = openLastBooks;
  useLibraryStore.setState({ checkLastOpenBooks: openLastBooks });
  let answer = () => {};
  h.getCurrent.mockReturnValueOnce(new Promise((resolve) => (answer = () => resolve(null))));
  const page = render(<LibraryPage />);
  // The load has looked for a file, found none, and asks the system for one.
  await waitFor(() => expect(h.getCurrent).toHaveBeenCalled());

  void eventDispatcher.dispatch('app-incoming-url', { urls: [FILE], action: 'VIEW' });
  await waitFor(() => expect(h.router.replace).toHaveBeenCalled());
  const [target] = h.router.replace.mock.calls[0] as [string];
  expect(target).toContain('reload=');
  // The load ends before the router has moved the page on.
  answer();
  await settle();
  h.search = new URLSearchParams(target.split('?')[1]);
  page.rerender(<LibraryPage />);
  await settle();

  expect(h.router.push.mock.calls.map(([url]) => url)).toEqual([
    `/reader?ids=${encodeURIComponent(FILE)}`,
  ]);
});
