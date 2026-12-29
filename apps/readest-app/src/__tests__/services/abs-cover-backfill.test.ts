// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { unzipSync } from 'fflate';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { backfillAbsCovers, syncAbsServer } from '@/services/audiobookshelf/librarySync';
import { useABSServerStore } from '@/store/absServerStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { makeAbsFilePath } from '@/utils/audiobook';
import { getCoverFilename } from '@/utils/book';
import { md5, partialMD5 } from '@/utils/md5';
import type { ABSServer } from '@/types/audiobookshelf';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import type { SystemSettings } from '@/types/settings';

// absServerStore publishes replica upserts/deletes from its mutators; state
// here is seeded via setState, but the module imports replicaPublish at load.
vi.mock('@/services/sync/replicaPublish', () => ({
  publishReplicaUpsert: vi.fn(),
  publishReplicaDelete: vi.fn(),
}));

vi.mock('@/libs/storage', () => ({
  downloadFile: vi.fn(),
}));

const client = vi.hoisted(() => ({
  getLibraries: vi.fn(),
  getLibraryItems: vi.fn(),
  getMe: vi.fn(),
  buildCoverUrl: (itemId: string) => `http://abs.local/api/items/${itemId}/cover`,
  allowSelfSignedCert: false,
}));

vi.mock('@/services/audiobookshelf/createClient', () => ({ createAbsClient: () => client }));

import { downloadFile } from '@/libs/storage';

const mockedDownloadFile = vi.mocked(downloadFile);

const server: ABSServer = {
  id: 'srv1',
  contentId: 'srv1',
  addedAt: 1,
  name: 'Home',
  url: 'http://abs.local',
};

const makeAbsBook = (itemId: string, overrides: Partial<Book> = {}): Book =>
  ({
    hash: `hash-${itemId}`,
    format: 'ABS',
    title: `Title ${itemId}`,
    author: 'Author',
    filePath: makeAbsFilePath('srv1', itemId),
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }) as Book;

const alice = await readFile(new URL('../fixtures/data/sample-alice.epub', import.meta.url));
const cover = new Uint8Array(unzipSync(alice)['OPS/images/cover.png']!);
const coverHash = await partialMD5(new File([cover], 'cover.png'));

const makeAppService = (coverExists = false) =>
  ({
    resolveFilePath: vi.fn(async (path: string) => `/cache/${path}`),
    exists: vi.fn(async () => coverExists),
    readFile: vi.fn(async () => cover.buffer),
    writeFile: vi.fn(async () => {}),
    deleteFile: vi.fn(async () => {}),
    computeCoverHash: vi.fn(),
    generateCoverImageUrl: vi.fn(async () => 'blob:new-cover-url'),
    saveLibraryBooks: vi.fn(async () => {}),
    saveSettings: vi.fn(async () => {}),
  }) as unknown as AppService;

// What the reader and the player write while a cover downloads (#8956).
const editLibraryMeanwhile = (hash: string) => {
  const { library, setLibrary } = useLibraryStore.getState();
  const imported = { hash: 'h-epub', format: 'EPUB', title: 'Imported', createdAt: 2 } as Book;
  setLibrary([
    ...library.map((b) =>
      b.hash === hash ? { ...b, progress: [500, 1000] as [number, number] } : b,
    ),
    imported,
  ]);
};

