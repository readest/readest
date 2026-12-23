// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Book } from '@/types/book';

const mockOpen = vi.hoisted(() => vi.fn());
const mockPartialMD5 = vi.hoisted(() => vi.fn());

vi.mock('@/utils/md5', async () => {
  const actual = await vi.importActual<typeof import('@/utils/md5')>('@/utils/md5');
  return { ...actual, partialMD5: mockPartialMD5 };
});

vi.mock('@/libs/document', async () => {
  const actual = await vi.importActual<typeof import('@/libs/document')>('@/libs/document');
  class MockDocumentLoader {
    open() {
      return mockOpen();
    }
  }
  return { ...actual, DocumentLoader: MockDocumentLoader };
});

vi.mock('@/utils/txt', () => ({ TxtToEpubConverter: vi.fn() }));
vi.mock('@/utils/svg', () => ({ svg2png: vi.fn() }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));
vi.mock('@/libs/storage', () => ({
  downloadFile: vi.fn(),
  uploadFile: vi.fn(),
  deleteFile: vi.fn(),
  createProgressHandler: vi.fn(),
  batchGetDownloadUrls: vi.fn(),
}));

import { BaseAppService } from '@/services/appService';
import { buildBookLookupIndex } from '@/services/bookService';
import { ingestFile } from '@/services/ingestService';
import type { SystemSettings } from '@/types/settings';
import { getMetadataHash } from '@/utils/book';

class TestAppService extends BaseAppService {
  protected fs = {
    openFile: vi.fn(),
    readFile: vi.fn(),
    writeFile: vi.fn(),
    copyFile: vi.fn(),
    removeFile: vi.fn(),
    readDir: vi.fn(),
    createDir: vi.fn(),
    removeDir: vi.fn(),
    exists: vi.fn(),
    stats: vi.fn(),
    resolvePath: vi.fn(),
    getURL: vi.fn(),
    getBlobURL: vi.fn().mockResolvedValue(''),
    getImageURL: vi.fn(),
    getPrefix: vi.fn(),
  };

  protected resolvePath() {
    return { baseDir: 0, basePrefix: async () => '', fp: '', base: 'Books' as const };
  }

  override osPlatform = 'linux' as BaseAppService['osPlatform'];

  async init() {}
  async setCustomRootDir() {}
  async selectDirectory() {
    return '';
  }
  async selectFiles() {
    return [];
  }
  async saveFile() {
    return false;
  }
  async saveImageToGallery() {
    return false;
  }
  async ask() {
    return false;
  }
  async openDatabase() {
    return {} as ReturnType<BaseAppService['openDatabase']>;
  }
  async createWindow() {}
  async getCacheDir() {
    return '';
  }
  async clearWebviewCache() {}
  async showNotification() {}

  getFs() {
    return this.fs;
  }
}

const TEST_METADATA = {
  title: 'Race Book',
  author: 'Race Author',
  language: 'en',
  identifier: 'race-id-1',
};

/**
 * The folder import pool runs several importBook calls concurrently against
 * one shared `books` array / lookup index. Each call reads `byHash` right
 * after `partialMD5` resolves but only writes the index much later (after
 * createDir / writeFile / cover awaits). Two files with identical bytes in
 * flight together therefore both miss the lookup and both push a row — one
 * source of the duplicate library entries in #5601. importBook must re-check
 * the index synchronously before pushing and adopt the winner's row instead.
 */
describe('importBook concurrent same-hash race', () => {
  let service: TestAppService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new TestAppService();
    const fs = service.getFs();
    fs.openFile.mockImplementation(
      async (path: string) => new File(['same-bytes'], path.split('/').pop()!),
    );
    fs.exists.mockResolvedValue(false);
    fs.createDir.mockResolvedValue(undefined);
    fs.writeFile.mockResolvedValue(undefined);
    fs.removeDir.mockResolvedValue(undefined);
    fs.readFile.mockResolvedValue('{}');

    mockOpen.mockImplementation(async () => ({
      book: {
        metadata: { ...TEST_METADATA },
        getCover: vi.fn().mockResolvedValue(null),
        destroy: vi.fn(),
      },
      format: 'EPUB',
    }));
  });

  const gateBothImportsOnHash = () => {
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    let arrived = 0;
    mockPartialMD5.mockImplementation(async () => {
      arrived += 1;
      if (arrived === 2) release();
      await barrier;
      return 'same-hash-race';
    });
  };

  it('does not push duplicate rows when two identical files import concurrently (books.find arm)', async () => {
    gateBothImportsOnHash();
    const books: Book[] = [];

    const [a, b] = await Promise.all([
      service.importBook('/watched/copy-one.epub', books),
      service.importBook('/watched/copy-two.epub', books),
    ]);

    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(books).toHaveLength(1);
    expect(a).toBe(b);
  });

  it('does not push duplicate rows when two identical files import concurrently (lookupIndex arm)', async () => {
    gateBothImportsOnHash();
    const books: Book[] = [];
    const lookupIndex = buildBookLookupIndex(books, 'linux');

    const [a, b] = await Promise.all([
      service.importBook('/watched/copy-one.epub', books, { lookupIndex }),
      service.importBook('/watched/copy-two.epub', books, { lookupIndex }),
    ]);

    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(books).toHaveLength(1);
    expect(a).toBe(b);
    expect(lookupIndex.byHash.get('same-hash-race')).toBe(a);
  });
});

