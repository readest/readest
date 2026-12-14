// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Book } from '@/types/book';
import type { FileSystem } from '@/types/system';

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
import { refreshBookMetadata } from '@/services/bookService';

class TestAppService extends BaseAppService {
  private files = new Map<string, string | Uint8Array>();

  protected fs = {
    openFile: vi.fn(),
    readFile: vi.fn(async (fp: string) => this.files.get(fp) ?? ''),
    writeFile: vi.fn(async (fp: string, _base: string, content: string | Uint8Array) => {
      this.files.set(fp, content);
    }),
    copyFile: vi.fn(async (src: string, _sb: string, dst: string) => {
      const val = this.files.get(src);
      if (val !== undefined) this.files.set(dst, val);
    }),
    removeFile: vi.fn(),
    readDir: vi.fn(),
    createDir: vi.fn(),
    removeDir: vi.fn(async () => {}),
    exists: vi.fn(async (fp: string) => this.files.has(fp)),
    stats: vi.fn(),
    resolvePath: vi.fn(),
    getURL: vi.fn((fp: string) => `file://${fp}`),
    getBlobURL: vi.fn().mockResolvedValue(''),
    getImageURL: vi.fn(async (fp: string) => `file://${fp}`),
    getPrefix: vi.fn(),
  } as unknown as FileSystem;

  seedFile(fp: string, content: string | Uint8Array) {
    this.files.set(fp, content);
  }

  hasFile(fp: string) {
    return this.files.has(fp);
  }

  getFs(): FileSystem {
    return this.fs;
  }

