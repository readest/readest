// @vitest-environment happy-dom
// A series can keep its next unread books on the device (#9253): each one read
// to the end makes room for the next.
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Book } from '@/types/book';
import type { SystemSettings } from '@/types/settings';

const queue = vi.hoisted(() => ({
  waitUntilReady: async () => {},
  queueDownload: vi.fn(),
  queueAbsOfflineDownload: vi.fn(),
}));
vi.mock('@/services/transferManager', () => ({ transferManager: queue }));

import { useKeepOffline } from '@/hooks/useKeepOffline';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';

const book = (seriesIndex: number, overrides: Partial<Book> = {}, series = 'Harbour'): Book => ({
  hash: `${series}-${seriesIndex}`,
  format: 'EPUB',
  title: `#${seriesIndex}`,
  author: '',
  createdAt: 1,
  updatedAt: 1,
  uploadedAt: 1,
  metadata: { title: '', author: '', language: 'en', series, seriesIndex },
  ...overrides,
});
const finished = { readingStatus: 'finished' as const, updatedAt: 5, downloadedAt: 1 };
const reading = { progress: [3, 9] as [number, number], updatedAt: 9 };

const setLibrary = (books: Book[]) => useLibraryStore.getState().setLibrary(books);
const keep = (keepOffline?: Record<string, number>) =>
  useSettingsStore.setState({ settings: { keepOffline } as SystemSettings });
const queued = () => queue.queueDownload.mock.calls.map(([{ hash }]) => hash);
const connection = Object.assign(new EventTarget(), { type: 'wifi' });

describe('useKeepOffline', () => {
  beforeEach(() => {
    queue.queueDownload.mockClear();
    queue.queueAbsOfflineDownload.mockClear();
    connection.type = 'wifi';
    vi.stubGlobal('navigator', { connection });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('downloads the next unread books after the one being read, without a toast', async () => {
    keep({ Harbour: 2 });
    setLibrary([1, 2, 3, 4, 5, 6].map((n) => book(n, n === 1 ? finished : n === 2 ? reading : {})));
    await act(async () => void renderHook(() => useKeepOffline(true)));
    expect(queued()).toEqual(['Harbour-2', 'Harbour-3', 'Harbour-4']);
    expect(queue.queueDownload).toHaveBeenLastCalledWith(expect.anything(), undefined, true);
  });

  it('downloads one more when a book is finished', async () => {
    keep({ Harbour: 2 });
    const here = { downloadedAt: 1 };
    const books = [
      book(1, { ...reading, ...here }),
      book(2, here),
      book(3, here),
      book(4),
      book(5),
    ];
    setLibrary(books);
    await act(async () => void renderHook(() => useKeepOffline(true)));
    expect(queued()).toEqual([]);
    await act(async () => setLibrary([{ ...books[0]!, ...finished }, ...books.slice(1)]));
    expect(queued()).toEqual([]);
    await act(async () =>
      setLibrary([book(1, finished), book(2, { ...finished, updatedAt: 7 }), ...books.slice(2)]),
    );
    expect(queued()).toEqual(['Harbour-4']);
  });

  it('skips books with no copy to fetch, and series that keep nothing', async () => {
    keep({ Harbour: 3 });
    setLibrary([
      book(1, { uploadedAt: null }),
      book(2, { deletedAt: 3 }),
      book(3),
      book(4, { downloadedAt: 2 }),
      book(1, {}, 'Other'),
    ]);
    await act(async () => void renderHook(() => useKeepOffline(true)));
    expect(queued()).toEqual(['Harbour-3']);

    queue.queueDownload.mockClear();
    await act(async () => keep());
    expect(queued()).toEqual([]);
  });

  it('keeps audiobooks of a media server offline too', async () => {
    keep({ Harbour: 1 });
    setLibrary([book(1, { format: 'ABS', uploadedAt: null }), book(2, { format: 'ABS' })]);
    await act(async () => void renderHook(() => useKeepOffline(true)));
    expect(queue.queueAbsOfflineDownload.mock.calls.map(([{ hash }]) => hash)).toEqual([
      'Harbour-1',
    ]);
    expect(queued()).toEqual([]);
  });

  it('waits on mobile data until the connection changes', async () => {
    keep({ Harbour: 1 });
    connection.type = 'cellular';
    setLibrary([book(1), book(2)]);
    await act(async () => void renderHook(() => useKeepOffline(true)));
    expect(queued()).toEqual([]);
    connection.type = 'wifi';
    await act(async () => void connection.dispatchEvent(new Event('change')));
    expect(queued()).toEqual(['Harbour-1']);
  });

  it('does nothing before the library is loaded', async () => {
    keep({ Harbour: 1 });
    setLibrary([book(1)]);
    await act(async () => void renderHook(() => useKeepOffline(false)));
    expect(queued()).toEqual([]);
  });
});
