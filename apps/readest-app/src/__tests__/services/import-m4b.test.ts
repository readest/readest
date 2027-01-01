// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockOpen = vi.hoisted(() => vi.fn());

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

import type { Book } from '@/types/book';
import { BaseAppService } from '@/services/appService';
import { SUPPORTED_BOOK_EXTS } from '@/services/constants';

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

describe('importing an M4B into the library (#9153)', () => {
  let service: TestAppService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new TestAppService();
    const fs = service.getFs();
    fs.exists.mockResolvedValue(false);
    fs.createDir.mockResolvedValue(undefined);
    fs.writeFile.mockResolvedValue(undefined);
    fs.readFile.mockResolvedValue('{}');
  });

  it('is offered by the import pickers', () => {
    expect(SUPPORTED_BOOK_EXTS).toContain('m4b');
  });

  it('stores the file as an M4B audiobook named from its tags', async () => {
    const bytes = await readFile(
      new URL('../fixtures/data/audiobook/chapters-nero.m4b', import.meta.url),
    );
    const file = new File([new Uint8Array(bytes)], 'chapters-nero.m4b', { type: 'audio/mp4' });

    const book = await service.importBook(file, []);

    expect(book?.format).toBe('M4B');
    expect(book?.title).toBe("Baby's Songbook - chapter parsing excerpt");
    expect(book?.author).toBe('Walter Crane');
    // The library card shows the length before the book is ever played.
    expect(book?.duration).toBeCloseTo(10, 1);
    expect(mockOpen).not.toHaveBeenCalled();
    const written = service.getFs().writeFile.mock.calls.map(([path]) => path);
    expect(written).toContain(`${book?.hash}/Baby's Songbook - chapter parsing excerpt.m4b`);
  });

  it('reads an M4B’s details, metadata and cover from its file', async () => {
    const bytes = await readFile(
      new URL('../fixtures/data/audiobook/chapters-nero.m4b', import.meta.url),
    );
    const file = new File([new Uint8Array(bytes)], 'Songbook.m4b');
    const fs = service.getFs();
    fs.exists.mockResolvedValue(true);
    fs.openFile.mockResolvedValue(file);
    const book = {
      hash: 'm4b-hash',
      format: 'M4B',
      title: 'Songbook',
      author: '',
      metadata: { title: 'Old', author: '', language: '' },
      createdAt: 0,
      updatedAt: 0,
    } as Book;

    expect((await service.fetchBookDetails(book)).author).toBe('Walter Crane');
    expect(await service.refreshBookMetadata(book)).toBe(true);
    expect(book.metadata?.author).toBe('Walter Crane');
    // The fixture has no embedded picture: no cover, rather than an error.
    expect(await service.extractBookCover(book)).toBeNull();
    expect(mockOpen).not.toHaveBeenCalled();
  });

  it('updates the length when a replacement file is imported', async () => {
    const bytes = await readFile(
      new URL('../fixtures/data/audiobook/chapters-nero.m4b', import.meta.url),
    );
    const make = () => new File([new Uint8Array(bytes)], 'Songbook.m4b');
    const first = await service.importBook(make(), []);
    // The same file name and tags as a book whose recording was another length.
    const books = [{ ...first!, hash: 'previous-recording', duration: 99 }];

    const book = await service.importBook(make(), books);

    expect(book?.duration).toBeCloseTo(10, 1);
  });

  // The parts of one audiobook often share their album and artist tags.
  it('keeps two recordings with the same tags as two books', async () => {
    const read = (name: string) =>
      readFile(new URL(`../fixtures/data/audiobook/${name}`, import.meta.url));
    const books: Book[] = [];
    const part1 = await service.importBook(
      new File([new Uint8Array(await read('chapters-nero.m4b'))], 'Part 1.m4b'),
      books,
    );
    books.push(part1!);

    const part2 = await service.importBook(
      new File([new Uint8Array(await read('chapters-leading.m4b'))], 'Part 2.m4b'),
      books,
    );

    expect(part2?.hash).not.toBe(part1?.hash);
    expect(books.map((book) => book.hash)).toContain(part1?.hash);
    expect(service.getFs().removeDir).not.toHaveBeenCalled();
  });
});

// #10219: a single MP3 or M4A is an audiobook too, stored as it came.
describe('importing an MP3 or M4A into the library', () => {
  let service: TestAppService;
  const fixture = (name: string) =>
    readFile(new URL(`../fixtures/data/audiobook/${name}`, import.meta.url));

  beforeEach(() => {
    vi.clearAllMocks();
    service = new TestAppService();
    service.getFs().exists.mockResolvedValue(false);
    service.getFs().readFile.mockResolvedValue('{}');
  });

  it('names an untagged MP3 after its file', async () => {
    const bytes = await fixture('silence-untagged.mp3');
    const file = new File([new Uint8Array(bytes)], 'My Audiobook.mp3', { type: 'audio/mpeg' });

    const book = await service.importBook(file, []).catch(() => null);

    expect(book?.format).toBe('MP3');
    expect(book?.title).toBe('My Audiobook');
    expect(book?.duration).toBeCloseTo(10, 0);
    expect(mockOpen).not.toHaveBeenCalled();
    const written = service.getFs().writeFile.mock.calls.map(([path]) => path);
    expect(written).toContain(`${book?.hash}/My Audiobook.mp3`);
  });

  it('stores an M4A under its own format, named from its tags', async () => {
    const bytes = await fixture('chapters-nero.m4b');
    const file = new File([new Uint8Array(bytes)], 'songbook.m4a', { type: 'audio/mp4' });

    const book = await service.importBook(file, []).catch(() => null);

    expect(book?.format).toBe('M4A');
    expect(book?.title).toBe("Baby's Songbook - chapter parsing excerpt");
    expect(book?.duration).toBeCloseTo(10, 1);
    const written = service.getFs().writeFile.mock.calls.map(([path]) => path);
    expect(written).toContain(`${book?.hash}/Baby's Songbook - chapter parsing excerpt.m4a`);
  });

  it('keeps two M4A recordings with the same tags as two books', async () => {
    const books: Book[] = [];
    const part1 = await service.importBook(
      new File([new Uint8Array(await fixture('chapters-nero.m4b'))], 'Part 1.m4a'),
      books,
    );
    books.push(part1!);

    const part2 = await service.importBook(
      new File([new Uint8Array(await fixture('chapters-leading.m4b'))], 'Part 2.m4a'),
      books,
    );

    expect(part2?.metaHash).not.toBe(part1?.metaHash);
  });
});
