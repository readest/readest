// @vitest-environment happy-dom
import { renderHook, act, waitFor, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { OPDSCatalog } from '@/types/opds';
import type { AppService } from '@/types/system';
import type { EnvConfigType } from '@/services/environment';
import type {
  OPDSVirtualEntry,
  OPDSVirtualFeedCache,
  OPDSVirtualFeedPage,
} from '@/services/opds/virtualFeed';

const mocks = vi.hoisted(() => ({
  clearOPDSVirtualFeed: vi.fn(async () => {}),
  fetchVirtualFeedPage: vi.fn(),
  loadOPDSVirtualFeed: vi.fn(),
  saveOPDSVirtualFeed: vi.fn(async () => {}),
  pruneOPDSVirtualFeeds: vi.fn(async () => {}),
  listOPDSEntryMappings: vi.fn(async () => ({})),
  listOPDSSourceMappings: vi.fn(async () => ({})),
  downloadOPDSItem: vi.fn(),
  updateBooks: vi.fn(async () => {}),
  releaseOPDSBlobUrl: vi.fn(),
  onOPDSBlobUrlEvicted: vi.fn(() => () => {}),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, params?: Record<string, string | number>) =>
    params
      ? Object.entries(params).reduce((acc, [k, v]) => acc.replace(`{{${k}}}`, String(v)), s)
      : s,
}));
vi.mock('@/services/opds/cover', () => ({
  releaseOPDSBlobUrl: mocks.releaseOPDSBlobUrl,
  onOPDSBlobUrlEvicted: mocks.onOPDSBlobUrlEvicted,
}));
vi.mock('@/services/opds/virtualFeed', () => ({
  clearOPDSVirtualFeed: mocks.clearOPDSVirtualFeed,
  fetchVirtualFeedPage: mocks.fetchVirtualFeedPage,
  loadOPDSVirtualFeed: mocks.loadOPDSVirtualFeed,
  saveOPDSVirtualFeed: mocks.saveOPDSVirtualFeed,
  pruneOPDSVirtualFeeds: mocks.pruneOPDSVirtualFeeds,
}));
vi.mock('@/services/opds/sourceMap', () => ({
  listOPDSEntryMappings: mocks.listOPDSEntryMappings,
  listOPDSSourceMappings: mocks.listOPDSSourceMappings,
}));
vi.mock('@/services/opds/download', () => ({
  downloadOPDSItem: mocks.downloadOPDSItem,
}));

import { useOPDSVirtualBooks } from '@/app/library/hooks/useOPDSVirtualBooks';
import { useCustomOPDSStore } from '@/store/customOPDSStore';
import { useOPDSVirtualLibraryStore } from '@/store/opdsVirtualLibraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useLibraryStore } from '@/store/libraryStore';
import { eventDispatcher } from '@/utils/event';

const envConfig = {} as EnvConfigType;
const appService = {} as AppService;

const makeCatalog = (overrides: Partial<OPDSCatalog> = {}): OPDSCatalog => ({
  id: 'cat-1',
  contentId: 'content-cat-1',
  name: 'Calibre',
  url: 'https://books.example.com/opds',
  showInBookshelf: true,
  addedAt: 1000,
  ...overrides,
});

const makeEntry = (entryId: string, position = 0): OPDSVirtualEntry => ({
  catalogId: 'content-cat-1',
  entryId,
  title: `Book ${entryId}`,
  author: 'Author',
  acquisitionUrl: `https://books.example.com/${entryId}.epub`,
  mimeType: 'application/epub+zip',
  position,
});

const makeFeed = (overrides: Partial<OPDSVirtualFeedCache> = {}): OPDSVirtualFeedCache => ({
  catalogId: 'content-cat-1',
  feedUrl: 'https://books.example.com/opds',
  nextPageUrl: 'https://books.example.com/opds?page=2',
  fetchedAt: Date.now(),
  entries: [makeEntry('e1', 0)],
  ...overrides,
});

const makePage = (overrides: Partial<OPDSVirtualFeedPage> = {}): OPDSVirtualFeedPage => ({
  feedUrl: 'https://books.example.com/opds',
  nextPageUrl: 'https://books.example.com/opds?page=2',
  fetchedAt: Date.now(),
  entries: [makeEntry('e1', 0)],
  ...overrides,
});

