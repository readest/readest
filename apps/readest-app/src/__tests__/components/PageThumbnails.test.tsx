// @vitest-environment happy-dom
import { render, fireEvent, act, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BookDoc } from '@/libs/document';
import { PageThumbnailsRow } from '@/app/reader/components/sidebar/PageThumbnails';
import * as pageThumbnails from '@/app/reader/utils/pageThumbnails';

vi.mock('@/context/EnvContext', () => {
  const appService = {};
  return { useEnv: () => ({ appService }) };
});
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, opts?: { number: number }) =>
    key.replace('{{number}}', String(opts?.number)),
}));
vi.mock('@/app/reader/utils/pageThumbnails', () => ({
  getCachedPageThumbnail: vi.fn(() => null),
  loadPageThumbnail: vi.fn(async () => 'blob:reloaded'),
}));

const bookDoc = { rendition: {} } as unknown as BookDoc;

// Delivers the crossings queued since the last callback, oldest first.
let cross: (...isIntersecting: boolean[]) => void = () => {};

const renderRow = (pages = [4], initialPage?: number) => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        cross = (...states) =>
          act(() => callback(states.map((isIntersecting) => ({ isIntersecting }))));
      }
      observe() {}
      disconnect() {}
    },
  );
  const row = (currentPage?: number) => (
    <PageThumbnailsRow
      bookKey='hash-1'
      bookDoc={bookDoc}
      depth={0}
      pages={pages}
      columns={3}
      currentPage={currentPage}
      onPageClick={() => {}}
    />
  );
  const view = render(row(initialPage));
  return { ...view, select: (page: number) => view.rerender(row(page)) };
};
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('PageThumbnail', () => {
  // The memory cache revokes object URLs it evicts, so a mounted image whose
  // URL was revoked must fetch the thumbnail again rather than stay broken.
  it('reloads the thumbnail once when its image fails to load', async () => {
    vi.mocked(pageThumbnails.getCachedPageThumbnail).mockReturnValueOnce('blob:evicted');
    const { container } = renderRow();
    cross(true);
    const img = container.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('blob:evicted');

    fireEvent.error(img);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(pageThumbnails.loadPageThumbnail).toHaveBeenCalledTimes(1);
    expect(container.querySelector('img')!.getAttribute('src')).toBe('blob:reloaded');

    // A thumbnail that is broken for good doesn't retry forever.
    fireEvent.error(container.querySelector('img')!);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(pageThumbnails.loadPageThumbnail).toHaveBeenCalledTimes(1);
  });
});

describe('PageThumbnailsRow', () => {
  it('loads the newly selected page ahead of its visible siblings', async () => {
    const { select } = renderRow([12, 13, 14], 14);
    const loaded = () => vi.mocked(pageThumbnails.loadPageThumbnail).mock.calls.map((c) => c[3]);
    cross(true);
    await wait(0);
    expect(loaded()).toEqual([14]);
    await wait(50);
    select(13);
    await wait(0);
    expect(loaded()).toEqual([14, 13]);
    await wait(200);
    expect(loaded()).toEqual([14, 13, 12]);
  });

  // A cancelled load loses its turn: the page would wait behind its siblings again.
  it('keeps the queued loads when the page is turned', async () => {
    const load = vi.mocked(pageThumbnails.loadPageThumbnail);
    for (let i = 0; i < 3; i++) load.mockReturnValueOnce(new Promise(() => {}));
    const { select } = renderRow([12, 13, 14], 14);
    cross(true);
    await wait(200);
    select(13);
    await wait(200);
    expect(load.mock.calls.map((c) => [c[3], c[4]!.aborted])).toEqual([
      [14, false],
      [12, false],
      [13, false],
    ]);
  });

  it('loads a thumbnail only once its row is on screen', async () => {
    renderRow();
    cross(false);
    await wait(1000);
    expect(pageThumbnails.loadPageThumbnail).not.toHaveBeenCalled();

    cross(true);
    await wait(200);
    expect(pageThumbnails.loadPageThumbnail).toHaveBeenCalledTimes(1);
  });

  it('gives up a thumbnail whose row scrolls away', async () => {
    renderRow();
    cross(true);
    await wait(50);
    cross(false);
    await wait(1000);
    expect(pageThumbnails.loadPageThumbnail).not.toHaveBeenCalled();

    vi.mocked(pageThumbnails.loadPageThumbnail).mockReturnValueOnce(new Promise(() => {}));
    cross(true);
    await wait(200);
    const signal = vi.mocked(pageThumbnails.loadPageThumbnail).mock.calls[0]![4]!;
    expect(signal.aborted).toBe(false);
    cross(false);
    expect(signal.aborted).toBe(true);
  });

  it('goes by the last crossing when several arrive together', async () => {
    renderRow();
    cross(false, true);
    await wait(200);
    expect(pageThumbnails.loadPageThumbnail).toHaveBeenCalledTimes(1);
  });
});