describe('backfillAbsCovers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedDownloadFile.mockResolvedValue(undefined as never);
    useABSServerStore.setState({ servers: [server] });
    useLibraryStore.setState({ library: [] });
    useSettingsStore.setState({
      settings: { absServers: [] } as unknown as SystemSettings,
    });
  });

  it('downloads a missing cover unauthenticated and persists the updated book', async () => {
    const book = makeAbsBook('item1');
    useLibraryStore.setState({ library: [book] });
    const appService = makeAppService(false);

    await backfillAbsCovers(appService);

    expect(mockedDownloadFile).toHaveBeenCalledTimes(1);
    // Cover endpoint is public — the URL must carry no token.
    const arg = mockedDownloadFile.mock.calls[0]![0] as { url: string };
    expect(arg.url).toBe('http://abs.local/api/items/item1/cover');

    const updated = useLibraryStore.getState().library.find((b) => b.hash === book.hash)!;
    expect(appService.computeCoverHash).not.toHaveBeenCalled();
    expect(updated.coverHash).toBe(coverHash);
    expect(updated.coverImageUrl).toBe('blob:new-cover-url');
    // The store entry must be a fresh object; the original book object in the
    // pre-save library must not have been mutated in place.
    expect(updated).not.toBe(book);
    expect(book.coverHash).toBeUndefined();

    expect(appService.saveLibraryBooks).toHaveBeenCalledTimes(1);
    const saved = vi.mocked(appService.saveLibraryBooks).mock.calls[0]![0] as Book[];
    expect(saved.find((b) => b.hash === book.hash)?.coverHash).toBe(coverHash);
  });

  it('skips books whose server row is absent', async () => {
    useABSServerStore.setState({ servers: [] });
    useLibraryStore.setState({ library: [makeAbsBook('item1')] });
    const appService = makeAppService(false);

    await backfillAbsCovers(appService);

    expect(mockedDownloadFile).not.toHaveBeenCalled();
    expect(appService.saveLibraryBooks).not.toHaveBeenCalled();
  });

  it('skips books whose cover file already exists locally', async () => {
    const book = makeAbsBook('item1');
    useLibraryStore.setState({ library: [book] });
    const appService = makeAppService(true);

    await backfillAbsCovers(appService);

    expect(vi.mocked(appService.exists)).toHaveBeenCalledWith(getCoverFilename(book), 'Books');
    expect(mockedDownloadFile).not.toHaveBeenCalled();
    expect(appService.saveLibraryBooks).not.toHaveBeenCalled();
  });

  it('skips deleted books and non-ABS books', async () => {
    useLibraryStore.setState({
      library: [
        makeAbsBook('item1', { deletedAt: 123 }),
        { hash: 'h-epub', format: 'EPUB', title: 'T', filePath: '/books/t.epub' } as Book,
      ],
    });
    const appService = makeAppService(false);

    await backfillAbsCovers(appService);

    expect(mockedDownloadFile).not.toHaveBeenCalled();
    expect(appService.saveLibraryBooks).not.toHaveBeenCalled();
  });

  it('leaves the library untouched when the download fails', async () => {
    mockedDownloadFile.mockRejectedValue(new Error('offline'));
    const book = makeAbsBook('item1');
    useLibraryStore.setState({ library: [book] });
    const appService = makeAppService(false);

    await backfillAbsCovers(appService);

    const entry = useLibraryStore.getState().library.find((b) => b.hash === book.hash)!;
    expect(entry.coverHash).toBeUndefined();
    expect(appService.saveLibraryBooks).not.toHaveBeenCalled();
  });

  it('keeps progress written while the cover downloaded (#8956)', async () => {
    const book = makeAbsBook('item1', { progress: [100, 1000] });
    useLibraryStore.setState({ library: [book] });
    mockedDownloadFile.mockImplementation((async () => {
      editLibraryMeanwhile(book.hash);
    }) as never);

    await backfillAbsCovers(makeAppService(false));

    const library = useLibraryStore.getState().library;
    const entry = library.find((b) => b.hash === book.hash)!;
    expect(entry.progress).toEqual([500, 1000]);
    expect(entry.coverHash).toBe(coverHash);
    expect(library.map((b) => b.title)).toContain('Imported');
  });
});

describe('syncAbsServer', () => {
  const item = (id: string, title: string) => ({
    id,
    mediaType: 'book',
    media: { metadata: { title, authorName: 'Author' }, duration: 1000, numAudioFiles: 1 },
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useABSServerStore.setState({ servers: [server] });
    useSettingsStore.setState({
      settings: { absServers: [] } as unknown as SystemSettings,
    });
    client.getLibraries.mockResolvedValue([{ id: 'lib1', mediaType: 'book' }]);
    client.getMe.mockResolvedValue({ mediaProgress: [] });
  });

  it('applies the server delta onto the library as it is after the downloads (#8956)', async () => {
    // item1 is on the shelf and the server renamed it; item2 is new and has
    // no cover yet, so the sync downloads one.
    const shelved = makeAbsBook('item1', {
      hash: md5(makeAbsFilePath('srv1', 'item1')),
      progress: [100, 1000],
    });
    useLibraryStore.getState().setLibrary([shelved]);
    client.getLibraryItems.mockResolvedValue([item('item1', 'Renamed'), item('item2', 'New Book')]);
    mockedDownloadFile.mockImplementation((async () => {
      editLibraryMeanwhile(shelved.hash);
    }) as never);

    await syncAbsServer(makeAppService(false), server);

    const library = useLibraryStore.getState().library;
    const entry = library.find((b) => b.hash === shelved.hash)!;
    expect(entry.title).toBe('Renamed');
    expect(entry.progress).toEqual([500, 1000]);
    expect(library.map((b) => b.title)).toEqual(expect.arrayContaining(['Imported', 'New Book']));
    expect(library.find((b) => b.title === 'New Book')?.coverHash).toBe(coverHash);
  });

  it('saves the library only when the server changed something or a save failed', async () => {
    const library = () => useLibraryStore.getState().library;
    useLibraryStore.getState().setLibrary([]);
    client.getLibraryItems.mockResolvedValue([item('item1', 'New Book')]);
    const appService = makeAppService(true);
    await syncAbsServer(appService, server);
    expect(appService.saveLibraryBooks).toHaveBeenCalledTimes(1);

    const listed = library();
    await syncAbsServer(appService, server);
    expect(appService.saveLibraryBooks).toHaveBeenCalledTimes(1);
    expect(library()).toBe(listed);

    appService.retryLibrarySave = true;
    await syncAbsServer(appService, server);
    expect(appService.saveLibraryBooks).toHaveBeenCalledTimes(2);
    expect(appService.retryLibrarySave).toBe(false);

    client.getLibraryItems.mockResolvedValue([item('item1', 'Renamed')]);
    await syncAbsServer(appService, server);
    expect(appService.saveLibraryBooks).toHaveBeenCalledTimes(3);

    client.getLibraryItems.mockResolvedValue([]);
    await syncAbsServer(appService, server);
    expect(appService.saveLibraryBooks).toHaveBeenCalledTimes(4);
    expect(library()[0]!.deletedAt).toBeTruthy();
  });
});
