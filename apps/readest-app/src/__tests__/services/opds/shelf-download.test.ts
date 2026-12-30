// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import type { SystemSettings } from '@/types/settings';

const mocks = vi.hoisted(() => ({
  downloadFile: vi.fn(),
  queueUploads: vi.fn(async (..._args: unknown[]) => {}),
}));
vi.mock('@/libs/storage', () => ({ downloadFile: mocks.downloadFile }));
vi.mock('@/utils/access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/access')>()),
  getUserID: async () => 'user',
}));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isWebAppPlatform: () => false,
  isTauriAppPlatform: () => true,
}));
vi.mock('@/app/opds/utils/opdsReq', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/opds/utils/opdsReq')>()),
  probeAuth: async (_url: string, username: string) => `login of ${username}`,
}));
vi.mock('@/services/opds/sourceMap', () => ({
  findBookByOPDSSources: async () => null,
  upsertOPDSSourceMapping: vi.fn(async () => {}),
}));
vi.mock('@/services/opds/cloudUpload', () => ({ queueOPDSBookUploads: mocks.queueUploads }));

import { HlcGenerator } from '@/libs/crdt';
import { transferManager } from '@/services/transferManager';
import { createOPDSBookshelf, defaultBookshelves } from '@/services/bookshelves/definitions';
import { applyBookshelfDraft } from '@/services/bookshelves/state';
import { upsertOPDSSourceMapping } from '@/services/opds/sourceMap';
import { getShelfEntryHash } from '@/services/opds/types';
import { readFlowState } from '@/services/sync/dataFlow/log';
import { DEFAULT_SYSTEM_SETTINGS } from '@/services/constants';
import { useLibraryStore } from '@/store/libraryStore';
import { useOPDSShelfStore } from '@/store/opdsShelfStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useTransferStore } from '@/store/transferStore';

const LIST = 'https://books.example/opds/new';
const shelf = createOPDSBookshelf('New', {
  url: LIST,
  title: 'New',
  catalogId: 'cat',
  catalogName: 'Books',
});
const book = (hash: string, title: string): Book => ({
  hash,
  title,
  author: 'Ann Author',
  format: 'EPUB',
  createdAt: 1,
  updatedAt: 1,
});
const tileOf = (pageUrl: string) => ({
  ...book(getShelfEntryHash({ id: 'urn:1', pageUrl }), 'Alpha'),
  uploadedAt: 1,
});
const tile = tileOf(LIST);
const saveLibraryBooks = vi.fn(async (_books: Book[]) => {});
const importBook = vi.fn();
const appService = {
  resolveFilePath: async (path: string) => `/cache/${path}`,
  saveLibraryBooks,
  importBook,
} as unknown as AppService;

const settle = () =>
  vi.waitFor(() => {
    const [transfer] = Object.values(useTransferStore.getState().transfers);
    expect(['completed', 'failed']).toContain(transfer?.status);
    return transfer!;
  });

describe('downloading a book of a catalog list from the bookshelf', () => {
  beforeEach(async () => {
    localStorage.clear();
    vi.clearAllMocks();
    useTransferStore.setState({ transfers: {}, activeCount: 0 });
    useLibraryStore.setState({ library: [book('old', 'Mine')] });
    const clock = new HlcGenerator('test');
    const builtin = defaultBookshelves(DEFAULT_SYSTEM_SETTINGS as SystemSettings);
    const { state } = applyBookshelfDraft({ rows: {} }, builtin, [...builtin, shelf], {
      userId: '',
      deviceId: 'test',
      next: () => clock.next(),
    });
    useSettingsStore.setState({
      settings: {
        version: 1,
        bookshelves: state,
        opdsCatalogs: [
          {
            id: 'local',
            contentId: 'cat',
            name: 'Books',
            url: LIST,
            username: 'me',
            password: 'pw',
          },
        ],
      } as SystemSettings,
    });
    const item = {
      entryId: 'urn:1',
      title: 'Alpha',
      acquisitionHref: '/1.epub',
      mimeType: 'application/epub+zip',
      metadata: { series: 'Letters' },
      baseURL: LIST,
    };
    const entry = { id: 'urn:1', title: 'Alpha', author: 'Ann Author', pageUrl: LIST, item };
    useOPDSShelfStore.setState({
      loaded: true,
      lists: { [shelf.id]: { checkedAt: 0, entries: [entry] } },
    });
    mocks.downloadFile.mockResolvedValue({});
    importBook.mockImplementation(async (_path: string, books: Book[]) => {
      const imported = book('new', 'Alpha');
      books.push(imported);
      return imported;
    });
    await transferManager.initialize(
      appService,
      () => useLibraryStore.getState().library,
      async () => {},
      (key) => key,
    );
  });

  it("imports the file with the catalog's login and metadata, and queues its upload", async () => {
    transferManager.queueDownload(tile);
    expect((await settle()).status).toBe('completed');
    expect(mocks.downloadFile).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://books.example/1.epub',
        headers: expect.objectContaining({ Authorization: 'login of me' }),
      }),
    );
    const { library } = useLibraryStore.getState();
    expect(library.map((b) => b.hash).sort()).toEqual(['new', 'old']);
    expect(library.find((b) => b.hash === 'new')?.metadata?.series).toBe('Letters');
    expect(saveLibraryBooks).toHaveBeenLastCalledWith(library);
    expect(upsertOPDSSourceMapping).toHaveBeenCalledWith(appService, {
      catalogId: 'cat',
      sourceUrl: 'https://books.example/1.epub',
      bookHash: 'new',
    });
    expect(mocks.queueUploads.mock.calls[0]![0]).toBe(true);
    expect(readFlowState().entries[0]).toMatchObject({ connector: 'opds', direction: 'pull' });
  });

  it('keeps what changed in the library during the download', async () => {
    mocks.downloadFile.mockImplementation(async () => {
      useLibraryStore.setState({ library: [book('meanwhile', 'Other'), book('old', 'Mine')] });
      return {};
    });
    transferManager.queueDownload(tile);
    await settle();
    expect(
      useLibraryStore
        .getState()
        .library.map((b) => b.hash)
        .sort(),
    ).toEqual(['meanwhile', 'new', 'old']);
  });

  it('takes the file from the catalog of the book tapped, when two list the same book', async () => {
    const { lists } = useOPDSShelfStore.getState();
    const [entry] = lists[shelf.id]!.entries;
    const other = 'https://nas.example/opds/new';
    const item = { ...entry!.item!, baseURL: other };
    useOPDSShelfStore.setState({
      lists: {
        [shelf.id]: { checkedAt: 0, entries: [entry!, { ...entry!, pageUrl: other, item }] },
      },
    });
    transferManager.queueDownload(tileOf(other));
    await settle();
    expect(mocks.downloadFile.mock.calls.map(([{ url }]) => url)).toEqual([
      'https://nas.example/1.epub',
    ]);
  });

  it("doesn't download a file again that it can't import", async () => {
    importBook.mockRejectedValue(new Error('Unsupported or corrupted book file'));
    transferManager.queueDownload(tile);
    expect(await settle()).toMatchObject({
      status: 'failed',
      error: 'Unsupported or corrupted book file',
    });
    expect(mocks.downloadFile).toHaveBeenCalledTimes(1);
    expect(useLibraryStore.getState().library.map((b) => b.hash)).toEqual(['old']);
  });
});
