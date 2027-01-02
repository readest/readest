// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Book } from '@/types/book';
import { md5Fingerprint } from '@/utils/md5';

const h = vi.hoisted(() => {
  const appService = {
    isMobile: true,
    loadSettings: async () => ({ globalViewSettings: {}, libraryGroupBy: 'group' }),
    loadLibraryBooks: async () => h.library,
    saveLibraryBooks: async () => {},
  };
  return {
    appService,
    env: { appService, envConfig: { getAppService: async () => appService } },
    auth: { user: null, token: null },
    translate: (s: string) => s,
    router: { push: vi.fn(), replace: vi.fn() },
    booksSync: { pullLibrary: vi.fn(), pushLibrary: vi.fn() },
    search: new URLSearchParams(),
    library: [] as Book[],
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
vi.mock('@tauri-apps/plugin-deep-link', () => ({ getCurrent: async () => null }));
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
vi.mock('@/services/rss/feedClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/rss/feedClient')>()),
  fetchAndParseFeed: async () => ({ title: 'Blog', items: [] }),
}));
vi.mock('@/services/rss/feedBook', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/rss/feedBook')>()),
  ensureFeedBookCover: async () => undefined,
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
vi.mock('@/app/library/components/LibraryHeader', () => ({
  default: (props: { onOpenFeeds: () => void }) => (
    <button onClick={props.onOpenFeeds}>Add feed</button>
  ),
}));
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

const NEWS = 'News/Tech';
const inGroup = {
  hash: 'other',
  title: 'Other',
  format: 'EPUB',
  groupId: md5Fingerprint(NEWS),
  groupName: NEWS,
  createdAt: 1,
  updatedAt: 1,
} as Book;

const subscribe = async (search: string) => {
  h.library = [inGroup];
  h.search = new URLSearchParams(search);
  useThemeStore.setState({ safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 } });
  useLibraryStore.setState({
    library: [],
    libraryLoaded: false,
    checkOpenWithBooks: false,
    checkLastOpenBooks: false,
    checkPendingLaunchLink: false,
  });
  render(<LibraryPage />);
  fireEvent.click(await screen.findByText('Add feed'));
  const input = await screen.findByPlaceholderText('https://example.com/feed.xml');
  fireEvent.change(input, { target: { value: 'https://blog.example.com/rss' } });
  await act(async () => fireEvent.click(screen.getByText('Subscribe')));
  const feed = () => useLibraryStore.getState().library.find((book) => book.title === 'Blog');
  await waitFor(() => expect(feed()).toBeDefined());
  return feed()!;
};

afterEach(cleanup);

test('a feed added inside a group goes into that group', async () => {
  const feed = await subscribe(`groupBy=group&group=${inGroup.groupId}`);
  expect(feed.groupName).toBe(NEWS);
  expect(feed.groupId).toBe(inGroup.groupId);
  // Sync drops a group without its own clock (#5911).
  expect(feed.groupUpdatedAt).toBe(feed.updatedAt);
});

test.each([
  '',
  `groupBy=author&group=${inGroup.groupId}`,
])('a feed added outside a group stays at the top (%s)', async (search) => {
  const feed = await subscribe(search);
  expect(feed.groupId).toBeFalsy();
  expect(feed.groupName).toBeUndefined();
});
