// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { TTSController } from '@/services/tts/TTSController';
import type { SectionCacheStatus } from '@/services/tts/downloadChapters';
import { useTTSDownloadStore } from '@/store/ttsDownloadStore';

const mocks = vi.hoisted(() => ({
  attachController: vi.fn(),
  detachController: vi.fn(),
  queueChapter: vi.fn(),
  queueAll: vi.fn(),
  cancelItem: vi.fn(),
  removeBook: vi.fn(),
  retainLibraryBook: vi.fn(),
  getBookData: vi.fn(),
}));

vi.mock('@/services/tts/ttsDownloadManager', () => ({
  ttsDownloadManager: {
    attachController: mocks.attachController,
    detachController: mocks.detachController,
    queueChapter: mocks.queueChapter,
    queueAll: mocks.queueAll,
    cancelItem: mocks.cancelItem,
    removeBook: mocks.removeBook,
    retainLibraryBook: mocks.retainLibraryBook,
  },
}));

vi.mock('@/services/tts/TTSSessionManager', () => ({
  getBookHashFromKey: (bookKey: string) => bookKey.split('-')[0]!,
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({ getBookData: mocks.getBookData })),
}));

import { useTTSDownloads } from '@/app/reader/hooks/useTTSDownloads';

const makeController = (getStatuses: () => Map<number, SectionCacheStatus>) =>
  ({
    canDownload: () => true,
    view: {
      book: { sections: [{}] },
      resolveNavigation: () => null,
    },
    getSectionCacheStatuses: vi.fn(async () => getStatuses()),
    getCacheBytes: vi.fn(async () => 0),
    clearDownloads: vi.fn().mockResolvedValue(undefined),
  }) as unknown as TTSController;

