// @vitest-environment node
import { describe, expect, test, vi } from 'vitest';
import { BaseAppService } from '@/services/appService';
import type { DatabaseService } from '@/types/database';
import type { AppPlatform, BaseDir, FileSystem, ResolvedPath } from '@/types/system';

const books = [
  { hash: 'aaa', title: 'One', format: 'EPUB', coverHash: 'c1', createdAt: 1, updatedAt: 1 },
  { hash: 'bbb', title: 'Two', format: 'EPUB', coverHash: 'c2', createdAt: 2, updatedAt: 2 },
];

const createFs = (): FileSystem => {
  const unexpected = () => Promise.reject(new Error('not used'));
  return {
    resolvePath: (fp: string, base: BaseDir) => ({
      baseDir: 0,
      basePrefix: async () => '/base',
      fp,
      base,
    }),
    getURL: vi.fn((path: string) => `asset://${path}`),
    getBlobURL: vi.fn(async (path: string) => `blob:${path}`),
    getImageURL: vi.fn(unexpected),
    openFile: vi.fn(unexpected),
    copyFile: vi.fn(unexpected),
    readFile: vi.fn(async (path: string) => {
      if (path.endsWith('library.json')) return JSON.stringify(books);
      throw new Error(`unexpected read of ${path}`);
    }),
    writeFile: vi.fn(async () => {}),
    removeFile: vi.fn(async () => {}),
    readDir: vi.fn(async () => []),
    createDir: vi.fn(async () => {}),
    removeDir: vi.fn(async () => {}),
    exists: vi.fn(async () => true),
    stats: vi.fn(unexpected),
    getPrefix: vi.fn(async () => '/base'),
  };
};

class TestAppService extends BaseAppService {
  constructor(
    protected fs: FileSystem,
    platform: AppPlatform,
  ) {
    super();
    this.appPlatform = platform;
  }
  protected resolvePath(fp: string, base: BaseDir): ResolvedPath {
    return this.fs.resolvePath(fp, base);
  }
  async init() {}
  async setCustomRootDir() {}
  async selectDirectory() {
    return '';
  }
  async selectFiles() {
    return [];
  }
  async saveFile() {
    return true;
  }
  async saveImageToGallery() {
    return true;
  }
  async ask() {
    return true;
  }
  async openDatabase(): Promise<DatabaseService> {
    return {} as DatabaseService;
  }
}

describe('loadLibraryBooks covers (#8657)', () => {
  test('on web, loading the library reads no cover file', async () => {
    const fs = createFs();
    const loaded = await new TestAppService(fs, 'web').loadLibraryBooks();

    expect(loaded.map((book) => book.hash)).toEqual(['aaa', 'bbb']);
    // Covers load as each book comes into view, not before the first book shows.
    expect(fs.getBlobURL).not.toHaveBeenCalled();
    expect(fs.openFile).not.toHaveBeenCalled();
    expect(loaded.every((book) => book.coverImageUrl === undefined)).toBe(true);
  });

  test('native platforms still get a cover path for every book', async () => {
    const fs = createFs();
    const loaded = await new TestAppService(fs, 'tauri').loadLibraryBooks();

    expect(loaded.map((book) => book.coverImageUrl)).toEqual([
      expect.stringContaining('aaa/cover.png'),
      expect.stringContaining('bbb/cover.png'),
    ]);
    expect(fs.getBlobURL).not.toHaveBeenCalled();
  });
});
