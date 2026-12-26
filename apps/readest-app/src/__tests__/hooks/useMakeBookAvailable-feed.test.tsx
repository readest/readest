// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';

const { appService } = vi.hoisted(() => ({
  appService: { isBookAvailable: async () => true, saveLibraryBooks: async () => {} },
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: { getAppService: async () => appService }, appService }),
}));
vi.mock('@/services/sync/cloudSyncProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/sync/cloudSyncProvider')>()),
  getActiveFileSyncBackends: () => ['webdav'],
}));

import { useMakeBookAvailable } from '@/hooks/useMakeBookAvailable';
import { buildFeedBookUrl } from '@/services/rss/feedBookUrl';
import type { Book } from '@/types/book';

afterEach(cleanup);

// The books push reads coverDownloadedAt as "this feed's cover is in cloud storage".
it.each([
  [buildFeedBookUrl('https://librivox.org/rss/latest_releases'), false],
  [undefined, true],
])('opening %s with a file mirror on stamps the cover: %s (#9096)', async (url, stamped) => {
  const book = { hash: 'h1', format: 'EPUB', title: 'Title', author: '', url } as Book;
  const { result } = renderHook(() =>
    useMakeBookAvailable({ setLoading: vi.fn(), handleBookDownload: vi.fn() }),
  );
  expect(await result.current(book)).toBe(true);
  expect(!!book.coverDownloadedAt).toBe(stamped);
});
