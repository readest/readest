// @vitest-environment node
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { deleteBook, uploadBook, downloadBook } from '@/services/cloudService';
import { Book, BookFormat } from '@/types/book';
import { downloadFile } from '@/libs/storage';
import { rename } from '@tauri-apps/plugin-fs';
import { fullMD5, partialMD5 } from '@/utils/md5';
import { AppService, BaseDir, FileSystem } from '@/types/system';
import { useABSServerStore } from '@/store/absServerStore';
import { makeAbsFilePath } from '@/utils/audiobook';

// Mock external dependencies
vi.mock('@/utils/book', () => ({
  getDir: vi.fn((book: Book) => book.hash),
  getLocalBookFilename: vi.fn((book: Book) => `${book.hash}/${book.title}.epub`),
  getRemoteBookFilename: vi.fn((book: Book) => `${book.hash}/${book.hash}.epub`),
  getCoverFilename: vi.fn((book: Book) => `${book.hash}/cover.png`),
}));

vi.mock('@tauri-apps/plugin-fs', () => ({ rename: vi.fn().mockResolvedValue(undefined) }));

vi.mock('@/libs/storage', () => ({
  downloadFile: vi.fn().mockResolvedValue(undefined),
  uploadFile: vi.fn().mockResolvedValue('https://example.com/file'),
  deleteFile: vi.fn(),
  createProgressHandler: vi.fn().mockReturnValue(vi.fn()),
  batchGetDownloadUrls: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/utils/file', () => ({
  ClosableFile: class {},
  RemoteFile: class {
    async open() {
      return new File(['content'], 'test.epub');
    }
  },
}));

function createMockBook(overrides: Partial<Book> = {}): Book {
  return {
    hash: 'abc123',
    format: 'EPUB' as BookFormat,
    title: 'Test Book',
    author: 'Author',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    deletedAt: null,
    uploadedAt: null,
    downloadedAt: Date.now(),
    coverDownloadedAt: Date.now(),
    ...overrides,
  };
}

function createMockFs(): FileSystem {
  return {
    resolvePath: vi
      .fn()
      .mockReturnValue({ baseDir: 0, basePrefix: async () => '', fp: 'test', base: 'Books' }),
    getURL: vi.fn().mockReturnValue('url'),
    getBlobURL: vi.fn().mockResolvedValue('blob:url'),
    getImageURL: vi.fn().mockResolvedValue('image:url'),
    openFile: vi.fn().mockResolvedValue(new File(['content'], 'test.epub')),
    copyFile: vi.fn().mockResolvedValue(undefined),
    readFile: vi.fn().mockResolvedValue('content'),
    writeFile: vi.fn().mockResolvedValue(undefined),
    removeFile: vi.fn().mockResolvedValue(undefined),
    readDir: vi.fn().mockResolvedValue([]),
    createDir: vi.fn().mockResolvedValue(undefined),
    removeDir: vi.fn().mockResolvedValue(undefined),
    exists: vi.fn().mockResolvedValue(true),
    stats: vi.fn().mockResolvedValue({
      isFile: true,
      isDirectory: false,
      size: 100,
      mtime: null,
      atime: null,
      birthtime: null,
    }),
    getPrefix: vi.fn().mockResolvedValue('Readest/Books'),
  };
}

