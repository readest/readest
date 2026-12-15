// @vitest-environment happy-dom
import { renderHook, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { OPDSCatalog } from '@/types/opds';

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  navigateToReader: vi.fn(),
  showReaderWindow: vi.fn(),
  updateBook: vi.fn(async () => {}),
  library: [] as Book[],
  isBookAvailable: vi.fn<(book: Book) => Promise<boolean>>(async () => false),
  appService: {
    hasWindow: false,
    isBookAvailable: vi.fn<(book: Book) => Promise<boolean>>(async () => false),
  },
}));

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/hooks/useAppRouter', () => ({ useAppRouter: () => ({ push: mocks.push }) }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: mocks.appService }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: Object.assign(() => ({ settings: { openBookInNewWindow: false } }), {
    getState: () => ({ settings: { openBookInNewWindow: false } }),
  }),
}));
vi.mock('@/store/libraryStore', () => ({
  useLibraryStore: Object.assign(
    (selector: (s: { updateBook: typeof mocks.updateBook; library: Book[] }) => unknown) =>
      selector({ updateBook: mocks.updateBook, library: mocks.library }),
    {
      getState: () => ({ updateBook: mocks.updateBook, library: mocks.library }),
    },
  ),
}));
vi.mock('@/services/sync/cloudSyncProvider', () => ({
  getActiveFileSyncBackends: () => [],
}));
vi.mock('@/utils/nav', () => ({
  navigateToReader: (...args: unknown[]) => mocks.navigateToReader(...args),
  showReaderWindow: (...args: unknown[]) => mocks.showReaderWindow(...args),
}));

import { useOpenBook } from '@/app/library/hooks/useOpenBook';
import { useMakeBookAvailable } from '@/hooks/useMakeBookAvailable';
import { useOPDSVirtualLibraryStore } from '@/store/opdsVirtualLibraryStore';
import { useCustomOPDSStore } from '@/store/customOPDSStore';
import { eventDispatcher } from '@/utils/event';

const makeVirtualBook = (overrides: Partial<Book> = {}): Book => ({
  hash: 'opds:virtual-hash',
  format: 'EPUB',
  title: 'Virtual Dune',
  author: 'Frank Herbert',
  createdAt: 1000,
  updatedAt: 1000,
  opdsSource: {
    catalogId: 'cat-1',
    catalogName: 'Calibre',
    entryId: 'urn:dune',
    acquisitionUrl: 'https://books.example.com/dune.epub',
    mimeType: 'application/epub+zip',
    virtual: true,
  },
  ...overrides,
});

const makeOffloadedOpdsBook = (overrides: Partial<Book> = {}): Book => ({
  hash: 'real-hash-1',
  format: 'EPUB',
  title: 'Offloaded Dune',
  author: 'Frank Herbert',
  createdAt: 1000,
  updatedAt: 1000,
  downloadedAt: null,
  opdsSource: {
    catalogId: 'cat-1',
    catalogName: 'Calibre',
    entryId: 'urn:dune',
    acquisitionUrl: 'https://books.example.com/dune.epub',
    mimeType: 'application/epub+zip',
    virtual: false,
  },
  ...overrides,
});

