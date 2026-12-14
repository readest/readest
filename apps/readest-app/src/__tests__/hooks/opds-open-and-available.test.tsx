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
  isBookAvailable: vi.fn(async () => false),
  appService: {
    hasWindow: false,
    isBookAvailable: vi.fn(async () => false),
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
  useLibraryStore: (selector: (s: { updateBook: typeof mocks.updateBook }) => unknown) =>
    selector({ updateBook: mocks.updateBook }),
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

const makeVirtualBook = (): Book => ({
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
});

const makeOffloadedOpdsBook = (): Book => ({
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
});

describe('useOpenBook and useMakeBookAvailable for OPDS books', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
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
    const handleBookDownload = vi.fn(async () => {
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
    const handleBookDownload = vi.fn(async () => true);

    const { result } = renderHook(() => useOpenBook({ setLoading, handleBookDownload }));

    await act(async () => {
      await result.current.openBook(makeVirtualBook());
      vi.runAllTimers();
    });

    expect(handleBookDownload).toHaveBeenCalledTimes(1);
    expect(mocks.navigateToReader).not.toHaveBeenCalled();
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

  it('does not dispatch delete-books for an offloaded OPDS book that has a filePath', async () => {
    const setLoading = vi.fn();
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');
    const handleBookDownload = vi.fn(async () => true);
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
    const handleBookDownload = vi.fn(async () => {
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