/**
 * Calibre mints a new uuid for every export, so two exports of one book have
 * different hashes. Imported one after the other, the second updates the first.
 * Imported at once, neither found the other's row.
 */
describe('importBook with two exports of one book at once', () => {
  const OLD = 'uuid:08bc8344-c0c9-485c-afcb-c15202570205';
  const EXPORTS: Record<string, string> = {
    'one.epub': 'uuid:d559a18b-88fa-4560-9f1d-4922e2471ba4',
    'two.epub': 'uuid:1b0e0f9c-3d0c-4d0e-9c55-0d5f0a6f1c11',
  };
  const live = (books: Book[]) => books.filter((b) => !b.deletedAt).map((b) => b.hash);
  let service: TestAppService;
  let files: Map<string, unknown>;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new TestAppService();
    files = new Map();
    const fs = service.getFs();
    const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve));
    fs.openFile.mockImplementation(async (path: string) => new File(['epub'], path));
    fs.createDir.mockImplementation(nextTask);
    fs.exists.mockImplementation(async (path: string) =>
      [...files.keys()].some((file) => file === path || file.startsWith(`${path}/`)),
    );
    fs.stats.mockResolvedValue({ size: 4 });
    fs.readFile.mockImplementation(async (path: string) => {
      if (!files.has(path)) throw new Error(`No such file: ${path}`);
      return files.get(path);
    });
    fs.writeFile.mockImplementation(async (path: string, _base: string, content: unknown) => {
      await nextTask();
      files.set(path, content);
    });
    fs.copyFile.mockRejectedValue(new Error('not allowed'));
    fs.removeDir.mockImplementation(async (path: string) => {
      for (const file of [...files.keys()]) if (file.startsWith(`${path}/`)) files.delete(file);
    });
    mockPartialMD5.mockImplementation(async (file: File) => `hash-${file.name.split('.')[0]}`);
    const names = Object.keys(EXPORTS);
    let opened = 0;
    mockOpen.mockImplementation(async () => ({
      book: {
        metadata: { ...TEST_METADATA, identifier: EXPORTS[names[opened++]!] },
        getCover: vi.fn().mockResolvedValue(null),
      },
      format: 'EPUB',
    }));
  });

  const importBoth = (books: Book[], useIndex: boolean) => {
    const lookupIndex = useIndex ? buildBookLookupIndex(books, 'linux') : undefined;
    return Promise.allSettled(
      Object.keys(EXPORTS).map((name) => service.importBook(name, books, { lookupIndex })),
    );
  };

  it.each([true, false])('adds a new book once (lookup index: %s)', async (useIndex) => {
    const books: Book[] = [];
    await importBoth(books, useIndex);
    expect(live(books)).toEqual(['hash-two']);
  });

  it.each([
    true,
    false,
  ])('keeps the progress of a book in the library (lookup index: %s)', async (useIndex) => {
    const metadata = { ...TEST_METADATA, identifier: OLD };
    const book = {
      hash: 'hash-old',
      format: 'EPUB',
      title: metadata.title,
      sourceTitle: metadata.title,
      author: metadata.author,
      metaHash: getMetadataHash(metadata),
      metadata,
      createdAt: 1,
      updatedAt: 1,
    } as Book;
    files.set('hash-old/config.json', JSON.stringify({ progress: [42, 100], booknotes: [] }));
    // The second file is read while the first is still being copied.
    let copying!: () => void;
    const firstIsCopying = new Promise<void>((resolve) => {
      copying = resolve;
    });
    const fs = service.getFs();
    const write = fs.writeFile.getMockImplementation()!;
    fs.writeFile.mockImplementation(async (path: string, ...args: unknown[]) => {
      if (path.startsWith('hash-one/') && path.endsWith('.epub')) {
        copying();
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return write(path, ...args);
    });
    mockPartialMD5.mockImplementation(async (file: File) => {
      if (file.name === 'one.epub') return 'hash-one';
      await firstIsCopying;
      return 'hash-two';
    });
    const books = [book];
    await importBoth(books, useIndex);
    expect(live(books)).toEqual(['hash-two']);
    const config = JSON.parse(files.get('hash-two/config.json') as string);
    expect(config.progress).toEqual([42, 100]);
  });

  it('keeps the folder given to the first one when the second one fails', async () => {
    const createDir = service.getFs().createDir;
    const create = createDir.getMockImplementation()!;
    createDir.mockImplementationOnce(create).mockRejectedValueOnce(new Error('disk full'));
    const books: Book[] = [];
    const lookupIndex = buildBookLookupIndex(books, 'linux');
    const [one, two] = await Promise.allSettled(
      Object.keys(EXPORTS).map((file) =>
        ingestFile(
          { file, books, lookupIndex, groupId: 'fiction', groupName: 'Fiction' },
          { appService: service, settings: {} as SystemSettings, isLoggedIn: false },
        ),
      ),
    );
    expect([one!.status, two!.status]).toEqual(['fulfilled', 'rejected']);
    expect(live(books)).toEqual(['hash-one']);
    expect(books[0]!.groupName).toBe('Fiction');
  });

  it('imports the second one when the first one fails', async () => {
    service.getFs().createDir.mockRejectedValueOnce(new Error('disk full'));
    const books: Book[] = [];
    const [one, two] = await importBoth(books, true);
    expect([one!.status, two!.status]).toEqual(['rejected', 'fulfilled']);
    expect(live(books)).toEqual(['hash-two']);
  });
});