describe('useOpenBook and useMakeBookAvailable for OPDS books', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mocks.library = [];
    mocks.appService.isBookAvailable.mockResolvedValue(false);
    useOPDSVirtualLibraryStore.getState().reset();
    useCustomOPDSStore.setState({
      catalogs: [
        {
          id: 'cat-1',
          contentId: 'cat-1',
          name: 'Calibre',
          url: 'https://books.example.com/opds',
        } as OPDSCatalog,
      ],
      loading: false,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('downloads a virtual OPDS book and hands off to the reader with mappedHash', async () => {
    const setLoading = vi.fn();
    const importedBook = makeOffloadedOpdsBook({
      hash: 'imported-real-hash',
      downloadedAt: 2000,
      coverDownloadedAt: 2000,
    });
    const handleBookDownload = vi.fn(async () => {
      mocks.library.push(importedBook);
      mocks.appService.isBookAvailable.mockImplementation(
        async (b: Book) => b.hash === 'imported-real-hash',
      );
      useOPDSVirtualLibraryStore
        .getState()
        .recordEntryMapping('cat-1', 'urn:dune', 'imported-real-hash');
      return true;
    });

    const { result } = renderHook(() => useOpenBook({ setLoading, handleBookDownload }));

    await act(async () => {
      await result.current.openBook(makeVirtualBook());
      vi.runAllTimers();
    });

    expect(handleBookDownload).toHaveBeenCalledTimes(1);
    expect(mocks.navigateToReader).toHaveBeenCalledWith(
      expect.anything(),
      ['imported-real-hash'],
      undefined,
    );
    expect(mocks.updateBook).not.toHaveBeenCalled();
  });

  it('aborts opening a virtual OPDS book when mappedHash is missing after download', async () => {
    const setLoading = vi.fn();
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');
    const handleBookDownload = vi.fn(async () => true);

    const { result } = renderHook(() => useOpenBook({ setLoading, handleBookDownload }));

    await act(async () => {
      await result.current.openBook(makeVirtualBook());
      vi.runAllTimers();
    });

    expect(handleBookDownload).toHaveBeenCalledTimes(1);
    expect(mocks.navigateToReader).not.toHaveBeenCalled();
    expect(dispatchSpy).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({ type: 'error', message: 'Failed to open the book file' }),
    );
  });

  it('bails out with an error toast when mappedHash points to a missing or deleted book in libraryStore', async () => {
    const setLoading = vi.fn();
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');

    // 1. mappedHash absent from libraryStore
    const handleBookDownloadMissing = vi.fn(async () => {
      useOPDSVirtualLibraryStore
        .getState()
        .recordEntryMapping('cat-1', 'urn:dune', 'ghost-book-hash');
      return true;
    });
    const { result: missingResult } = renderHook(() =>
      useOpenBook({ setLoading, handleBookDownload: handleBookDownloadMissing }),
    );

    await act(async () => {
      await missingResult.current.openBook(makeVirtualBook());
      vi.runAllTimers();
    });

    expect(mocks.navigateToReader).not.toHaveBeenCalled();
    expect(dispatchSpy).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({ type: 'error', message: 'Failed to open the book file' }),
    );

    // 2. mappedHash exists in libraryStore but is soft-deleted
    dispatchSpy.mockClear();
    mocks.library = [
      makeOffloadedOpdsBook({ hash: 'deleted-book-hash', deletedAt: 9999, downloadedAt: 2000 }),
    ];
    const handleBookDownloadDeleted = vi.fn(async () => {
      useOPDSVirtualLibraryStore
        .getState()
        .recordEntryMapping('cat-1', 'urn:dune', 'deleted-book-hash');
      return true;
    });
    const { result: deletedResult } = renderHook(() =>
      useOpenBook({ setLoading, handleBookDownload: handleBookDownloadDeleted }),
    );

    await act(async () => {
      await deletedResult.current.openBook(makeVirtualBook());
      vi.runAllTimers();
    });

    expect(mocks.navigateToReader).not.toHaveBeenCalled();
    expect(dispatchSpy).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({ type: 'error', message: 'Failed to open the book file' }),
    );

    // 3. Offloaded concrete OPDS book whose local file is still unavailable and has no valid resolvedBook
    dispatchSpy.mockClear();
    mocks.library = [];
    const handleConcreteDownload = vi.fn(async () => true);
    const { result: concreteResult } = renderHook(() =>
      useOpenBook({ setLoading, handleBookDownload: handleConcreteDownload }),
    );

    await act(async () => {
      await concreteResult.current.openBook(makeOffloadedOpdsBook());
      vi.runAllTimers();
    });

    expect(mocks.navigateToReader).not.toHaveBeenCalled();
    expect(dispatchSpy).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({ type: 'error', message: 'Failed to open the book file' }),
    );
  });

  it('prevents double-opening the same book and cancels stale open when another book is tapped', async () => {
    const setLoading = vi.fn();
    const bookA = makeVirtualBook({
      hash: 'opds:book-a',
      title: 'Book A',
      opdsSource: { ...makeVirtualBook().opdsSource!, entryId: 'urn:book-a' },
    });
    const bookB = makeVirtualBook({
      hash: 'opds:book-b',
      title: 'Book B',
      opdsSource: { ...makeVirtualBook().opdsSource!, entryId: 'urn:book-b' },
    });
    const concreteA = makeOffloadedOpdsBook({
      hash: 'concrete-a',
      downloadedAt: 2000,
      coverDownloadedAt: 2000,
    });
    const concreteB = makeOffloadedOpdsBook({
      hash: 'concrete-b',
      downloadedAt: 2000,
      coverDownloadedAt: 2000,
    });

    let resolveDownloadA!: (ok: boolean) => void;
    let resolveDownloadB!: (ok: boolean) => void;
    const handleBookDownload = vi.fn((book: Book) => {
      if (book.hash === 'opds:book-a') {
        return new Promise<boolean>((resolve) => {
          resolveDownloadA = resolve;
        });
      }
      if (book.hash === 'opds:book-b') {
        return new Promise<boolean>((resolve) => {
          resolveDownloadB = resolve;
        });
      }
      return Promise.resolve(true);
    });

    mocks.appService.isBookAvailable.mockImplementation(
      async (b: Book) => b.hash === 'concrete-a' || b.hash === 'concrete-b',
    );

    const { result } = renderHook(() => useOpenBook({ setLoading, handleBookDownload }));

    // Tap Book A twice rapidly -> second tap must be ignored while Book A is in-flight
    let openA1!: Promise<void>;
    let openA2!: Promise<void>;
    act(() => {
      openA1 = result.current.openBook(bookA);
      openA2 = result.current.openBook(bookA);
    });
    await act(async () => {
      await openA2;
    });
    expect(handleBookDownload).toHaveBeenCalledTimes(1);

    // Tap Book B while Book A is still downloading
    let openB!: Promise<void>;
    act(() => {
      openB = result.current.openBook(bookB);
    });
    expect(handleBookDownload).toHaveBeenCalledTimes(2);

    // Finish Book B first -> should navigate to concrete-b
    mocks.library.push(concreteB);
    useOPDSVirtualLibraryStore.getState().recordEntryMapping('cat-1', 'urn:book-b', 'concrete-b');
    await act(async () => {
      resolveDownloadB(true);
      await openB;
      vi.runAllTimers();
    });
    expect(mocks.navigateToReader).toHaveBeenCalledTimes(1);
    expect(mocks.navigateToReader).toHaveBeenCalledWith(
      expect.anything(),
      ['concrete-b'],
      undefined,
    );

    // Now finish stale Book A -> must NOT hijack navigation
    mocks.library.push(concreteA);
    useOPDSVirtualLibraryStore.getState().recordEntryMapping('cat-1', 'urn:book-a', 'concrete-a');
    await act(async () => {
      resolveDownloadA(true);
      await openA1;
      vi.runAllTimers();
    });
    expect(mocks.navigateToReader).toHaveBeenCalledTimes(1);
  });

  it('re-downloads an offloaded OPDS book via useMakeBookAvailable without clobbering downloadedAt via updateBook', async () => {
    const setLoading = vi.fn();
    const book = makeOffloadedOpdsBook();
    const handleBookDownload = vi.fn(async () => true);

    const { result } = renderHook(() => useMakeBookAvailable({ setLoading, handleBookDownload }));

    let available = false;
    await act(async () => {
      available = await result.current(book);
    });

    expect(available).toBe(true);
    expect(handleBookDownload).toHaveBeenCalledWith(book, { queued: false });
    // Crucial: useMakeBookAvailable must NOT call updateBook(envConfig, staleBook)
    // for OPDS-backed books, which would overwrite the fresh downloadedAt persisted by handleOPDSBookDownload.
    expect(mocks.updateBook).not.toHaveBeenCalled();
  });

  it('reference-counts overlapping useMakeBookAvailable calls before calling setLoading(false)', async () => {
    const setLoading = vi.fn();
    let resolveFirst!: (ok: boolean) => void;
    let resolveSecond!: (ok: boolean) => void;
    const handleBookDownload = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveSecond = resolve;
          }),
      );

    const { result } = renderHook(() => useMakeBookAvailable({ setLoading, handleBookDownload }));

    let firstPromise!: Promise<boolean>;
    let secondPromise!: Promise<boolean>;
    act(() => {
      firstPromise = result.current(makeVirtualBook({ hash: 'opds:1' }));
      secondPromise = result.current(makeVirtualBook({ hash: 'opds:2' }));
      vi.advanceTimersByTime(250);
    });

    expect(setLoading).toHaveBeenCalledWith(true);
    setLoading.mockClear();

    // Finishing the first download while the second is still active must NOT clear loading
    await act(async () => {
      resolveFirst(true);
      await firstPromise;
    });
    expect(setLoading).not.toHaveBeenCalledWith(false);

    // Finishing the last active download clears loading
    await act(async () => {
      resolveSecond(true);
      await secondPromise;
    });
    expect(setLoading).toHaveBeenCalledWith(false);
  });

  it('does not dispatch delete-books for an offloaded OPDS book that has a filePath', async () => {
    const setLoading = vi.fn();
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');
    const handleBookDownload = vi.fn(async () => {
      mocks.appService.isBookAvailable.mockResolvedValueOnce(true);
      return true;
    });
    const bookWithFilePath: Book = {
      ...makeOffloadedOpdsBook(),
      filePath: '/missing/local/path/dune.epub',
    };

    const { result } = renderHook(() => useOpenBook({ setLoading, handleBookDownload }));

    await act(async () => {
      await result.current.openBook(bookWithFilePath);
      vi.runAllTimers();
    });

    const deleteCalls = dispatchSpy.mock.calls.filter(([event]) => event === 'delete-books');
    expect(deleteCalls).toHaveLength(0);
    expect(handleBookDownload).toHaveBeenCalledTimes(1);
    expect(mocks.navigateToReader).toHaveBeenCalledWith(
      expect.anything(),
      ['real-hash-1'],
      undefined,
    );
  });

  it('falls back from sourceCatalogId (legacy catalog.id) to catalog.contentId in entryMappings', async () => {
    useCustomOPDSStore.setState({
      catalogs: [
        {
          id: 'legacy-cat-1',
          contentId: 'content-cat-1',
          name: 'Calibre',
          url: 'https://books.example.com/opds',
        } as OPDSCatalog,
      ],
      loading: false,
    });

    const setLoading = vi.fn();
    const importedBook = makeOffloadedOpdsBook({
      hash: 'mapped-via-content-id',
      downloadedAt: 2000,
      coverDownloadedAt: 2000,
    });
    const handleBookDownload = vi.fn(async () => {
      mocks.library.push(importedBook);
      mocks.appService.isBookAvailable.mockImplementation(
        async (b: Book) => b.hash === 'mapped-via-content-id',
      );
      useOPDSVirtualLibraryStore
        .getState()
        .recordEntryMapping('content-cat-1', 'urn:dune', 'mapped-via-content-id');
      return true;
    });
    const bookWithLegacyCatalogId: Book = {
      ...makeVirtualBook(),
      opdsSource: {
        ...makeVirtualBook().opdsSource!,
        catalogId: 'legacy-cat-1',
      },
    };

    const { result } = renderHook(() => useOpenBook({ setLoading, handleBookDownload }));

    await act(async () => {
      await result.current.openBook(bookWithLegacyCatalogId);
      vi.runAllTimers();
    });

    expect(mocks.navigateToReader).toHaveBeenCalledWith(
      expect.anything(),
      ['mapped-via-content-id'],
      undefined,
    );
  });
});
