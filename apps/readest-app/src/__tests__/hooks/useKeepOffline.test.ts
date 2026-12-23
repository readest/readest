// @vitest-environment happy-dom
// A series can keep its next unread books on the device (#9253): each one read
// to the end makes room for the next.
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Book } from '@/types/book';
import type { SystemSettings } from '@/types/settings';

const queue = vi.hoisted(() => ({
  waitUntilReady: vi.fn(async () => {}),
  queueDownload: vi.fn(),
  dropAutomaticDownloads: vi.fn(),
}));
vi.mock('@/services/transferManager', () => ({ transferManager: queue }));

import { useKeepOffline } from '@/hooks/useKeepOffline';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useTransferStore } from '@/store/transferStore';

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
    vi.clearAllMocks();
    useTransferStore.setState({ transfers: {} });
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
    expect(queue.queueDownload).toHaveBeenLastCalledWith(expect.anything(), undefined, true, true);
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

  it('leaves audiobooks alone: offline is part of a plan there', async () => {
    keep({ Harbour: 2 });
    setLibrary([book(1, { format: 'ABS' }), book(2, { format: 'M4B' })]);
    await act(async () => void renderHook(() => useKeepOffline(true)));
    expect(queued()).toEqual([]);
  });

  it('does not bring back a download the reader cancelled', async () => {
    keep({ Harbour: 3 });
    setLibrary([book(1), book(2), book(3)]);
    const { addTransfer, setTransferStatus } = useTransferStore.getState();
    setTransferStatus(addTransfer('Harbour-2', '#2', 'download'), 'cancelled');
    setTransferStatus(addTransfer('Harbour-3', '#3', 'upload'), 'cancelled');
    await act(async () => void renderHook(() => useKeepOffline(true)));
    expect(queued()).toEqual(['Harbour-1', 'Harbour-3']);
  });

  it('downloads nothing when turned off before the queue is ready', async () => {
    let ready = () => {};
    queue.waitUntilReady.mockReturnValueOnce(new Promise<void>((resolve) => (ready = resolve)));
    keep({ Harbour: 1 });
    setLibrary([book(1)]);
    await act(async () => void renderHook(() => useKeepOffline(true)));
    await act(async () => keep());
    await act(async () => ready());
    expect(queued()).toEqual([]);
  });

  it('takes what still waits off the queue on mobile data, and once turned off', async () => {
    keep({ Harbour: 1 });
    setLibrary([book(1), book(2)]);
    await act(async () => void renderHook(() => useKeepOffline(true)));
    expect(queue.dropAutomaticDownloads).toHaveBeenLastCalledWith(['Harbour-1']);
    connection.type = 'cellular';
    await act(async () => void connection.dispatchEvent(new Event('change')));
    expect(queue.dropAutomaticDownloads).toHaveBeenLastCalledWith([]);

    connection.type = 'wifi';
    await act(async () => void connection.dispatchEvent(new Event('change')));
    expect(queue.dropAutomaticDownloads).toHaveBeenLastCalledWith(['Harbour-1']);
    await act(async () => keep());
    expect(queue.dropAutomaticDownloads).toHaveBeenLastCalledWith([]);
  });

  it('leaves the queue to the library while that does it', async () => {
    keep({ Harbour: 1 });
    setLibrary([book(1)]);
    await act(async () => void renderHook(() => useKeepOffline(false)));
    expect(queue.dropAutomaticDownloads).not.toHaveBeenCalled();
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
