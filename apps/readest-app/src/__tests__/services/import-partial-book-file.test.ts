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
});