  protected resolvePath() {
    return { baseDir: 0, basePrefix: async () => '', fp: '', base: 'Books' as const };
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
  async getInitBooksDir() {
    return '';
  }
  override async readDirectory() {
    return [];
  }
  async copyFilesToAppDir() {}
  override getDefaultViewSettings() {
    return {} as ReturnType<BaseAppService['getDefaultViewSettings']>;
  }
  async popToast() {}
}

describe('bookService BookOrbit metadata & bookOrbitFileHashMatch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('re-keys a stub matched via bookOrbitFileHash, migrates config & custom cover, preserves finished status, and tombstones retired stub', async () => {
    const appService = new TestAppService();
    const stubHash = 'stub-hash-100';
    const fileHash = 'real-file-hash-100';
    mockPartialMD5.mockResolvedValue(fileHash);
    mockOpen.mockResolvedValue({
      format: 'EPUB',
      book: {
        metadata: {
          title: 'Dune',
          author: 'Frank Herbert',
          language: 'en',
        },
        sections: [],
        getCover: async () => null,
        destroy: vi.fn(),
      },
    });

    appService.seedFile(
      `${stubHash}/config.json`,
      JSON.stringify({ bookHash: stubHash, progress: [1, 2] }),
    );
    appService.seedFile(`${stubHash}/cover.png`, new Uint8Array([1, 2, 3]));

    const stubBook: Book = {
      hash: stubHash,
      format: 'EPUB',
      title: 'Dune',
      author: 'Frank Herbert',
      readingStatus: 'finished',
      readingStatusUpdatedAt: 500,
      coverUpdatedAt: 600,
      createdAt: 100,
      updatedAt: 500,
      deletedAt: null,
      metadata: {
        title: 'Dune',
        author: 'Frank Herbert',
        language: 'en',
        bookOrbitSource: 'bookorbit-ebook://42/101',
        bookOrbitHasAudio: true,
        bookOrbitCoverVersion: 'v1',
        bookOrbitFileHash: fileHash,
      },
    };
    const books: Book[] = [stubBook];

    const file = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], 'dune.epub', {
      type: 'application/epub+zip',
    });
    const imported = await appService.importBook(file, books, { saveBook: true });

    expect(imported?.hash).toBe(fileHash);
    expect(imported?.readingStatus).toBe('finished');
    expect(imported?.metadata?.bookOrbitSource).toBe('bookorbit-ebook://42/101');
    expect(imported?.metadata?.bookOrbitFileHash).toBe(fileHash);
    expect(appService.hasFile(`${fileHash}/config.json`)).toBe(true);
    expect(appService.hasFile(`${fileHash}/cover.png`)).toBe(true);
    const migratedCfg = JSON.parse(
      (await appService.getFs().readFile(`${fileHash}/config.json`, 'Books', 'text')) as string,
    );
    expect(migratedCfg).toEqual(expect.objectContaining({ bookHash: fileHash, progress: [1, 2] }));

    const retired = books.find((b) => b.hash === stubHash);
    expect(retired?.deletedAt).not.toBeNull();
    expect(retired?.metadata?.bookOrbitSyncRemoved).toBe(true);
    expect(retired?.metadata?.bookOrbitMergedHash).toBe(fileHash);
    expect(retired?.metadata?.bookOrbitSource).toBeUndefined();
    expect(retired?.metadata?.bookOrbitHasAudio).toBeUndefined();
    expect(retired?.metadata?.bookOrbitCoverVersion).toBeUndefined();
  });

  it('merges BookOrbit stub without bookOrbitFileHash via dupBookOrbitRow when metaHash matches', async () => {
    const appService = new TestAppService();
    const realHash = 'real-hash-dup-1';
    const stubHash = 'stub-hash-dup-1';
    mockPartialMD5.mockResolvedValue(realHash);
    mockOpen.mockResolvedValue({
      format: 'EPUB',
      book: {
        metadata: { title: 'Duplicate Row', author: 'Author', language: 'en' },
        sections: [],
        getCover: async () => null,
        destroy: vi.fn(),
      },
    });

    const localExisting: Book = {
      hash: realHash,
      metaHash: 'shared-meta-1',
      format: 'EPUB',
      title: 'Duplicate Row',
      author: 'Author',
      createdAt: 100,
      updatedAt: 100,
      deletedAt: null,
      metadata: { title: 'Duplicate Row', author: 'Author', language: 'en' },
    };
    const dupStub: Book = {
      hash: stubHash,
      metaHash: 'shared-meta-1',
      format: 'EPUB',
      title: 'Duplicate Row',
      author: 'Author',
      createdAt: 90,
      updatedAt: 90,
      deletedAt: null,
      metadata: {
        title: 'Duplicate Row',
        author: 'Author',
        language: 'en',
        bookOrbitSource: 'bookorbit-ebook://77/88',
        bookOrbitHasAudio: true,
        bookOrbitCoverVersion: 'v3',
      },
    };
    const books: Book[] = [localExisting, dupStub];
    const file = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], 'dup.epub', {
      type: 'application/epub+zip',
    });
    const imported = await appService.importBook(file, books, { saveBook: true });
    expect(imported?.hash).toBe(realHash);
    expect(imported?.metadata?.bookOrbitSource).toBe('bookorbit-ebook://77/88');
    expect(imported?.metadata?.bookOrbitHasAudio).toBe(true);
    expect(imported?.metadata?.bookOrbitCoverVersion).toBe('v3');
    expect(imported?.metadata?.bookOrbitFileHash).toBe(realHash);
    expect(dupStub.deletedAt).not.toBeNull();
    expect(dupStub.metadata?.bookOrbitSyncRemoved).toBe(true);
    expect(dupStub.metadata?.bookOrbitMergedHash).toBe(realHash);
    expect(dupStub.metadata?.bookOrbitSource).toBeUndefined();
    expect(dupStub.metadata?.bookOrbitHasAudio).toBeUndefined();
    expect(dupStub.metadata?.bookOrbitCoverVersion).toBeUndefined();
  });

  it('preserves BookOrbit metadata fields during refreshBookMetadata', async () => {
    const appService = new TestAppService();
    mockOpen.mockResolvedValue({
      format: 'EPUB',
      book: {
        metadata: { title: 'Updated Title', author: 'New Author', language: 'en' },
        sections: [],
        getCover: async () => null,
        destroy: vi.fn(),
      },
    });

    const book: Book = {
      hash: 'bo-refresh-1',
      format: 'EPUB',
      title: 'Old Title',
      author: 'Old Author',
      createdAt: 100,
      updatedAt: 100,
      deletedAt: null,
      metadata: {
        title: 'Old Title',
        author: 'Old Author',
        language: 'en',
        bookOrbitSource: 'bookorbit-ebook://10/20',
        bookOrbitHasAudio: true,
        bookOrbitCoverVersion: 'v2',
        bookOrbitFileHash: 'bo-file-1',
        bookOrbitSyncRemoved: true,
        bookOrbitMergedHash: 'bo-merged-1',
      },
    };
    appService.seedFile(`${book.hash}/Old Title.epub`, new Uint8Array([0x50, 0x4b, 0x03, 0x04]));
    vi.spyOn(appService, 'resolveNativeBookFilePath').mockResolvedValue(null);

    await refreshBookMetadata(appService.getFs(), book);
    expect(book.metadata?.title).toBe('Updated Title');
    expect(book.metadata?.bookOrbitSource).toBe('bookorbit-ebook://10/20');
    expect(book.metadata?.bookOrbitHasAudio).toBe(true);
    expect(book.metadata?.bookOrbitCoverVersion).toBe('v2');
    expect(book.metadata?.bookOrbitFileHash).toBe('bo-file-1');
    expect(book.metadata?.bookOrbitSyncRemoved).toBe(true);
    expect(book.metadata?.bookOrbitMergedHash).toBe('bo-merged-1');
  });

  it('re-keys lookupIndex and cleans up stale meta/stable buckets on BookOrbit stub merge', async () => {
    const appService = new TestAppService();
    const fileHash = 'rekey-file-hash-1';
    const stubHash = 'rekey-stub-hash-1';
    mockPartialMD5.mockResolvedValue(fileHash);
    mockOpen.mockResolvedValue({
      format: 'EPUB',
      book: {
        metadata: { title: 'Rekey Book', author: 'Author', language: 'en' },
        sections: [],
        getCover: async () => null,
        destroy: vi.fn(),
      },
    });

    const stub: Book = {
      hash: stubHash,
      metaHash: 'old-meta-hash',
      format: 'EPUB',
      title: 'Rekey Book',
      author: 'Author',
      createdAt: 100,
      updatedAt: 100,
      deletedAt: null,
      metadata: {
        title: 'Rekey Book',
        author: 'Author',
        language: 'en',
        bookOrbitSource: 'bookorbit-ebook://99/100',
        bookOrbitFileHash: fileHash,
      },
    };
    const books = [stub];
    const byMetaKey = new Map<string, Book[]>([['old-meta-hash:EPUB', [stub]]]);
    const lookupIndex = {
      byHash: new Map<string, Book>([[stubHash, stub]]),
      byMetaKey,
      byStableKey: new Map<string, Book[]>(),
      byFilePath: new Map<string, Book>(),
    };
    const file = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], 'rekey.epub', {
      type: 'application/epub+zip',
    });
    const imported = await appService.importBook(file, books, {
      saveBook: true,
      lookupIndex,
    });
    expect(imported?.hash).toBe(fileHash);
    expect(lookupIndex.byHash.get(stubHash)?.deletedAt).toBeTypeOf('number');
    expect(lookupIndex.byHash.get(fileHash)).toBe(imported);
    expect(lookupIndex.byMetaKey.get('old-meta-hash:EPUB')).toEqual([]);
  });
});
