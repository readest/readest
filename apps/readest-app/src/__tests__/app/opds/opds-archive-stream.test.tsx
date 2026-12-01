// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';

import type { Book } from '@/types/book';

// #8130: Read (Stream) on a ZIP or CBZ acquisition opens a hidden CBZ row that
// the reader reads by byte ranges. The page runs for real with the library
// store; the archive's server and the reader navigation are faked.

const h = vi.hoisted(() => ({
  onStreamArchive: null as null | ((url: string, title: string, author: string) => Promise<void>),
  existingBook: null as Book | null,
  probe: vi.fn(),
  status: 206,
  user: null as { id: string } | null,
  navigateToReader: vi.fn(),
  toast: vi.fn(),
  push: vi.fn(async () => ({})),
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
    h.probe();
    if (h.status !== 206) throw new Error(`The server did not return a byte range (${h.status})`);
    return new Response('P', { status: 206, headers: { 'Content-Range': 'bytes 0-0/1' } });
  },
}));

const appService = {
  hasRoundedWindow: false,
  saveLibraryBooks: vi.fn(async (_books: Book[]) => {}),
  createDir: vi.fn(async () => {}),
  exists: vi.fn(async (_path: string, _base: string) => false),
};
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService, envConfig: { getAppService: async () => appService } }),
}));
vi.mock('@/libs/sync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/libs/sync')>()),
  SyncClient: class {
    pushChanges = h.push;
  },
}));
vi.mock('@/services/sync/cloudSyncProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/sync/cloudSyncProvider')>()),
  isReadestCloudEnabled: () => true,
}));
vi.mock('@/services/sync/syncCategories', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/sync/syncCategories')>()),
  isSyncCategoryEnabled: () => true,
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: h.user }) }));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => true,
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/hooks/useTheme', () => ({ useTheme: () => {} }));
vi.mock('@/hooks/useTransferQueue', () => ({ useTransferQueue: () => {} }));
vi.mock('@/hooks/useKeyDownActions', () => ({ useKeyDownActions: () => {} }));
vi.mock('@/hooks/useQuotaStats', () => ({ useQuotaStats: () => ({ userProfilePlan: 'pro' }) }));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: null, isRoundedWindow: false, isIPhoneDuo: false }),
}));
vi.mock('@/app/opds/components/PublicationView', () => ({
  PublicationView: (props: { onStreamArchive: typeof h.onStreamArchive; existingBook?: Book }) => {
    h.onStreamArchive = props.onStreamArchive;
    h.existingBook = props.existingBook ?? null;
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
const { useSettingsStore } = await import('@/store/settingsStore');

const streamRows = () =>
  useLibraryStore.getState().library.filter((book) => book.url?.startsWith('opdsarchive://'));

beforeEach(async () => {
  h.status = 206;
  h.user = null;
  localStorage.removeItem('user');
  h.onStreamArchive = null;
  h.existingBook = null;
  h.probe.mockClear();
  appService.exists.mockResolvedValue(false);
  h.navigateToReader.mockClear();
  h.toast.mockClear();
  h.push.mockClear();
  useLibraryStore.getState().setLibrary([{ hash: 'old', title: 'Old Book' } as Book]);
  render(<BrowserPage />);
  await act(async () => {});
  expect(h.onStreamArchive).toBeTypeOf('function');
});

afterEach(() => {
  cleanup();
  localStorage.removeItem('user');
});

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

const openSignedInCatalog = async () => {
  cleanup();
  h.user = { id: 'user-1' };
  localStorage.setItem('user', JSON.stringify(h.user));
  const store = useSettingsStore.getState();
  store.setSettings({
    ...store.settings,
    opdsCatalogs: [{ id: 'cat-1', name: 'Catalog', url: 'https://catalog.example/feed.xml' }],
  } as typeof store.settings);
  render(<BrowserPage />);
  await act(async () => {});
};

it('persists one visible entry without recording the acquisition URL', async () => {
  await openSignedInCatalog();
  await act(() => h.onStreamArchive!(ARCHIVE, 'Comic', 'Artist'));
  await act(() => h.onStreamArchive!(ARCHIVE, 'Comic', 'Artist'));
  const books = useLibraryStore.getState().getVisibleLibrary();
  const reading = books.filter((book) => book.title === 'Comic');
  expect(reading).toHaveLength(1);
  expect(reading[0]!.metadata?.opdsArchiveSource).toBeDefined();
  expect(reading[0]!.url).toBeUndefined();
  expect(reading[0]!.uploadedAt).toBeUndefined();
  expect(appService.saveLibraryBooks).toHaveBeenCalledWith(books);
  expect(h.push).toHaveBeenCalledExactlyOnceWith({ books: [reading[0]] });
  expect(h.navigateToReader.mock.calls.slice(-2).map((call) => call[1])).toEqual([
    [reading[0]!.hash],
    [reading[0]!.hash],
  ]);
});

it('offers the exact saved row and opens it without probing the archive again', async () => {
  await openSignedInCatalog();
  await act(() => h.onStreamArchive!(ARCHIVE, 'Comic', 'Artist'));
  const library = useLibraryStore.getState().getVisibleLibrary();
  const archive = library.find((book) => book.title === 'Comic')!;
  const saved = { ...archive, downloadedAt: 1 };
  const wrongEdition = { ...saved, hash: saved.hash.slice(0, -32) + 'b'.repeat(32) };
  const imported = {
    ...saved,
    hash: 'imported',
    metadata: { title: 'Comic', author: 'Artist', language: 'en' },
  };
  const localCopy = Promise.withResolvers<boolean>();
  appService.exists.mockReturnValueOnce(localCopy.promise).mockResolvedValue(true);
  await act(async () => useLibraryStore.getState().setLibrary([imported, wrongEdition, saved]));
  expect(h.existingBook).toBeNull();
  await act(async () => localCopy.resolve(true));
  await waitFor(() => expect(h.existingBook?.hash).toBe(saved.hash));
  expect(appService.exists).toHaveBeenCalledWith(`${saved.hash}/Comic.cbz`, 'Books');

  h.probe.mockClear();
  h.status = 200;
  h.navigateToReader.mockClear();
  await act(() => h.onStreamArchive!(ARCHIVE, 'Comic', 'Artist'));
  expect(h.probe).not.toHaveBeenCalled();
  expect(h.navigateToReader.mock.calls[0]?.[1]).toEqual([saved.hash]);
});

it('probes the network when the recorded offline file no longer exists', async () => {
  await openSignedInCatalog();
  await act(() => h.onStreamArchive!(ARCHIVE, 'Comic', 'Artist'));
  const archive = useLibraryStore
    .getState()
    .getVisibleLibrary()
    .find((book) => book.title === 'Comic')!;
  act(() => useLibraryStore.getState().setLibrary([{ ...archive, downloadedAt: 1 }]));

  h.probe.mockClear();
  await act(() => h.onStreamArchive!(ARCHIVE, 'Comic', 'Artist'));
  expect(h.existingBook).toBeNull();
  expect(h.probe).toHaveBeenCalledOnce();
});
