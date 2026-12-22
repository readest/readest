// @vitest-environment happy-dom
import { render, fireEvent, act, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BookDoc } from '@/libs/document';
import { PageThumbnailsRow } from '@/app/reader/components/sidebar/PageThumbnails';
import * as pageThumbnails from '@/app/reader/utils/pageThumbnails';

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {} }) }));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, opts?: { number: number }) =>
    key.replace('{{number}}', String(opts?.number)),
}));
vi.mock('@/app/reader/utils/pageThumbnails', () => ({
  getCachedPageThumbnail: vi.fn(() => 'blob:evicted'),
  loadPageThumbnail: vi.fn(async () => 'blob:reloaded'),
}));

const bookDoc = { rendition: {} } as unknown as BookDoc;

const renderRow = (comic = false) =>
  render(
    <PageThumbnailsRow
      bookKey='hash-1'
      bookDoc={bookDoc}
      depth={0}
      pages={[4]}
      columns={3}
      comic={comic}
      onPageClick={() => {}}
    />,
  );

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
    vi.useFakeTimers();
    const { container } = renderRow();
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

describe('PageThumbnailsRow of a comic', () => {
  // Delivers the crossings queued since the last callback, oldest first.
  let cross: (...isIntersecting: boolean[]) => void = () => {};

  const renderComicRow = () => {
    vi.useFakeTimers();
    vi.mocked(pageThumbnails.getCachedPageThumbnail).mockReturnValueOnce(null);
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
    return renderRow(true);
  };
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it('loads a thumbnail only once its row is on screen', async () => {
    renderComicRow();
    cross(false);
    await wait(1000);
    expect(pageThumbnails.loadPageThumbnail).not.toHaveBeenCalled();

    cross(true);
    await wait(200);
    expect(pageThumbnails.loadPageThumbnail).toHaveBeenCalledTimes(1);
  });

  it('gives up a thumbnail whose row scrolls away', async () => {
    renderComicRow();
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
    renderComicRow();
    cross(false, true);
    await wait(200);
    expect(pageThumbnails.loadPageThumbnail).toHaveBeenCalledTimes(1);
  });
});
