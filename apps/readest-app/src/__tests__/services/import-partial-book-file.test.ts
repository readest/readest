// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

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
import type { Book } from '@/types/book';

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

// A 500 MB book picked from Android's Internal storage was stream-copied into
// Books/ for about 7 minutes. Killing the app partway left a short file at the
// book's path, and the next import of the same book skipped the write because
// a file existed there: it reported success on a book that can't open (#8307).
describe('importBook with a book file already at its path', () => {
  const PICKED_URI = 'content://com.android.externalstorage.documents/document/primary%3AHP1.epub';
  let service: TestAppService;
  let picked: File;

  const bookFileWrites = () =>
    service
      .getFs()
      .writeFile.mock.calls.filter(
        ([path, base, content]) =>
          base === 'Books' && String(path).endsWith('.epub') && content === picked,
      );

  beforeEach(() => {
    vi.clearAllMocks();
    service = new TestAppService();
    service.osPlatform = 'android';
    const fs = service.getFs();
    picked = new File(['0123456789'.repeat(10)], 'HP1.epub', { type: 'application/epub+zip' });
    fs.openFile.mockResolvedValue(picked);
    // Only the book file itself is on disk: no cover or config yet.
    fs.exists.mockImplementation(async (path: string) => path.endsWith('.epub'));
    fs.createDir.mockResolvedValue(undefined);
    fs.writeFile.mockResolvedValue(undefined);
    fs.readFile.mockResolvedValue('{}');
    mockPartialMD5.mockResolvedValue('hash-8307');
    mockOpen.mockResolvedValue({
      book: {
        metadata: { title: 'HP1', author: 'Author', language: 'en' },
        getCover: vi.fn().mockResolvedValue(null),
      },
      format: 'EPUB',
    });
  });

  it('writes the book again when the file on disk is shorter than the source', async () => {
    service.getFs().stats.mockResolvedValue({ size: 40 });

    const book = await service.importBook(PICKED_URI, []);

    expect(book).not.toBeNull();
    expect(bookFileWrites()).toHaveLength(1);
  });

  it('keeps a book file that already has the source size', async () => {
    service.getFs().stats.mockResolvedValue({ size: picked.size });

    const book = await service.importBook(PICKED_URI, []);

    expect(book).not.toBeNull();
    expect(bookFileWrites()).toHaveLength(0);
  });

  // A shorter file with the same partial hash is a different edition of the
  // book (#5895 keeps the stored one), and the stream writer doesn't truncate,
  // so writing over the longer file would leave its tail behind.
  it('keeps a stored book file that is longer than the source', async () => {
    service.getFs().stats.mockResolvedValue({ size: picked.size + 60 });

    await service.importBook(PICKED_URI, []);

    expect(bookFileWrites()).toHaveLength(0);
  });

  it('uploads the book again after rewriting a short file under its row', async () => {
    service.getFs().stats.mockResolvedValue({ size: 40 });
    const row: Book = {
      hash: 'hash-8307',
      format: 'EPUB',
      title: 'HP1',
      sourceTitle: 'HP1',
      author: 'Author',
      createdAt: 1,
      updatedAt: 1,
      downloadedAt: 1,
      uploadedAt: 2,
      deletedAt: null,
    };

    const book = await service.importBook(PICKED_URI, [row]);

    expect(bookFileWrites()).toHaveLength(1);
    // The short file may have reached the cloud already.
    expect(book?.uploadedAt).toBeNull();
  });

  // The folder-import pool runs imports of identical bytes at once (#5601). The
  // second EPUB waits for the first. A PDF counts as another book when its file
  // name differs, so it doesn't wait and finds the first one's copy partway.
  it.each([
    ['EPUB', 'epub'],
    ['PDF', 'pdf'],
  ])('leaves a book file that another import is still writing (%s)', async (format, ext) => {
    const fs = service.getFs();
    const isBookFile = (path: string) => path.endsWith(`.${ext}`);
    const content = '0123456789'.repeat(10);
    let copiedSize = 0;
    let finishCopy = () => {};
    let copyStarted = () => {};
    const started = new Promise<void>((resolve) => (copyStarted = resolve));
    const copied = new Promise<void>((resolve) => (finishCopy = resolve));
    mockOpen.mockImplementation(async () => ({
      book: {
        metadata: { title: 'HP1', author: 'Author', language: 'en' },
        getCover: vi.fn().mockResolvedValue(null),
      },
      format,
    }));
    fs.openFile
      .mockResolvedValueOnce(new File([content], `HP1.${ext}`))
      .mockResolvedValueOnce(new File([content], `Harry Potter.${ext}`));
    fs.exists.mockImplementation(async (path: string) => isBookFile(path) && copiedSize > 0);
    fs.stats.mockImplementation(async () => ({ size: copiedSize }));
    fs.writeFile.mockImplementation(async (path: string) => {
      if (!isBookFile(path)) return;
      copiedSize = 40;
      copyStarted();
      await copied;
      copiedSize = content.length;
    });

    const first = service.importBook(PICKED_URI, []);
    await started;
    const second = service.importBook(PICKED_URI, []);
    await vi.waitFor(() => expect(mockOpen).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    finishCopy();
    await Promise.all([first, second]);

    expect(fs.writeFile.mock.calls.filter(([path]) => isBookFile(String(path)))).toHaveLength(1);
  });
});