describe('useOPDSVirtualBooks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useOPDSVirtualLibraryStore.getState().reset();
    useCustomOPDSStore.setState({ catalogs: [], loading: false, hasLoaded: false });
    useSettingsStore.setState({
      settings: {} as ReturnType<typeof useSettingsStore.getState>['settings'],
    });
    useLibraryStore.setState({
      library: [],
      updateBooks: mocks.updateBooks,
    });
    mocks.loadOPDSVirtualFeed.mockResolvedValue(null);
    mocks.fetchVirtualFeedPage.mockResolvedValue(makePage());
    mocks.listOPDSEntryMappings.mockResolvedValue({});
    mocks.listOPDSSourceMappings.mockResolvedValue({});
  });

  afterEach(() => {
    cleanup();
  });

  it('does not call pruneOPDSVirtualFeeds([]) on cold start before catalogs hydrate from settings', async () => {
    const cat = makeCatalog();
    const setProgress = vi.fn();

    // Start with libraryLoaded=false and empty settings (pre-hydration)
    const { rerender } = renderHook(
      ({ libraryLoaded }) =>
        useOPDSVirtualBooks({
          envConfig,
          appService,
          libraryLoaded,
          setBooksTransferProgress: setProgress,
        }),
      { initialProps: { libraryLoaded: false } },
    );

    expect(mocks.pruneOPDSVirtualFeeds).not.toHaveBeenCalled();

    // Even if libraryLoaded becomes true while settings are still empty ({}),
    // pruneOPDSVirtualFeeds must NOT wipe opds.db with [].
    rerender({ libraryLoaded: true });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.pruneOPDSVirtualFeeds).not.toHaveBeenCalled();

    // Once settings finish loading with opdsCatalogs, catalogs hydrate first and
    // pruneOPDSVirtualFeeds is called only with the real pinned catalog keys.
    act(() => {
      useSettingsStore.setState({
        settings: { opdsCatalogs: [cat] } as ReturnType<
          typeof useSettingsStore.getState
        >['settings'],
      });
    });

    await waitFor(() => {
      expect(mocks.pruneOPDSVirtualFeeds).toHaveBeenCalledWith(appService, ['content-cat-1']);
    });
    expect(mocks.pruneOPDSVirtualFeeds).not.toHaveBeenCalledWith(appService, []);
  });

  it('hydrates fresh cache without refetch, refetches stale or empty cache, and re-hydrates after unpin/re-pin', async () => {
    const cat = makeCatalog();
    const setProgress = vi.fn();

    // 1. Fresh cache -> no network fetch
    const freshFeed = makeFeed({ fetchedAt: Date.now() });
    mocks.loadOPDSVirtualFeed.mockResolvedValueOnce(freshFeed);
    useSettingsStore.setState({
      settings: { opdsCatalogs: [cat] } as ReturnType<typeof useSettingsStore.getState>['settings'],
    });

    renderHook(() =>
      useOPDSVirtualBooks({
        envConfig,
        appService,
        libraryLoaded: true,
        setBooksTransferProgress: setProgress,
      }),
    );

    await waitFor(() => {
      expect(useOPDSVirtualLibraryStore.getState().feedsByCatalog['content-cat-1']).toEqual(
        freshFeed,
      );
    });
    expect(mocks.fetchVirtualFeedPage).not.toHaveBeenCalled();

    // 2. Unpin -> removes catalog from store; re-pin -> re-hydrates with stale cache and triggers refresh
    act(() => {
      useCustomOPDSStore.setState({
        catalogs: [{ ...cat, showInBookshelf: false }],
      });
    });
    await waitFor(() => {
      expect(useOPDSVirtualLibraryStore.getState().feedsByCatalog['content-cat-1']).toBeUndefined();
    });

    const staleFeed = makeFeed({ fetchedAt: Date.now() - 10 * 60 * 1000 });
    const refreshedPage = makePage({ entries: [makeEntry('e-fresh', 0)] });
    mocks.loadOPDSVirtualFeed.mockResolvedValueOnce(staleFeed);
    mocks.fetchVirtualFeedPage.mockResolvedValueOnce(refreshedPage);

    act(() => {
      useCustomOPDSStore.setState({
        catalogs: [{ ...cat, showInBookshelf: true }],
      });
    });

    await waitFor(() => {
      expect(mocks.fetchVirtualFeedPage).toHaveBeenCalledTimes(1);
      expect(
        useOPDSVirtualLibraryStore.getState().feedsByCatalog['content-cat-1']?.entries[0]?.entryId,
      ).toBe('e-fresh');
    });
  });

  it('cancels stale in-flight loadMoreCatalog when refreshCatalog bumps requestGen and records errors', async () => {
    const cat = makeCatalog();
    const setProgress = vi.fn();
    const initialFeed = makeFeed({ fetchedAt: Date.now() });
    mocks.loadOPDSVirtualFeed.mockResolvedValueOnce(initialFeed);
    useSettingsStore.setState({
      settings: { opdsCatalogs: [cat] } as ReturnType<typeof useSettingsStore.getState>['settings'],
    });

    const { result } = renderHook(() =>
      useOPDSVirtualBooks({
        envConfig,
        appService,
        libraryLoaded: true,
        setBooksTransferProgress: setProgress,
      }),
    );

    await waitFor(() => {
      expect(useOPDSVirtualLibraryStore.getState().feedsByCatalog['content-cat-1']).toBeDefined();
    });

    // Start loadMoreCatalog and hold its promise open
    let resolveLoadMore!: (page: OPDSVirtualFeedPage | null) => void;
    mocks.fetchVirtualFeedPage.mockImplementationOnce(
      () =>
        new Promise<OPDSVirtualFeedPage | null>((resolve) => {
          resolveLoadMore = resolve;
        }),
    );

    let loadMorePromise!: Promise<void>;
    act(() => {
      loadMorePromise = result.current.loadMoreCatalog(cat);
    });

    // While loadMore is in-flight, refreshCatalog bumps requestGen and resolves with fresh page
    const freshPage = makePage({
      entries: [makeEntry('e-new-page1', 0)],
      nextPageUrl: undefined,
    });
    mocks.fetchVirtualFeedPage.mockResolvedValueOnce(freshPage);

    await act(async () => {
      await result.current.refreshCatalog(cat);
    });

    // Now resolve the stale loadMoreCatalog — it must be ignored (neither saved nor appended)
    const saveCallsAfterRefresh = mocks.saveOPDSVirtualFeed.mock.calls.length;
    await act(async () => {
      resolveLoadMore(makePage({ entries: [makeEntry('e-stale-page2', 1)] }));
      await loadMorePromise;
    });

    expect(mocks.saveOPDSVirtualFeed.mock.calls.length).toBe(saveCallsAfterRefresh);
    expect(
      useOPDSVirtualLibraryStore
        .getState()
        .feedsByCatalog['content-cat-1']?.entries.map((e) => e.entryId),
    ).toEqual(['e-new-page1']);

    // Error handling on refreshCatalog
    mocks.fetchVirtualFeedPage.mockRejectedValueOnce(new Error('Network down'));
    await act(async () => {
      await result.current.refreshCatalog(cat);
    });
    expect(useOPDSVirtualLibraryStore.getState().errorsByCatalog['content-cat-1']).toBe(
      'Network down',
    );
  });

  it('handles handleOPDSBookDownload missing catalog toast, success updateBooks+mapping, progress cleanup, and failure toast', async () => {
    const cat = makeCatalog();
    let progressState: Record<string, number> = {};
    const setProgress = vi.fn(
      (
        updater:
          | ((prev: Record<string, number>) => Record<string, number>)
          | Record<string, number>,
      ) => {
        progressState = typeof updater === 'function' ? updater(progressState) : updater;
      },
    );
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');

    const virtualBook: Book = {
      hash: 'opds:virtual-1',
      format: 'EPUB',
      title: 'Dune',
      author: 'Frank Herbert',
      createdAt: 1000,
      updatedAt: 1000,
      opdsSource: {
        catalogId: 'content-cat-1',
        catalogName: 'Calibre',
        entryId: 'urn:dune',
        acquisitionUrl: 'https://books.example.com/dune.epub',
        mimeType: 'application/epub+zip',
        virtual: true,
      },
    };

    const { result } = renderHook(() =>
      useOPDSVirtualBooks({
        envConfig,
        appService,
        libraryLoaded: false,
        setBooksTransferProgress: setProgress,
      }),
    );

    // 1. Missing catalog -> error toast and false
    let ok = true;
    await act(async () => {
      ok = await result.current.handleOPDSBookDownload(virtualBook);
    });
    expect(ok).toBe(false);
    expect(dispatchSpy).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({
        type: 'error',
        message: 'OPDS catalog is no longer available',
      }),
    );

    // 2. Success -> updateBooks, recordEntryMapping, and progress cleaned up in finally
    useCustomOPDSStore.setState({ catalogs: [cat], hasLoaded: true });
    const importedBook: Book = {
      ...virtualBook,
      hash: 'real-book-hash',
      downloadedAt: 2000,
      opdsSource: { ...virtualBook.opdsSource!, virtual: false },
    };
    mocks.downloadOPDSItem.mockImplementationOnce(async (_item, _cat, _app, _lib, opts) => {
      opts?.onProgress?.({ progress: 50, total: 100, transferSpeed: 10 });
      return { book: importedBook };
    });

    await act(async () => {
      ok = await result.current.handleOPDSBookDownload(virtualBook);
    });
    expect(ok).toBe(true);
    expect(mocks.updateBooks).toHaveBeenCalledWith(envConfig, [importedBook]);
    expect(useOPDSVirtualLibraryStore.getState().entryMappings['content-cat-1']?.['urn:dune']).toBe(
      'real-book-hash',
    );
    expect(
      useOPDSVirtualLibraryStore.getState().sourceMappings['content-cat-1']?.[
        'https://books.example.com/dune.epub'
      ],
    ).toBe('real-book-hash');
    expect(progressState['opds:virtual-1']).toBeUndefined();

    // 2b. Legacy catalogId differs from catalogKey -> records under both keys
    const legacyBook: Book = {
      ...virtualBook,
      hash: 'opds:virtual-legacy',
      opdsSource: {
        ...virtualBook.opdsSource!,
        catalogId: 'cat-1',
        entryId: 'urn:legacy-dune',
        acquisitionUrl: 'https://books.example.com/legacy-dune.epub',
      },
    };
    const legacyImported: Book = {
      ...importedBook,
      hash: 'legacy-real-hash',
    };
    mocks.downloadOPDSItem.mockResolvedValueOnce({ book: legacyImported });
    await act(async () => {
      ok = await result.current.handleOPDSBookDownload(legacyBook);
    });
    expect(ok).toBe(true);
    expect(
      useOPDSVirtualLibraryStore.getState().entryMappings['content-cat-1']?.['urn:legacy-dune'],
    ).toBe('legacy-real-hash');
    expect(useOPDSVirtualLibraryStore.getState().entryMappings['cat-1']?.['urn:legacy-dune']).toBe(
      'legacy-real-hash',
    );
    expect(
      useOPDSVirtualLibraryStore.getState().sourceMappings['cat-1']?.[
        'https://books.example.com/legacy-dune.epub'
      ],
    ).toBe('legacy-real-hash');

    // 3. Failure -> error toast and progress cleaned up in finally
    dispatchSpy.mockClear();
    mocks.downloadOPDSItem.mockRejectedValueOnce(new Error('500 Server Error'));
    await act(async () => {
      ok = await result.current.handleOPDSBookDownload(virtualBook);
    });
    expect(ok).toBe(false);
    expect(dispatchSpy).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({
        type: 'error',
        message: 'Failed to download book: Dune',
      }),
    );
    expect(progressState['opds:virtual-1']).toBeUndefined();
  });

  it('clears cached feed and refreshes when bookshelfFeedUrl changes under the same catalogKey', async () => {
    const cat = makeCatalog({ bookshelfFeedUrl: 'https://books.example.com/opds/all' });
    const setProgress = vi.fn();
    const initialFeed = makeFeed({
      feedUrl: 'https://books.example.com/opds/all',
      fetchedAt: Date.now(),
    });
    mocks.loadOPDSVirtualFeed.mockResolvedValueOnce(initialFeed);
    useSettingsStore.setState({
      settings: { opdsCatalogs: [cat] } as ReturnType<typeof useSettingsStore.getState>['settings'],
    });

    renderHook(() =>
      useOPDSVirtualBooks({
        envConfig,
        appService,
        libraryLoaded: true,
        setBooksTransferProgress: setProgress,
      }),
    );

    await waitFor(() => {
      expect(useOPDSVirtualLibraryStore.getState().feedsByCatalog['content-cat-1']).toEqual(
        initialFeed,
      );
    });

    const newPage = makePage({
      feedUrl: 'https://books.example.com/opds/recent',
      entries: [makeEntry('e-recent', 0)],
    });
    mocks.fetchVirtualFeedPage.mockResolvedValueOnce(newPage);

    act(() => {
      useCustomOPDSStore.setState({
        catalogs: [{ ...cat, bookshelfFeedUrl: 'https://books.example.com/opds/recent' }],
      });
    });

    await waitFor(() => {
      expect(mocks.clearOPDSVirtualFeed).toHaveBeenCalledWith(appService, 'content-cat-1');
      expect(
        useOPDSVirtualLibraryStore.getState().feedsByCatalog['content-cat-1']?.entries[0]?.entryId,
      ).toBe('e-recent');
    });
  });

  it('supersedes an in-flight refresh when bookshelfFeedUrl switches rapidly', async () => {
    const cat = makeCatalog({ bookshelfFeedUrl: 'https://books.example.com/opds/feed-a' });
    const setProgress = vi.fn();
    mocks.loadOPDSVirtualFeed.mockResolvedValue(null);

    let resolveFeedA!: (page: OPDSVirtualFeedPage | null) => void;
    let resolveFeedB!: (page: OPDSVirtualFeedPage | null) => void;
    mocks.fetchVirtualFeedPage
      .mockImplementationOnce(
        () =>
          new Promise<OPDSVirtualFeedPage | null>((resolve) => {
            resolveFeedA = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<OPDSVirtualFeedPage | null>((resolve) => {
            resolveFeedB = resolve;
          }),
      );

    useSettingsStore.setState({
      settings: { opdsCatalogs: [cat] } as ReturnType<typeof useSettingsStore.getState>['settings'],
    });

    renderHook(() =>
      useOPDSVirtualBooks({
        envConfig,
        appService,
        libraryLoaded: true,
        setBooksTransferProgress: setProgress,
      }),
    );

    // Wait until feed-a is in-flight (loadingByCatalog=true, feedsByCatalog still undefined)
    await waitFor(() => {
      expect(mocks.fetchVirtualFeedPage).toHaveBeenCalledTimes(1);
      expect(useOPDSVirtualLibraryStore.getState().loadingByCatalog['content-cat-1']).toBe(true);
    });

    // Switch bookshelfFeedUrl while feed-a is still loading
    act(() => {
      useCustomOPDSStore.setState({
        catalogs: [{ ...cat, bookshelfFeedUrl: 'https://books.example.com/opds/feed-b' }],
      });
    });

    await waitFor(() => {
      expect(mocks.clearOPDSVirtualFeed).toHaveBeenCalledWith(appService, 'content-cat-1');
      expect(mocks.fetchVirtualFeedPage).toHaveBeenCalledTimes(2);
    });

    // Resolve feed-b first
    await act(async () => {
      resolveFeedB(
        makePage({
          feedUrl: 'https://books.example.com/opds/feed-b',
          entries: [makeEntry('e-feed-b', 0)],
        }),
      );
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(
        useOPDSVirtualLibraryStore.getState().feedsByCatalog['content-cat-1']?.entries[0]?.entryId,
      ).toBe('e-feed-b');
    });

    // Now resolve the stale feed-a — must be ignored and must not overwrite feed-b
    await act(async () => {
      resolveFeedA(
        makePage({
          feedUrl: 'https://books.example.com/opds/feed-a',
          entries: [makeEntry('e-stale-feed-a', 0)],
        }),
      );
      await Promise.resolve();
    });

    expect(
      useOPDSVirtualLibraryStore.getState().feedsByCatalog['content-cat-1']?.entries[0]?.entryId,
    ).toBe('e-feed-b');
  });

  it('triggers a fresh virtual feed refresh when catalog credentials or TLS settings change', async () => {
    const cat = makeCatalog({
      username: 'alice',
      password: 'old-password',
      customHeaders: { 'X-Token': 'v1' },
      allowSelfSignedCert: true,
    });
    const setProgress = vi.fn();
    const initialFeed = makeFeed({ fetchedAt: Date.now() });
    mocks.loadOPDSVirtualFeed.mockResolvedValueOnce(initialFeed);
    useSettingsStore.setState({
      settings: { opdsCatalogs: [cat] } as ReturnType<typeof useSettingsStore.getState>['settings'],
    });

    renderHook(() =>
      useOPDSVirtualBooks({
        envConfig,
        appService,
        libraryLoaded: true,
        setBooksTransferProgress: setProgress,
      }),
    );

    await waitFor(() => {
      expect(useOPDSVirtualLibraryStore.getState().feedsByCatalog['content-cat-1']).toEqual(
        initialFeed,
      );
    });
    expect(mocks.fetchVirtualFeedPage).not.toHaveBeenCalled();

    const authedPage = makePage({ entries: [makeEntry('e-authed', 0)] });
    mocks.fetchVirtualFeedPage.mockResolvedValueOnce(authedPage);

    act(() => {
      useCustomOPDSStore.setState({
        catalogs: [{ ...cat, password: 'new-password' }],
      });
    });

    await waitFor(() => {
      expect(mocks.clearOPDSVirtualFeed).toHaveBeenCalledWith(appService, 'content-cat-1');
      expect(mocks.fetchVirtualFeedPage).toHaveBeenCalledTimes(1);
      expect(
        useOPDSVirtualLibraryStore.getState().feedsByCatalog['content-cat-1']?.entries[0]?.entryId,
      ).toBe('e-authed');
    });
  });

  it('does not re-run loadCustomOPDSCatalogs on settings.opdsCatalogs mutation and preserves CRDT tombstones', async () => {
    const cat = makeCatalog();
    const setProgress = vi.fn();
    const loadSpy = vi.spyOn(useCustomOPDSStore.getState(), 'loadCustomOPDSCatalogs');

    useSettingsStore.setState({
      settings: { opdsCatalogs: [cat] } as ReturnType<typeof useSettingsStore.getState>['settings'],
    });

    renderHook(() =>
      useOPDSVirtualBooks({
        envConfig,
        appService,
        libraryLoaded: true,
        setBooksTransferProgress: setProgress,
      }),
    );

    await waitFor(() => {
      expect(useCustomOPDSStore.getState().hasLoaded).toBe(true);
    });
    expect(loadSpy).toHaveBeenCalledTimes(1);

    // Simulate a soft-deleted CRDT tombstone in memory alongside a settings.opdsCatalogs persistence mutation
    const tombstone: OPDSCatalog = { ...cat, deletedAt: 12345 };
    act(() => {
      useCustomOPDSStore.setState({ catalogs: [tombstone] });
      useSettingsStore.setState({
        settings: { opdsCatalogs: [] } as unknown as ReturnType<
          typeof useSettingsStore.getState
        >['settings'],
      });
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(useCustomOPDSStore.getState().catalogs).toEqual([tombstone]);
    loadSpy.mockRestore();
  });

  it('prevents a slow loadOPDSVirtualFeed DB hydration from overwriting a newer live refresh', async () => {
    const cat = makeCatalog();
    const setProgress = vi.fn();

    let resolveDbLoad!: (feed: OPDSVirtualFeedCache | null) => void;
    mocks.loadOPDSVirtualFeed.mockImplementationOnce(
      () =>
        new Promise<OPDSVirtualFeedCache | null>((resolve) => {
          resolveDbLoad = resolve;
        }),
    );

    useSettingsStore.setState({
      settings: { opdsCatalogs: [cat] } as ReturnType<typeof useSettingsStore.getState>['settings'],
    });

    const { result } = renderHook(() =>
      useOPDSVirtualBooks({
        envConfig,
        appService,
        libraryLoaded: true,
        setBooksTransferProgress: setProgress,
      }),
    );

    await waitFor(() => {
      expect(mocks.loadOPDSVirtualFeed).toHaveBeenCalledTimes(1);
    });

    // Trigger a live refresh while DB hydration is still pending
    mocks.fetchVirtualFeedPage.mockResolvedValueOnce(
      makePage({ entries: [makeEntry('e-live-refresh', 0)] }),
    );
    await act(async () => {
      await result.current.refreshCatalog(cat);
    });

    expect(
      useOPDSVirtualLibraryStore.getState().feedsByCatalog['content-cat-1']?.entries[0]?.entryId,
    ).toBe('e-live-refresh');

    // Now resolve the slow DB hydration with older cached data — must NOT overwrite live refresh
    await act(async () => {
      resolveDbLoad(makeFeed({ entries: [makeEntry('e-stale-db', 0)] }));
      await Promise.resolve();
    });

    expect(
      useOPDSVirtualLibraryStore.getState().feedsByCatalog['content-cat-1']?.entries[0]?.entryId,
    ).toBe('e-live-refresh');
  });
});
