// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { Book } from '@/types/book';

const { readWebCover } = vi.hoisted(() => ({
  readWebCover: vi.fn(async () => new File(['cover'], 'cover.png')),
}));
vi.mock('@/services/webBookCovers', () => ({ readWebCover }));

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
});