describe('cloudService', () => {
  let mockFs: FileSystem;

  beforeEach(() => {
    vi.clearAllMocks();
    mockFs = createMockFs();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('rejects a corrupt byte outside the sampled book fingerprint', async () => {
    const original = new Uint8Array(4096);
    const corrupt = original.slice();
    corrupt[2700] = 1;
    const goodFile = new File([original], 'book.epub');
    const corruptFile = new File([corrupt], 'book.epub');
    const hash = await partialMD5(goodFile);
    expect(await partialMD5(corruptFile)).toBe(hash);
    const book = createMockBook({ hash, downloadedAt: null });
    vi.mocked(mockFs.exists).mockImplementation(async (path) => !path.endsWith('.epub'));
    vi.mocked(mockFs.openFile).mockResolvedValue(corruptFile);
    vi.mocked(downloadFile).mockResolvedValue({
      etag: `"${await fullMD5(goodFile)}"`,
      'x-amz-server-side-encryption': 'AES256',
    });

    await expect(downloadBook({} as AppService, mockFs, 'Readest/Books', book)).rejects.toThrow(
      /integrity/i,
    );
    expect(book.downloadedAt).toBeNull();
    expect(mockFs.copyFile).not.toHaveBeenCalled();
  });

  test('publishes a verified download and cleans up its staging file', async () => {
    const file = new File(['verified bytes'], 'book.epub');
    const hash = await partialMD5(file);
    const book = createMockBook({ hash, downloadedAt: null });
    vi.mocked(mockFs.exists).mockImplementation(async (path) => !path.endsWith('.epub'));
    vi.mocked(mockFs.openFile).mockResolvedValue(file);
    vi.mocked(downloadFile).mockResolvedValueOnce({
      'content-length': '1',
      'content-range': `bytes 0-0/${file.size}`,
    });

    await downloadBook({} as AppService, mockFs, 'Readest/Books', book);

    const stage = vi.mocked(mockFs.openFile).mock.calls[0]?.[0];
    expect(mockFs.copyFile).toHaveBeenCalledWith(stage, 'Books', `${hash}/Test Book.epub`, 'Books');
    expect(mockFs.removeFile).toHaveBeenCalledWith(stage, 'Books');
    expect(book.downloadedAt).toEqual(expect.any(Number));
  });

  test('publishes verified native bytes by renaming over the old book', async () => {
    const file = new File(['book bytes'], 'book.epub');
    const hash = await partialMD5(file);
    const book = createMockBook({ hash, downloadedAt: 123 });
    vi.mocked(mockFs.openFile).mockResolvedValue(file);
    vi.mocked(downloadFile)
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({
        'content-length': '1',
        'content-range': `bytes 0-0/${file.size}`,
      });

    await downloadBook(
      { appPlatform: 'tauri' } as AppService,
      mockFs,
      'Readest/Books',
      book,
      false,
      true,
    );

    const stage = vi.mocked(mockFs.openFile).mock.calls[0]?.[0];
    expect(rename).toHaveBeenCalledWith(
      `Readest/Books/${stage}`,
      `Readest/Books/${hash}/Test Book.epub`,
    );
    expect(mockFs.copyFile).not.toHaveBeenCalled();
    expect(book.downloadedAt).not.toBe(123);
  });

  describe('deleteBook', () => {
    describe('local delete action', () => {
      test('removes the local book file', async () => {
        const book = createMockBook();
        await deleteBook(mockFs, book, 'local');

        expect(mockFs.exists).toHaveBeenCalledWith(`${book.hash}/${book.title}.epub`, 'Books');
        expect(mockFs.removeFile).toHaveBeenCalledWith(`${book.hash}/${book.title}.epub`, 'Books');
      });

      test('sets downloadedAt to null', async () => {
        const book = createMockBook({ downloadedAt: 12345 });
        await deleteBook(mockFs, book, 'local');

        expect(book.downloadedAt).toBeNull();
      });

      test('does not set deletedAt for local-only delete', async () => {
        const book = createMockBook({ deletedAt: null });
        await deleteBook(mockFs, book, 'local');

        // local action does not modify deletedAt
        expect(book.deletedAt).toBeNull();
      });

      test('skips removal when file does not exist', async () => {
        vi.mocked(mockFs.exists).mockResolvedValue(false);
        const book = createMockBook();
        await deleteBook(mockFs, book, 'local');

        expect(mockFs.removeFile).not.toHaveBeenCalled();
      });

      test('removes an offline Audiobookshelf download and its stamp (#6256)', async () => {
        const book = createMockBook({
          format: 'ABS',
          filePath: makeAbsFilePath('srv1', 'item1'),
          downloadedAt: null,
          absDownloadedAt: 12345,
        });
        await deleteBook(mockFs, book, 'local');

        expect(mockFs.removeDir).toHaveBeenCalledWith(`${book.hash}/abs-offline`, 'Books', true);
        expect(book.absDownloadedAt).toBeNull();
      });

      test('leaves the folders of other formats alone', async () => {
        await deleteBook(mockFs, createMockBook(), 'local');

        expect(mockFs.removeDir).not.toHaveBeenCalled();
      });

      test('only deletes book file, not cover (local action)', async () => {
        const book = createMockBook();
        await deleteBook(mockFs, book, 'local');

        // local action only deletes the book file
        expect(mockFs.removeFile).toHaveBeenCalledTimes(1);
        expect(mockFs.removeFile).toHaveBeenCalledWith(`${book.hash}/${book.title}.epub`, 'Books');
      });

      test('removes the managed copy when filePath is stale', async () => {
        const book = createMockBook({ filePath: '/Users/me/Library/missing.epub' });
        const managedPath = `${book.hash}/${book.title}.epub`;
        vi.mocked(mockFs.exists).mockImplementation(async (path, base) => {
          return base === 'Books' && path === managedPath;
        });

        await deleteBook(mockFs, book, 'local');

        expect(mockFs.removeFile).toHaveBeenCalledWith(managedPath, 'Books');
        expect(mockFs.removeFile).not.toHaveBeenCalledWith(
          '/Users/me/Library/missing.epub',
          'None',
        );
      });
    });

    describe('both delete action', () => {
      test('removes book file and cover', async () => {
        const book = createMockBook({ uploadedAt: 1000 });
        await deleteBook(mockFs, book, 'both');

        // 'both' deletes localBookFilename + coverFilename
        expect(mockFs.removeFile).toHaveBeenCalledWith(`${book.hash}/${book.title}.epub`, 'Books');
        expect(mockFs.removeFile).toHaveBeenCalledWith(`${book.hash}/cover.png`, 'Books');
      });

      test('sets deletedAt, clears downloadedAt and coverDownloadedAt', async () => {
        const book = createMockBook({
          uploadedAt: 1000,
          downloadedAt: 2000,
          coverDownloadedAt: 3000,
        });
        await deleteBook(mockFs, book, 'both');

        expect(book.deletedAt).toBeGreaterThan(0);
        expect(book.downloadedAt).toBeNull();
        expect(book.coverDownloadedAt).toBeNull();
      });

      test('clears uploadedAt when uploaded', async () => {
        const book = createMockBook({ uploadedAt: 1000 });
        await deleteBook(mockFs, book, 'both');

        expect(book.uploadedAt).toBeNull();
      });
    });

    // Purge is the "Cloud & Device" delete PLUS a full wipe of the
    // app-generated Books/<hash>/ directory (config.json reading progress/notes,
    // nav.json, cover.png) that the other deletes leave behind (issue #4615).
    // The local-file side lives here; the tombstone + queued cloud deletion are
    // owned by the page's handleBookDelete, exactly like the 'both'/'local'
    // split, so this branch must NOT touch deletedAt or the cloud.
    describe('purge delete action', () => {
      test('removes the entire Books/<hash>/ directory', async () => {
        const book = createMockBook();
        await deleteBook(mockFs, book, 'purge');

        expect(mockFs.removeDir).toHaveBeenCalledWith(book.hash, 'Books', true);
      });

      test('removes the per-book TTS audio cache (#tts-cache)', async () => {
        // The cache lives under Cache (backup- and sync-excluded), so the
        // Books/<hash>/ wipe cannot cover it; purge erases every trace.
        const book = createMockBook();
        await deleteBook(mockFs, book, 'purge');

        expect(mockFs.removeDir).toHaveBeenCalledWith(`tts-cache/${book.hash}`, 'Cache', true);
      });

      test('does not remove the managed book file individually (the dir wipe covers it)', async () => {
        const book = createMockBook();
        await deleteBook(mockFs, book, 'purge');

        // The whole directory is removed in one shot; no per-file removeFile.
        expect(mockFs.removeFile).not.toHaveBeenCalled();
      });

      test('clears downloadedAt but leaves deletedAt for the caller (mirrors local)', async () => {
        const book = createMockBook({ downloadedAt: 12345, deletedAt: null });
        await deleteBook(mockFs, book, 'purge');

        expect(book.downloadedAt).toBeNull();
        expect(book.deletedAt).toBeNull();
      });

      test('does not delete cloud files (the page queues the cloud deletion)', async () => {
        const { deleteFile: deleteCloudFile } = await import('@/libs/storage');
        const book = createMockBook({ uploadedAt: 1000 });
        await deleteBook(mockFs, book, 'purge');

        expect(deleteCloudFile).not.toHaveBeenCalled();
        // uploadedAt is left intact for the queued cloud-delete transfer to clear.
        expect(book.uploadedAt).toBe(1000);
      });

      test('wipes the sidecar dir but NEVER the in-place source file', async () => {
        const book = createMockBook({ filePath: '/Users/me/Library/sample.epub' });
        vi.mocked(mockFs.exists).mockImplementation(async (path, base) => {
          if (base === 'None' && path === book.filePath) return true;
          if (base === 'Books' && path === book.hash) return true;
          return false;
        });

        await deleteBook(mockFs, book, 'purge');

        // The user's original "read in place" file lives outside Books/<hash>/
        // and must be left untouched — deleting a book from Readest never
        // removes the user's source file.
        expect(mockFs.removeFile).not.toHaveBeenCalledWith('/Users/me/Library/sample.epub', 'None');
        // ...but the app-generated metadata sidecar directory is still wiped.
        expect(mockFs.removeDir).toHaveBeenCalledWith(book.hash, 'Books', true);
      });

      test('does not throw when the directory does not exist', async () => {
        vi.mocked(mockFs.exists).mockResolvedValue(false);
        const book = createMockBook({ downloadedAt: 12345 });

        await deleteBook(mockFs, book, 'purge');

        expect(mockFs.removeDir).not.toHaveBeenCalled();
        expect(book.downloadedAt).toBeNull();
      });
    });

    describe('cloud delete action', () => {
      test('does not delete local files', async () => {
        const book = createMockBook({ uploadedAt: 1000 });
        await deleteBook(mockFs, book, 'cloud');

        expect(mockFs.removeFile).not.toHaveBeenCalled();
      });

      test('clears uploadedAt when previously uploaded', async () => {
        const book = createMockBook({ uploadedAt: 1000 });
        await deleteBook(mockFs, book, 'cloud');

        expect(book.uploadedAt).toBeNull();
      });

      test('skips cloud delete when not uploaded', async () => {
        const { deleteFile: deleteCloudFile } = await import('@/libs/storage');
        const book = createMockBook({ uploadedAt: null });
        await deleteBook(mockFs, book, 'cloud');

        expect(deleteCloudFile).not.toHaveBeenCalled();
      });

      test('calls deleteFile for remote book and cover', async () => {
        const { deleteFile: deleteCloudFile } = await import('@/libs/storage');
        const book = createMockBook({ uploadedAt: 1000 });
        await deleteBook(mockFs, book, 'cloud');

        expect(deleteCloudFile).toHaveBeenCalledTimes(2);
      });

      test('does not throw when cloud delete fails', async () => {
        const { deleteFile: deleteCloudFile } = await import('@/libs/storage');
        vi.mocked(deleteCloudFile).mockImplementation(() => {
          throw new Error('network error');
        });
        const book = createMockBook({ uploadedAt: 1000 });

        // Should not throw
        await deleteBook(mockFs, book, 'cloud');
        expect(book.uploadedAt).toBeNull();
      });
    });

    // In-place imports ("Read books in place") keep their content at a
    // user-controlled location (book.filePath, base 'None') OUTSIDE Readest's
    // Books/<hash>/ dir — Readest never copied it. Deleting such a book from
    // Readest must NEVER remove that source file; only the app-generated
    // sidecars (cover.png, config.json, ...) under Books/<hash>/ are ours to
    // delete. The cloud upload path is shared, so cross-device sync can still
    // pull the book back. (Regression: in-place delete used to wipe the
    // user's originals.)
    describe('in-place (book.filePath set)', () => {
      const mockInPlaceExists = (book: Book, coverExists = true) => {
        vi.mocked(mockFs.exists).mockImplementation(async (path, base) => {
          if (base === 'None' && path === book.filePath) return true;
          if (base === 'Books' && path === `${book.hash}/cover.png`) return coverExists;
          return false;
        });
      };

      test('local action does NOT remove the user-controlled source file', async () => {
        const book = createMockBook({ filePath: '/Users/me/Library/sample.epub' });
        mockInPlaceExists(book);
        await deleteBook(mockFs, book, 'local');

        // The external source (base 'None', absolute path) is the user's own
        // file and must survive a Readest-side delete.
        expect(mockFs.removeFile).not.toHaveBeenCalledWith('/Users/me/Library/sample.epub', 'None');
      });

      test('local action removes no files at all (nothing managed to delete)', async () => {
        const book = createMockBook({ filePath: '/Users/me/Library/sample.epub' });
        mockInPlaceExists(book);
        await deleteBook(mockFs, book, 'local');

        // There is no managed Books/<hash>/<title>.epub copy for an in-place
        // book, and the external source is off-limits, so nothing is removed.
        expect(mockFs.removeFile).not.toHaveBeenCalled();
      });

      test('local action still clears downloadedAt', async () => {
        const book = createMockBook({
          filePath: '/Users/me/Library/sample.epub',
          downloadedAt: 12345,
        });
        mockInPlaceExists(book);
        await deleteBook(mockFs, book, 'local');
        expect(book.downloadedAt).toBeNull();
      });

      test('local action does not throw when the source file is missing', async () => {
        vi.mocked(mockFs.exists).mockResolvedValue(false);
        const book = createMockBook({
          filePath: '/Users/me/Library/sample.epub',
          downloadedAt: 12345,
        });
        await deleteBook(mockFs, book, 'local');

        expect(mockFs.removeFile).not.toHaveBeenCalled();
        expect(book.downloadedAt).toBeNull();
      });

      test('both action removes the cover sidecar but NEVER the source file', async () => {
        const book = createMockBook({
          filePath: '/Users/me/Library/sample.epub',
          uploadedAt: null,
        });
        mockInPlaceExists(book);
        await deleteBook(mockFs, book, 'both');

        // Cover sidecar under Books/<hash>/ is app-generated → removable:
        expect(mockFs.removeFile).toHaveBeenCalledWith(`${book.hash}/cover.png`, 'Books');
        // The user's source file is NEVER removed:
        expect(mockFs.removeFile).not.toHaveBeenCalledWith('/Users/me/Library/sample.epub', 'None');
        // And there is no managed copy to poke at for an in-place book.
        expect(mockFs.removeFile).not.toHaveBeenCalledWith(
          `${book.hash}/${book.title}.epub`,
          'Books',
        );
      });

      test('both action still flips deletedAt/downloadedAt/coverDownloadedAt', async () => {
        const book = createMockBook({
          filePath: '/Users/me/Library/sample.epub',
          downloadedAt: 2000,
          coverDownloadedAt: 3000,
        });
        mockInPlaceExists(book);
        await deleteBook(mockFs, book, 'both');

        expect(book.deletedAt).toBeGreaterThan(0);
        expect(book.downloadedAt).toBeNull();
        expect(book.coverDownloadedAt).toBeNull();
      });
    });
  });

  describe('uploadBook', () => {
    test('materializes an ABS ebook before uploading it', async () => {
      const server = useABSServerStore.getState().addServer({
        name: 'ABS',
        url: 'https://abs.example.test',
        accessToken: 'token',
      });
      const book = createMockBook({
        format: 'ABS' as BookFormat,
        filePath: makeAbsFilePath(server.id, 'item-1'),
        metadata: { title: 'Test Book', author: 'Author', language: 'en', absMediaType: 'ebook' },
      });
      vi.mocked(mockFs.exists).mockImplementation(async (path, base) => {
        return base === 'Books' && path === `${book.hash}/cover.png`;
      });
      const resolveFilePath = vi.fn(async (path: string, base: BaseDir) => `${base}:${path}`);

      await uploadBook(mockFs, resolveFilePath, book);

      expect(mockFs.openFile).toHaveBeenNthCalledWith(
        1,
        'https://abs.example.test/api/items/item-1/ebook?token=token',
        'None',
      );
    });

    test('clears stale file-sync deletion authorization when reviving a book', async () => {
      const book = createMockBook({
        deletedAt: 100,
        fileSyncDeletionRequestedAt: 100,
      });
      const resolveFilePath = vi.fn(async (path: string, base: BaseDir) => `${base}:${path}`);

      await uploadBook(mockFs, resolveFilePath, book);

      expect(book.deletedAt).toBeNull();
      expect(book.fileSyncDeletionRequestedAt).toBeNull();
    });

    test('uses an existing managed copy before a stale filePath', async () => {
      const book = createMockBook({ filePath: '/Users/me/Library/missing.epub' });
      const managedPath = `${book.hash}/${book.title}.epub`;
      const coverPath = `${book.hash}/cover.png`;
      vi.mocked(mockFs.exists).mockImplementation(async (path, base) => {
        return base === 'Books' && path === managedPath;
      });
      const resolveFilePath = vi.fn(async (path: string, base: BaseDir) => `${base}:${path}`);

      await uploadBook(mockFs, resolveFilePath, book);

      expect(mockFs.exists).toHaveBeenCalledWith(managedPath, 'Books');
      expect(mockFs.exists).not.toHaveBeenCalledWith('/Users/me/Library/missing.epub', 'None');
      expect(mockFs.openFile).toHaveBeenCalledWith(
        managedPath,
        'Books',
        expect.stringContaining(`${book.hash}/${book.hash}.epub`),
      );
      expect(mockFs.openFile).not.toHaveBeenCalledWith(
        '/Users/me/Library/missing.epub',
        'None',
        expect.any(String),
      );
      expect(mockFs.exists).toHaveBeenCalledWith(coverPath, 'Books');
    });

    test('does not mark a book uploaded when only the cover exists', async () => {
      const book = createMockBook({ uploadedAt: null, downloadedAt: null });
      const managedPath = `${book.hash}/${book.title}.epub`;
      const coverPath = `${book.hash}/cover.png`;
      vi.mocked(mockFs.exists).mockImplementation(async (path, base) => {
        return base === 'Books' && path === coverPath;
      });
      const resolveFilePath = vi.fn(async (path: string, base: BaseDir) => `${base}:${path}`);

      await expect(uploadBook(mockFs, resolveFilePath, book)).rejects.toThrow(
        'Book file not uploaded',
      );

      const { uploadFile } = await import('@/libs/storage');
      expect(uploadFile).not.toHaveBeenCalled();
      expect(book.uploadedAt).toBeNull();
      expect(mockFs.exists).toHaveBeenCalledWith(managedPath, 'Books');
    });
  });
});
