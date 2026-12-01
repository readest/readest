// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

import type { Book } from '@/types/book';

// #8130: Read (Stream) on a ZIP or CBZ acquisition opens a hidden CBZ row that
// the reader reads by byte ranges. The page runs for real with the library
// store; the archive's server and the reader navigation are faked.

const h = vi.hoisted(() => ({
  onStreamArchive: null as null | ((url: string, title: string, author: string) => Promise<void>),
  status: 206,
  navigateToReader: vi.fn(),
  toast: vi.fn(),
}));

const ARCHIVE = 'https://catalog.example/comic.cbz';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams('url=https://catalog.example/feed.xml&id=cat-1'),
}));
vi.mock('@/utils/nav', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/nav')>()),
  navigateToReader: h.navigateToReader,
}));
vi.mock('@/utils/event', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/event')>();
  const dispatch = actual.eventDispatcher.dispatch.bind(actual.eventDispatcher);
  actual.eventDispatcher.dispatch = async (event: string, detail?: unknown) => {
    if (event === 'toast') h.toast(detail);
    return dispatch(event, detail);
  };
  return actual;
});
vi.mock('@/services/opds/archiveStream', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/opds/archiveStream')>()),
  createOpdsArchiveFetcher: () => async () => {
    if (h.status !== 206) throw new Error(`The server did not return a byte range (${h.status})`);
    return new Response('P', { status: 206, headers: { 'Content-Range': 'bytes 0-0/1' } });
  },
}));

const appService = { hasRoundedWindow: false, saveLibraryBooks: vi.fn(async () => {}) };
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService, envConfig: { getAppService: async () => appService } }),
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/hooks/useTheme', () => ({ useTheme: () => {} }));
vi.mock('@/hooks/useTransferQueue', () => ({ useTransferQueue: () => {} }));
vi.mock('@/hooks/useKeyDownActions', () => ({ useKeyDownActions: () => {} }));
vi.mock('@/hooks/useQuotaStats', () => ({ useQuotaStats: () => ({ userProfilePlan: 'pro' }) }));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: null, isRoundedWindow: false, isIPhoneDuo: false }),
}));
vi.mock('@/app/opds/components/PublicationView', () => ({
  PublicationView: (props: { onStreamArchive: typeof h.onStreamArchive }) => {
    h.onStreamArchive = props.onStreamArchive;
    return null;
  },
}));
vi.mock('@/app/opds/components/FeedView', () => ({ FeedView: () => null }));
vi.mock('@/app/opds/components/SearchView', () => ({ SearchView: () => null }));
vi.mock('@/app/opds/components/Navigation', () => ({ Navigation: () => null }));
vi.mock('@/app/opds/utils/opdsReq', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/opds/utils/opdsReq')>()),
  fetchWithAuth: vi.fn(async () => {
    const res = new Response(
      `<?xml version="1.0" encoding="UTF-8"?>
<entry xmlns="http://www.w3.org/2005/Atom">
  <title>Comic</title>
  <id>urn:test:comic</id>
  <link rel="http://opds-spec.org/acquisition" href="${ARCHIVE}" type="application/vnd.comicbook+zip"/>
</entry>`,
      { status: 200 },
    );
    Object.defineProperty(res, 'url', { value: 'https://catalog.example/feed.xml' });
    return res;
  }),
}));

const { default: BrowserPage } = await import('@/app/opds/page');
const { useLibraryStore } = await import('@/store/libraryStore');

const streamRows = () =>
  useLibraryStore.getState().library.filter((book) => book.url?.startsWith('opdsarchive://'));

beforeEach(async () => {
  h.status = 206;
  h.onStreamArchive = null;
  h.navigateToReader.mockClear();
  h.toast.mockClear();
  useLibraryStore.getState().setLibrary([{ hash: 'old', title: 'Old Book' } as Book]);
  render(<BrowserPage />);
  await act(async () => {});
  expect(h.onStreamArchive).toBeTypeOf('function');
});

afterEach(() => cleanup());

describe('Read (Stream) on a ZIP or CBZ acquisition (#8130)', () => {
  it('opens a hidden CBZ row, and the same row again on the next open', async () => {
    await act(() => h.onStreamArchive!(ARCHIVE, 'Comic', 'Artist'));
    await act(() => h.onStreamArchive!(ARCHIVE, 'Comic', 'Artist'));

    const rows = streamRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ format: 'CBZ', title: 'Comic', author: 'Artist' });
    expect(rows[0]!.deletedAt).toBeTypeOf('number');
    expect(h.navigateToReader).toHaveBeenCalledTimes(2);
    expect(h.navigateToReader.mock.calls[1]![1]).toEqual([rows[0]!.hash]);
  });

  it('stays in the catalog when the server cannot send a byte range', async () => {
    h.status = 200;

    await act(() => h.onStreamArchive!(ARCHIVE, 'Comic', 'Artist'));

    expect(h.navigateToReader).not.toHaveBeenCalled();
    expect(streamRows()).toHaveLength(0);
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        message: expect.stringMatching(/^Failed to start stream/),
      }),
    );
  });
});