describe('useTTSDownloads', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useTTSDownloadStore.setState({ items: {} });
    mocks.getBookData.mockReturnValue({ bookDoc: { toc: [] } });
  });

  afterEach(() => {
    cleanup();
    useTTSDownloadStore.setState({ items: {} });
  });

  test('lists the book’s chapters without an open reader', async () => {
    mocks.getBookData.mockReturnValue(undefined);
    const controller = makeController(() => new Map());
    // The opening spine and TOC entries from sample-alice.epub.
    const spine = ['cover.xml', 'title.xml', 'about.xml'];
    Object.assign(controller.view, {
      book: {
        sections: spine,
        toc: [
          { label: 'Title', href: 'title.xml' },
          { label: 'About', href: 'about.xml' },
        ],
      },
      resolveNavigation: (href: string) => ({ index: spine.indexOf(href) }),
    });
    const getController = () => controller;
    const { result } = renderHook(() => useTTSDownloads('alice', getController, true, false));
    await waitFor(() =>
      expect(result.current.chapters.map((c) => c.label)).toEqual(['Title', 'About']),
    );
  });

  test('awaits asynchronous PDF chapter destinations and skips rejected links', async () => {
    const controller = makeController(() => new Map());
    Object.assign(controller.view, {
      book: { sections: [{}, {}, {}] },
      resolveNavigation: async (href: string) => {
        const index = JSON.parse(href) as number;
        return { index };
      },
    });
    mocks.getBookData.mockReturnValue({
      bookDoc: {
        toc: [
          { label: 'First', href: '0' },
          { label: 'Broken', href: '' },
          { label: 'Last', href: '2' },
        ],
      },
    });
    const getController = () => controller;
    const { result } = renderHook(() => useTTSDownloads('bookhash', getController, false, true));

    await waitFor(() =>
      expect(result.current.chapters.map((c) => [c.label, c.startSection, c.endSection])).toEqual([
        ['First', 0, 2],
        ['Last', 2, 3],
      ]),
    );
  });

  test('falls back to section rows when every asynchronous destination fails', async () => {
    const controller = makeController(() => new Map());
    Object.assign(controller.view, {
      resolveNavigation: async () => {
        throw new Error('Invalid destination');
      },
    });
    mocks.getBookData.mockReturnValue({ bookDoc: { toc: [{ label: 'Broken', href: '' }] } });
    const { result } = renderHook(() => useTTSDownloads('bookhash', () => controller, false, true));
    await waitFor(() =>
      expect(result.current.chapters[0]).toMatchObject({
        key: 'section-0',
        startSection: 0,
        endSection: 1,
      }),
    );
    await act(async () => {});
  });

  test('does not publish chapter destinations from a previous book', async () => {
    const oldController = makeController(() => new Map());
    const newController = makeController(() => new Map());
    let finishOld: (value: { index: number }) => void = () => {};
    Object.assign(oldController.view, {
      resolveNavigation: () =>
        new Promise<{ index: number }>((resolve) => {
          finishOld = resolve;
        }),
    });
    Object.assign(newController.view, { resolveNavigation: async () => ({ index: 0 }) });
    mocks.getBookData.mockImplementation((key: string) => ({
      bookDoc: { toc: [{ label: key, href: '0' }] },
    }));
    const { result, rerender } = renderHook(
      ({ key, controller }) => useTTSDownloads(key, () => controller, false, true),
      { initialProps: { key: 'old', controller: oldController } },
    );
    rerender({ key: 'new', controller: newController });
    await waitFor(() => expect(result.current.chapters[0]?.label).toBe('new'));

    await act(async () => {
      finishOld({ index: 0 });
    });

    expect(result.current.chapters[0]?.label).toBe('new');
  });

  test('resumes queued downloads only once the session picked its engine', async () => {
    const controller = makeController(() => new Map());
    const getController = () => controller;
    const { rerender } = renderHook(
      ({ ready }) => useTTSDownloads('bookhash', getController, false, ready),
      { initialProps: { ready: false } },
    );
    // Before the clients initialize, the controller would download with its
    // default engine, not the voice the session is about to read with.
    await new Promise((r) => setTimeout(r, 0));
    expect(mocks.attachController).not.toHaveBeenCalled();
    rerender({ ready: true });
    await waitFor(() =>
      expect(mocks.attachController).toHaveBeenCalledWith('bookhash', getController),
    );
  });

  test('uses the stable book hash for persisted rows and every manager operation', async () => {
    const controller = makeController(() => new Map());
    const getController = () => controller;
    useTTSDownloadStore.getState().enqueue(
      {
        key: 'section-0',
        label: 'Section 1',
        depth: 0,
        startSection: 0,
        endSection: 1,
      },
      'bookhash',
    );

    const { result, unmount } = renderHook(() =>
      useTTSDownloads('bookhash-reader-session', getController, false, true),
    );

    await waitFor(() =>
      expect(mocks.attachController).toHaveBeenCalledWith('bookhash', getController),
    );
    expect(result.current.items).toHaveLength(1);
    await waitFor(() => expect(result.current.chapters).toHaveLength(1));

    act(() => result.current.downloadChapter(result.current.chapters[0]!));
    expect(mocks.queueChapter).toHaveBeenCalledWith(
      'bookhash',
      result.current.chapters[0],
      controller,
    );

    act(() => result.current.cancelChapter(result.current.chapters[0]!));
    expect(mocks.cancelItem).toHaveBeenCalledWith('bookhash:section-0');

    act(() => result.current.cancelAll());
    expect(mocks.removeBook).toHaveBeenCalledWith('bookhash');

    unmount();
    expect(mocks.detachController).toHaveBeenCalledWith('bookhash');
  });

  test('refreshes cache status when the final queue row is removed', async () => {
    let statuses = new Map<number, SectionCacheStatus>();
    const controller = makeController(() => statuses);
    const getController = () => controller;
    useTTSDownloadStore.getState().enqueue(
      {
        key: 'section-0',
        label: 'Section 1',
        depth: 0,
        startSection: 0,
        endSection: 1,
      },
      'bookhash',
    );

    const { result } = renderHook(() => useTTSDownloads('bookhash', getController, true, true));
    await waitFor(() => expect(controller.getSectionCacheStatuses).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.chapters).toHaveLength(1));
    expect(result.current.statusOf(result.current.chapters[0]!)).toBe('none');

    statuses = new Map([[0, { total: 1, recorded: 1, packed: true, pinned: true, active: false }]]);
    act(() => useTTSDownloadStore.getState().removeItem('bookhash:section-0'));

    await waitFor(() =>
      expect(result.current.statusOf(result.current.chapters[0]!)).toBe('complete'),
    );
  });

  test('ignores an older cache refresh that resolves after a newer one', async () => {
    const controller = makeController(() => new Map());
    let resolveOlder: (statuses: Map<number, SectionCacheStatus>) => void = () => {};
    let resolveNewer: (statuses: Map<number, SectionCacheStatus>) => void = () => {};
    vi.mocked(controller.getSectionCacheStatuses)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOlder = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveNewer = resolve;
          }),
      );
    const { result } = renderHook(() => useTTSDownloads('bookhash', () => controller, false, true));

    let older: Promise<void> = Promise.resolve();
    let newer: Promise<void> = Promise.resolve();
    act(() => {
      older = result.current.refresh();
      newer = result.current.refresh();
    });
    resolveNewer(
      new Map([[0, { total: 1, recorded: 1, packed: true, pinned: true, active: false }]]),
    );
    await act(async () => newer);
    expect(result.current.statusOf(result.current.chapters[0]!)).toBe('complete');

    resolveOlder(new Map());
    await act(async () => older);
    expect(result.current.statusOf(result.current.chapters[0]!)).toBe('complete');
  });

  test('clear downloads cancels the queue, clears pinned audio, and refreshes badges', async () => {
    const release = vi.fn();
    mocks.retainLibraryBook.mockReturnValueOnce(release);
    const controller = makeController(() => new Map());
    const getController = () => controller;
    const { result } = renderHook(() =>
      useTTSDownloads('bookhash-reader-session', getController, false, true),
    );

    let finishCancellation: () => void = () => {};
    mocks.removeBook.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishCancellation = resolve;
      }),
    );

    let clearing: Promise<void> = Promise.resolve();
    act(() => {
      clearing = result.current.clearDownloads();
    });
    expect(result.current.clearing).toBe(true);
    expect(release).not.toHaveBeenCalled();
    expect(controller.clearDownloads).not.toHaveBeenCalled();
    act(() => result.current.downloadChapter(result.current.chapters[0]!));
    expect(mocks.queueChapter).not.toHaveBeenCalled();

    finishCancellation();
    await act(async () => clearing);

    expect(mocks.removeBook).toHaveBeenCalledWith('bookhash');
    expect(controller.clearDownloads).toHaveBeenCalledTimes(1);
    expect(controller.getSectionCacheStatuses).toHaveBeenCalledTimes(1);
    expect(controller.getSectionCacheStatuses).toHaveBeenCalledBefore(release);
    expect(result.current.clearing).toBe(false);
  });
});
