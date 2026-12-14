// @vitest-environment happy-dom
import { renderHook, act, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { SystemSettings } from '@/types/settings';
import { DEFAULT_SYSTEM_SETTINGS } from '@/services/constants';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';

const mockIsBookAvailable = vi.hoisted(() => vi.fn());
const mockUpdateBook = vi.hoisted(() => vi.fn());

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({
    envConfig: {},
    appService: { isBookAvailable: mockIsBookAvailable },
  }),
}));

import { useMakeBookAvailable } from '@/hooks/useMakeBookAvailable';

describe('useMakeBookAvailable with BookOrbit ebooks', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    mockIsBookAvailable.mockReset();
    mockUpdateBook.mockReset();
    useSettingsStore.setState({ settings: DEFAULT_SYSTEM_SETTINGS as SystemSettings });
    useLibraryStore.setState({ updateBook: mockUpdateBook } as unknown as ReturnType<
      typeof useLibraryStore.getState
    >);
  });

  it('downloads remote-only BookOrbit ebook on demand without uploadedAt and does not overwrite with stale book', async () => {
    mockIsBookAvailable.mockResolvedValue(false);
    const handleBookDownload = vi.fn().mockResolvedValue(true);
    const setLoading = vi.fn();

    const remoteBookOrbitBook: Book = {
      hash: 'stub-hash',
      format: 'EPUB',
      title: 'Dune',
      author: 'Frank Herbert',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: {
        title: 'Dune',
        author: 'Frank Herbert',
        language: 'en',
        bookOrbitSource: 'bookorbit-ebook://42/101',
      },
    };

    const { result } = renderHook(() => useMakeBookAvailable({ setLoading, handleBookDownload }));

    let available = false;
    await act(async () => {
      available = await result.current(remoteBookOrbitBook);
    });

    expect(available).toBe(true);
    expect(handleBookDownload).toHaveBeenCalledWith(remoteBookOrbitBook, { queued: false });
    expect(mockUpdateBook).not.toHaveBeenCalled();
  });

  it('calls updateBook for non-BookOrbit cloud books after download', async () => {
    mockIsBookAvailable.mockResolvedValue(false);
    const handleBookDownload = vi.fn().mockResolvedValue(true);
    const setLoading = vi.fn();
    const cloudBook: Book = {
      hash: 'cloud-hash',
      format: 'EPUB',
      title: 'Cloud Book',
      author: 'Author',
      uploadedAt: 1000,
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
    };

    const { result } = renderHook(() => useMakeBookAvailable({ setLoading, handleBookDownload }));
    let available = false;
    await act(async () => {
      available = await result.current(cloudBook);
    });

    expect(available).toBe(true);
    expect(mockUpdateBook).toHaveBeenCalledWith({}, cloudBook);
  });

  it('returns true immediately when isBookAvailable is true even without downloadedAt/coverDownloadedAt', async () => {
    mockIsBookAvailable.mockResolvedValue(true);
    const handleBookDownload = vi.fn();
    const setLoading = vi.fn();
    const cloudBook: Book = {
      hash: 'cloud-local-hash',
      format: 'EPUB',
      title: 'Cloud Local',
      author: 'Author',
      uploadedAt: 1000,
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
    };

    const { result } = renderHook(() => useMakeBookAvailable({ setLoading, handleBookDownload }));
    let available = false;
    await act(async () => {
      available = await result.current(cloudBook);
    });

    expect(available).toBe(true);
    expect(mockIsBookAvailable).toHaveBeenCalledWith(cloudBook);
    expect(mockUpdateBook).toHaveBeenCalledWith({}, cloudBook);
    expect(handleBookDownload).not.toHaveBeenCalled();
    expect(setLoading).not.toHaveBeenCalled();
  });

  it('clears loading in finally when handleBookDownload returns false or rejects', async () => {
    mockIsBookAvailable.mockResolvedValue(false);
    const handleBookDownload = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error('network error'));
    const setLoading = vi.fn();
    const book: Book = {
      hash: 'stub-hash',
      format: 'EPUB',
      title: 'Dune',
      author: 'Frank Herbert',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: {
        title: 'Dune',
        author: 'Frank Herbert',
        language: 'en',
        bookOrbitSource: 'bookorbit-ebook://42/101',
      },
    };

    const { result } = renderHook(() => useMakeBookAvailable({ setLoading, handleBookDownload }));
    let ok = true;
    await act(async () => {
      ok = await result.current(book);
    });
    expect(ok).toBe(false);
    expect(setLoading).toHaveBeenCalledWith(false);

    setLoading.mockClear();
    await expect(
      act(async () => {
        await result.current(book);
      }),
    ).rejects.toThrow('network error');
    expect(setLoading).toHaveBeenCalledWith(false);
  });

  it('routes undownloaded BookOrbit stub through handleBookDownload even if isBookAvailable is true, and skips updateBook for downloaded coverless BookOrbit ebook', async () => {
    mockIsBookAvailable.mockResolvedValue(true);
    const handleBookDownload = vi.fn().mockResolvedValue(true);
    const setLoading = vi.fn();

    const inFlightStub: Book = {
      hash: 'inflight-stub',
      format: 'EPUB',
      title: 'In Flight',
      author: 'Author',
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
      metadata: {
        title: 'In Flight',
        author: 'Author',
        language: 'en',
        bookOrbitSource: 'bookorbit-ebook://42/101',
      },
    };
    const { result } = renderHook(() => useMakeBookAvailable({ setLoading, handleBookDownload }));
    await act(async () => {
      expect(await result.current(inFlightStub)).toBe(true);
    });
    expect(handleBookDownload).toHaveBeenCalledWith(inFlightStub, { queued: false });
    expect(mockUpdateBook).not.toHaveBeenCalled();

    handleBookDownload.mockClear();
    const coverlessDownloaded: Book = { ...inFlightStub, downloadedAt: 2000 };
    await act(async () => {
      expect(await result.current(coverlessDownloaded)).toBe(true);
    });
    expect(mockIsBookAvailable).toHaveBeenCalledWith(coverlessDownloaded);
    expect(handleBookDownload).not.toHaveBeenCalled();
    expect(mockUpdateBook).not.toHaveBeenCalled();
    expect(coverlessDownloaded.coverDownloadedAt).toBeUndefined();
  });
});
