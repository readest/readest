// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import type { Book } from '@/types/book';
import type { FileSystem } from '@/types/system';

/**
 * A reader window is a webview with a library store of its own, so the library
 * window reloads the shelf from disk when one closes. An import shows each book
 * before it saves it, and a reload in between dropped the unsaved ones (#9769).
 */

const h = vi.hoisted(() => {
  const disk = { library: '[]', lastOpenBooks: [] as string[], failingSaves: 0 };
  const appService = {
    hasWindow: true,
    isDesktopApp: true,
    loadSettings: async () => ({ globalViewSettings: {}, lastOpenBooks: disk.lastOpenBooks }),
    loadLibraryBooks: vi.fn(async (): Promise<unknown[]> => []),
    saveLibraryBooks: vi.fn(async (_books: unknown[]) => {}),
  };
  return {
    disk,
    appService,
    env: { appService, envConfig: { getAppService: async () => appService } },
    auth: { user: null, token: null },
    translate: (s: string) => s,
    router: { push: vi.fn(), replace: vi.fn() },
    booksSync: { pullLibrary: vi.fn(), pushLibrary: vi.fn() },
    listeners: new Map<string, () => unknown>(),
    // Each file waits here until the test lets its import finish.
    imports: new Map<string, () => void>(),
  };
});

vi.mock('next/navigation', () => ({ useSearchParams: () => null }));
vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({
    listen: async (event: string, handler: () => unknown) => {
      h.listeners.set(event, handler);
      return () => h.listeners.delete(event);
    },
  }),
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
  ingestFile: async ({ file }: { file: File }) => {
    await new Promise<void>((resolve) => h.imports.set(file.name, resolve));
    return { hash: file.name, title: file.name, format: 'EPUB', createdAt: 1, updatedAt: 1 };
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
vi.mock('@/hooks/useOpenWithBooks', () => ({ useOpenWithBooks: () => {} }));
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
const { loadLibraryBooks, saveLibraryBooks } = await import('@/services/libraryService');
const { useLibraryStore } = await import('@/store/libraryStore');
const { useSettingsStore } = await import('@/store/settingsStore');
const { useThemeStore } = await import('@/store/themeStore');
const { eventDispatcher } = await import('@/utils/event');

const fs = {
  exists: async () => true,
  readFile: async () => h.disk.library,
  writeFile: async (_path: string, _base: string, content: string) => {
    if (h.disk.failingSaves > 0) {
      h.disk.failingSaves -= 1;
      throw new Error('disk full');
    }
    h.disk.library = content;
  },
} as unknown as FileSystem;

const opened: Book = {
  hash: 'opened',
  title: 'opened',
  author: '',
  format: 'EPUB',
  progress: [1, 100],
  createdAt: 1,
  updatedAt: 1,
};
const onDisk = () => JSON.parse(h.disk.library) as Book[];
const hashes = (books: Book[]) => books.map((book) => book.hash).sort();
const shelf = () => useLibraryStore.getState().library;
const progress = (books: Book[]) => books.find((book) => book.hash === 'opened')?.progress;

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
const startImport = async (...names: string[]) => {
  const files = names.map((name) => ({ file: new File(['x'], name) }));
  // Nothing in the app catches an import whose last save failed.
  void eventDispatcher.dispatch('import-book-files', { files }).catch(() => {});
  await waitFor(() => expect(h.imports.size).toBe(names.length));
};
const finishImport = async (name: string) => {
  h.imports.get(name)!();
  await settle();
};
/** The reader window saves the last position, tells the library, and is gone. */
const closeReader = async () => {
  h.disk.lastOpenBooks = ['opened'];
  h.disk.library = JSON.stringify(
    onDisk().map((book) =>
      book.hash === 'opened' ? { ...book, progress: [50, 100], updatedAt: 2 } : book,
    ),
  );
  h.listeners.get('close-reader-window')!();
  await settle();
};

beforeEach(async () => {
  h.disk.library = JSON.stringify([opened]);
  h.disk.lastOpenBooks = [];
  h.disk.failingSaves = 0;
  h.imports.clear();
  h.appService.loadLibraryBooks.mockImplementation(() => loadLibraryBooks(fs));
  h.appService.saveLibraryBooks.mockImplementation((books) =>
    saveLibraryBooks(fs, books as Book[]),
  );
  vi.spyOn(console, 'error').mockImplementation(() => {});
  useThemeStore.setState({ safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 } });
  useLibraryStore.setState({
    library: [],
    libraryLoaded: false,
    checkOpenWithBooks: false,
    checkLastOpenBooks: false,
    checkPendingLaunchLink: false,
  });
  render(<LibraryPage />);
  await waitFor(() => expect(hashes(shelf())).toEqual(['opened']));
  await waitFor(() => expect(h.listeners.has('close-reader-window')).toBe(true));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('closing a reader window during an import (#9769)', () => {
  it('keeps the books that are on the shelf but not saved yet', async () => {
    await startImport('a', 'b', 'c');
    await finishImport('a');
    await finishImport('b');
    // The first book is saved at once, the next save is 15 s away.
    expect(hashes(shelf())).toEqual(['a', 'b', 'opened']);
    expect(hashes(onDisk())).toEqual(['a', 'opened']);

    await closeReader();
    await finishImport('c');

    expect(hashes(shelf())).toEqual(['a', 'b', 'c', 'opened']);
    expect(hashes(onDisk())).toEqual(['a', 'b', 'c', 'opened']);
    expect(progress(shelf())).toEqual([50, 100]);
    expect(progress(onDisk())).toEqual([50, 100]);
  });

  // A cloud pull during the import saves this window's settings as a whole.
  it('takes the settings the reader saved without waiting for the import', async () => {
    await startImport('a');
    await closeReader();

    const { lastOpenBooks } = useSettingsStore.getState().settings;
    await finishImport('a');

    expect(lastOpenBooks).toEqual(['opened']);
  });

  it('saves the books again when the last save of the import failed', async () => {
    h.disk.failingSaves = 2;
    await startImport('a');
    await finishImport('a');
    expect(hashes(onDisk())).toEqual(['opened']);

    await closeReader();

    expect(hashes(shelf())).toEqual(['a', 'opened']);
    expect(hashes(onDisk())).toEqual(['a', 'opened']);
    expect(progress(shelf())).toEqual([50, 100]);
  });

  it('leaves the shelf alone when they still cannot be saved', async () => {
    h.disk.failingSaves = 3;
    await startImport('a');
    await finishImport('a');
    await closeReader();

    expect(hashes(shelf())).toEqual(['a', 'opened']);
  });

  it('stops the loading indicator when the last save of the import failed', async () => {
    h.disk.failingSaves = 2;
    await startImport('a');
    expect(screen.queryByRole('status')).not.toBeNull();
    await finishImport('a');

    expect(screen.queryByRole('status')).toBeNull();
  });
});
