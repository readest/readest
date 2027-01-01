// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';

const { appService } = vi.hoisted(() => ({
  appService: { isBookAvailable: async () => false, saveLibraryBooks: async () => {} },
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: { getAppService: async () => appService }, appService }),
}));

import { useMakeBookAvailable } from '@/hooks/useMakeBookAvailable';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';

afterEach(cleanup);

it('a book deleted by a sync while it downloads to open stays deleted (#9232)', async () => {
  const book = { hash: 'h1', format: 'EPUB', title: 'Title', author: '', uploadedAt: 1 } as Book;
  useLibraryStore.getState().setLibrary([book]);
  const handleBookDownload = vi.fn(async () => {
    useLibraryStore.getState().setLibrary([{ ...book, deletedAt: 5000 }]);
    return false;
  });
  const { result } = renderHook(() =>
    useMakeBookAvailable({ setLoading: vi.fn(), handleBookDownload }),
  );

  expect(await result.current(book)).toBe(false);
  expect(useLibraryStore.getState().library[0]!.deletedAt).toBe(5000);
});

// With neither a cloud copy nor a file mirror, the opened book came from the reader's server.
it('downloads a book the Grimmory library sync listed to open it (#10187)', async () => {
  const metadata = { grimmorySource: 'grimmory:book:7' } as Book['metadata'];
  const book = { hash: 'h1', format: 'EPUB', title: 'Title', author: '', metadata } as Book;
  const handleBookDownload = vi.fn(async () => true);
  const { result } = renderHook(() =>
    useMakeBookAvailable({ setLoading: vi.fn(), handleBookDownload }),
  );
  expect(await result.current(book)).toBe(true);
  expect(handleBookDownload).toHaveBeenCalledWith(book, { queued: false });
});
