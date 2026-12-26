// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { Book } from '@/types/book';

const { readWebCover } = vi.hoisted(() => ({
  readWebCover: vi.fn(async () => new File(['cover'], 'cover.png')),
}));
vi.mock('@/services/webBookCovers', () => ({ readWebCover }));
// Every cover is on screen: happy-dom's IntersectionObserver never reports one.
vi.mock('@/services/coverThumbnailService', () => ({
  observeCoverForThumbnail: (_cover: Element, load: () => void) => load(),
}));

import { useBookCoverUrl } from '@/hooks/useBookCoverUrl';

const book = {
  hash: 'h1',
  coverHash: 'c1',
  title: 'Book',
  author: '',
  format: 'EPUB',
  createdAt: 1,
  updatedAt: 1,
} as Book;

let urls = 0;
const createObjectURL = vi.fn(() => `blob:cover-${++urls}`);
const revokeObjectURL = vi.fn();

beforeEach(() => {
  urls = 0;
  readWebCover.mockClear();
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }));
});

afterEach(() => {
  cleanup();
});

describe('useBookCoverUrl', () => {
  test('keeps the cover shown when a save replaces the Book with the same cover', async () => {
    const { result, rerender } = renderHook(({ book }) => useBookCoverUrl(book), {
      initialProps: { book },
    });
    await waitFor(() => expect(result.current).toBe('blob:cover-1'));

    // A progress or reading status save hands the shelf a new object.
    rerender({ book: { ...book, readingStatus: 'finished', updatedAt: 2 } });

    expect(result.current).toBe('blob:cover-1');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(result.current).toBe('blob:cover-1');
    expect(readWebCover).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).not.toHaveBeenCalled();
  });

  test('a new cover loads and the previous URL is released', async () => {
    const { result, rerender } = renderHook(({ book }) => useBookCoverUrl(book), {
      initialProps: { book },
    });
    await waitFor(() => expect(result.current).toBe('blob:cover-1'));

    rerender({ book: { ...book, coverHash: 'c2' } });

    await waitFor(() => expect(result.current).toBe('blob:cover-2'));
    expect(readWebCover).toHaveBeenCalledTimes(2);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:cover-1');
  });

  test('the shelf shows a scaled cover for a comic an import or a sync just added', async () => {
    const target = { current: document.createElement('div') };
    const comic = { ...book, format: 'CBZ', coverImageUrl: 'blob:whole' } as Book;
    const { result, rerender } = renderHook(({ book, target }) => useBookCoverUrl(book, target), {
      initialProps: { book: comic, target } as {
        book: Book;
        target?: { current: HTMLDivElement };
      },
    });
    await waitFor(() => expect(result.current).toBe('blob:cover-1'));
    expect(readWebCover).toHaveBeenCalledExactlyOnceWith(
      { hash: 'h1', coverHash: 'c1', coverImageUrl: 'blob:whole' },
      true,
    );

    // Outside the shelf, and for other books, the whole cover stays.
    rerender({ book: comic, target: undefined });
    expect(result.current).toBe('blob:whole');
    rerender({ book: { ...comic, format: 'EPUB' }, target });
    expect(result.current).toBe('blob:whole');
    expect(readWebCover).toHaveBeenCalledTimes(1);
  });

  test('a comic scrolled past before its turn is not decoded', async () => {
    const decoded: string[] = [];
    const finish: ((file: File) => void)[] = [];
    readWebCover.mockImplementation((({ hash }: Book) => {
      decoded.push(hash);
      return new Promise<File>((resolve) => finish.push(resolve));
    }) as unknown as typeof readWebCover);
    const target = { current: document.createElement('div') };
    const tiles = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].map((hash) =>
      renderHook(() => useBookCoverUrl({ ...book, hash, format: 'CBZ' }, target)),
    );
    // A few at a time, in shelf order.
    expect(decoded).toEqual(['c1', 'c2', 'c3']);

    tiles[3]!.unmount();
    tiles[4]!.unmount();
    finish[0]!(new File(['cover'], 'cover.jpg'));
    await waitFor(() => expect(tiles[0]!.result.current).toBe('blob:cover-1'));

    expect(decoded).toEqual(['c1', 'c2', 'c3', 'c6']);
    finish.forEach((resolve) => resolve(new File(['cover'], 'cover.jpg')));
  });

  test('a comic on screen is decoded before one that scrolled away but stayed mounted', async () => {
    const decoded: string[] = [];
    const finish: ((file: File) => void)[] = [];
    readWebCover.mockImplementation((({ hash }: Book) => {
      decoded.push(hash);
      return new Promise<File>((resolve) => finish.push(resolve));
    }) as unknown as typeof readWebCover);
    // A group's strip in the list keeps the covers a swipe has passed.
    const tile = (hash: string, left: number) => {
      const target = { current: document.createElement('div') };
      target.current.getBoundingClientRect = () => new DOMRect(left, 0, 80, 120);
      return renderHook(() => useBookCoverUrl({ ...book, hash, format: 'CBZ' }, target));
    };
    const tiles = [tile('s1', 0), tile('s2', 0), tile('s3', 0), tile('s4', -400), tile('s5', 10)];
    expect(decoded).toEqual(['s1', 's2', 's3']);

    finish[0]!(new File(['cover'], 'cover.jpg'));
    await waitFor(() => expect(tiles[0]!.result.current).toBe('blob:cover-1'));

    expect(decoded).toEqual(['s1', 's2', 's3', 's5']);
    finish.forEach((resolve) => resolve(new File(['cover'], 'cover.jpg')));
  });
});
