// @vitest-environment node
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { BaseDir, FileSystem, ResolvedPath } from '@/types/system';
import { DatabaseOpts, DatabaseService } from '@/types/database';
import { migrate, SchemaType } from '@/services/database/migrate';

// Mock all service dependencies
vi.mock('@/services/settingsService', () => ({
  getDefaultViewSettings: vi.fn().mockReturnValue({ theme: 'light' }),
  loadSettings: vi.fn().mockResolvedValue({
    localBooksDir: 'books-dir',
    migrationVersion: 99999999,
  }),
  saveSettings: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/utils/settingsSync', () => ({ broadcastGlobalSettings: vi.fn() }));

vi.mock('@/services/libraryService', () => ({
  loadLibraryBooks: vi.fn().mockResolvedValue([{ title: 'Book1' }]),
  saveLibraryBooks: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/services/bookService', () => ({
  getCoverImageUrl: vi.fn().mockReturnValue('cover-url'),
  getCoverImageBlobUrl: vi.fn().mockResolvedValue('blob:cover'),
  getCachedImageUrl: vi.fn().mockResolvedValue('cached:url'),
  generateCoverImageUrl: vi.fn().mockResolvedValue('generated:url'),
  updateCoverImage: vi.fn().mockResolvedValue(undefined),
  importBook: vi.fn().mockResolvedValue(null),
  exportBook: vi.fn().mockResolvedValue(true),
  refreshBookMetadata: vi.fn().mockResolvedValue(true),
  isBookAvailable: vi.fn().mockResolvedValue(true),
  getBookFileSize: vi.fn().mockResolvedValue(1024),
  loadBookContent: vi.fn().mockResolvedValue({ html: '<p>test</p>' }),
  loadBookConfig: vi.fn().mockResolvedValue({ updatedAt: 0 }),
  fetchBookDetails: vi.fn().mockResolvedValue({ title: 'Test' }),
  saveBookConfig: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/services/cloudService', () => ({
  deleteBook: vi.fn().mockResolvedValue(undefined),
  uploadFileToCloud: vi.fn().mockResolvedValue('url'),
  uploadBook: vi.fn().mockResolvedValue(undefined),
  downloadCloudFile: vi.fn().mockResolvedValue(undefined),
  downloadBookCovers: vi.fn().mockResolvedValue(undefined),
  downloadBook: vi.fn().mockResolvedValue(undefined),
  downloadReplicaFileFromCloud: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/services/tts/providers/bookCacheStore', () => ({
  clearBookTTSDownloads: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/services/tts/TTSSessionManager', () => ({
  ttsSessionManager: {
    stopBook: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('@/store/bookDataStore', () => ({
  broadcastBookPurge: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/services/xray/xrayService', () => ({
  purgeBookXRay: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/services/reedy/db/ReedyDb', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/reedy/db/ReedyDb')>()),
  deleteReedyBookData: vi.fn().mockResolvedValue(undefined),
}));

// One chunk per section: the real chunker needs a DOM this node test doesn't have.
vi.mock('@/services/reedy/retrieval/CfiChunker', () => ({
  chunkSection: (_doc: Document, sectionIndex: number, title: string, bookHash: string) => [
    {
      id: '',
      bookHash,
      sectionIndex,
      chapterTitle: title,
      startCfi: '',
      endCfi: '',
      positionIndex: 0,
      text: `Section ${sectionIndex}`,
      tokenCount: 2,
    },
  ],
}));

vi.mock('@/services/ai/storage/aiStore', () => ({
  aiStore: {
    clearBook: vi.fn().mockResolvedValue(undefined),
    clearBookConversations: vi.fn().mockResolvedValue(undefined),
  },
}));

const mockClearAIChatBook = vi.fn();
vi.mock('@/store/aiChatStore', () => ({
  useAIChatStore: {
    getState: vi.fn(() => ({
      clearBook: mockClearAIChatBook,
    })),
  },
}));

vi.mock('@/services/fontService', () => ({
  importFont: vi.fn().mockResolvedValue({ name: 'Font', path: '/f' }),
  deleteFont: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/services/imageService', () => ({
  importImage: vi.fn().mockResolvedValue({ id: 'img', url: '/img' }),
  deleteImage: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/services/dictionaries/dictionaryService', () => ({
  importDictionaries: vi.fn(),
  deleteDictionary: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/services/dictionaries/plugins/import', () => ({
  importPluginDictionaries: vi.fn(),
}));

vi.mock('@/services/dictionaries/registry', () => ({
  evictProvider: vi.fn(),
}));

vi.mock('@/services/dictionaries/plugins/controlService', () => ({
  getDictionaryPluginControlStore: vi.fn(),
}));

vi.mock('@/utils/book', () => ({
  getLibraryFilename: vi.fn().mockReturnValue('library.json'),
  getLibraryBackupFilename: vi.fn().mockReturnValue('library_backup.json'),
}));

vi.mock('@/utils/misc', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    getOSPlatform: vi.fn().mockReturnValue('macos'),
  };
});

// Keep the real isStoragePermissionError; only stub the interactive request.
vi.mock('@/utils/permission', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    requestStoragePermission: vi.fn(),
  };
});

import { BaseAppService } from '@/services/appService';
import * as Settings from '@/services/settingsService';
import { broadcastGlobalSettings } from '@/utils/settingsSync';
import * as BookSvc from '@/services/bookService';
import * as CloudSvc from '@/services/cloudService';
import * as LibrarySvc from '@/services/libraryService';
import * as DictSvc from '@/services/dictionaries/dictionaryService';
import * as PluginImport from '@/services/dictionaries/plugins/import';
import type { ImportedDictionary } from '@/services/dictionaries/types';
import { evictProvider } from '@/services/dictionaries/registry';
import { getDictionaryPluginControlStore } from '@/services/dictionaries/plugins/controlService';
import { ttsDownloadManager } from '@/services/tts/ttsDownloadManager';
import { clearBookTTSDownloads } from '@/services/tts/providers/bookCacheStore';
import { ttsSessionManager } from '@/services/tts/TTSSessionManager';
import { broadcastBookPurge } from '@/store/bookDataStore';
import { discardDeletedDownload, getPurgeCount } from '@/services/deletedDownload';
import { purgeBookXRay } from '@/services/xray/xrayService';
import { deleteReedyBookData, ReedyDb } from '@/services/reedy/db/ReedyDb';
import { BookIndexer } from '@/services/reedy/retrieval/BookIndexer';
import { NodeDatabaseService } from '@/services/database/nodeDatabaseService';
import { getMigrations } from '@/services/database/migrations';
import type { BookDoc } from '@/libs/document';
import { RSVPController } from '@/services/rsvp';
import type { FoliateView } from '@/types/view';
import { aiStore } from '@/services/ai/storage/aiStore';
import { requestStoragePermission } from '@/utils/permission';

// Concrete test implementation of BaseAppService
class TestAppService extends BaseAppService {
  fs: FileSystem;

  constructor(fs: FileSystem) {
    super();
    this.fs = fs;
  }

  resolvePath(fp: string, base: BaseDir): ResolvedPath {
    return this.fs.resolvePath(fp, base);
  }

  async init() {
    await this.loadSettings();
  }

  async setCustomRootDir(_dir: string) {}

  async selectDirectory(): Promise<string> {
    return '/test/dir';
  }

  async selectFiles(): Promise<string[]> {
    return ['/test/file.epub'];
  }

  async saveFile(): Promise<boolean> {
    return true;
  }

  async saveImageToGallery(): Promise<boolean> {
    return true;
  }

  async ask(): Promise<boolean> {
    return true;
  }

  async openDatabase(
    _schema: SchemaType,
    _path: string,
    _base: BaseDir,
    _opts?: DatabaseOpts,
  ): Promise<DatabaseService> {
    return {} as DatabaseService;
  }
}

function createMockFs(): FileSystem {
  return {
    resolvePath: vi.fn().mockReturnValue({
      baseDir: 0,
      basePrefix: async () => '/base',
      fp: 'path',
      base: 'Books' as BaseDir,
    }),
    getURL: vi.fn().mockReturnValue('url'),
    getBlobURL: vi.fn().mockResolvedValue('blob:url'),
    getImageURL: vi.fn().mockResolvedValue('image:url'),
    openFile: vi.fn().mockResolvedValue(new File(['content'], 'test.epub')),
    copyFile: vi.fn().mockResolvedValue(undefined),
    readFile: vi.fn().mockResolvedValue('content'),
    writeFile: vi.fn().mockResolvedValue(undefined),
    removeFile: vi.fn().mockResolvedValue(undefined),
    readDir: vi.fn().mockResolvedValue([{ path: 'a.txt', size: 10 }]),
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
    getPrefix: vi.fn().mockResolvedValue('/base/books'),
  };
}

describe('BaseAppService', () => {
  let service: TestAppService;
  let mockFs: FileSystem;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(ttsDownloadManager, 'removeBook').mockResolvedValue();
    mockFs = createMockFs();
    service = new TestAppService(mockFs);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('default properties', () => {
    test('has correct default platform flags', () => {
      expect(service.appPlatform).toBe('tauri');
      expect(service.isMobile).toBe(false);
      expect(service.isMacOSApp).toBe(false);
      expect(service.isAndroidApp).toBe(false);
      expect(service.isIOSApp).toBe(false);
      expect(service.isDesktopApp).toBe(false);
      expect(service.hasTrafficLight).toBe(false);
      expect(service.hasWindow).toBe(false);
      expect(service.hasHaptics).toBe(false);
      expect(service.hasUpdater).toBe(false);
      expect(service.isEink).toBe(false);
      expect(service.localBooksDir).toBe('');
    });
  });

  describe('prepareBooksDir', () => {
    test('sets localBooksDir from fs.getPrefix', async () => {
      await service.prepareBooksDir();
      expect(mockFs.getPrefix).toHaveBeenCalledWith('Books');
      expect(service.localBooksDir).toBe('/base/books');
    });
  });

  describe('isRootDirUsable', () => {
    test('defaults to no unavailable root', () => {
      expect(service.unavailableRootDir).toBeNull();
    });

    test('reports usable without creating anything when the dir already exists', async () => {
      vi.mocked(mockFs.exists).mockResolvedValue(true);
      await expect(service.isRootDirUsable()).resolves.toBe(true);
      expect(mockFs.createDir).not.toHaveBeenCalled();
    });

    test('creates the books dir when missing and reports usable', async () => {
      vi.mocked(mockFs.exists).mockResolvedValue(false);
      await expect(service.isRootDirUsable()).resolves.toBe(true);
      expect(mockFs.createDir).toHaveBeenCalledWith('', 'Books', true);
    });

    // The macOS App Sandbox denies `file-write-create` for any path outside the
    // app container. A stale `customRootDir` therefore made the first library
    // read throw, and that rejection was never caught — the App Store build sat
    // on a blank window forever. Probing the root has to answer "no", not throw.
    test('reports unusable when the books dir cannot be created', async () => {
      vi.mocked(mockFs.exists).mockResolvedValue(false);
      vi.mocked(mockFs.createDir).mockRejectedValue(new Error('forbidden path'));
      await expect(service.isRootDirUsable()).resolves.toBe(false);
    });

    test('reports unusable when the root cannot even be probed', async () => {
      vi.mocked(mockFs.exists).mockRejectedValue(new Error('forbidden path'));
      await expect(service.isRootDirUsable()).resolves.toBe(false);
    });
  });

  describe('saveLibraryBooks storage permission (READEST-A)', () => {
    // clearAllMocks resets call history but not implementations, so restore the
    // shared saveLibraryBooks mock's default after these override it.
    afterEach(() => {
      vi.mocked(LibrarySvc.saveLibraryBooks).mockReset().mockResolvedValue(undefined);
      vi.mocked(requestStoragePermission).mockReset();
    });

    const permError = () =>
      new Error(
        'Failed to save library.json: failed to open file at path: ' +
          '/storage/emulated/0/Readest/Books/library.json.bak with error: ' +
          'Permission denied (os error 13)',
      );

    test('on Android, requests storage permission and retries once when granted', async () => {
      service.isAndroidApp = true;
      vi.mocked(LibrarySvc.saveLibraryBooks)
        .mockRejectedValueOnce(permError())
        .mockResolvedValueOnce(undefined);
      vi.mocked(requestStoragePermission).mockResolvedValue(true);

      await expect(service.saveLibraryBooks([])).resolves.toBeUndefined();
      expect(requestStoragePermission).toHaveBeenCalledTimes(1);
      expect(LibrarySvc.saveLibraryBooks).toHaveBeenCalledTimes(2);
    });

    test('on Android, does not crash when permission is denied', async () => {
      service.isAndroidApp = true;
      vi.mocked(LibrarySvc.saveLibraryBooks).mockRejectedValue(permError());
      vi.mocked(requestStoragePermission).mockResolvedValue(false);

      await expect(service.saveLibraryBooks([])).resolves.toBeUndefined();
      // No retry when the permission was declined.
      expect(LibrarySvc.saveLibraryBooks).toHaveBeenCalledTimes(1);
    });

    test('reports a denied Android save to callers that require persistence', async () => {
      service.isAndroidApp = true;
      const error = permError();
      vi.mocked(LibrarySvc.saveLibraryBooks).mockRejectedValue(error);
      vi.mocked(requestStoragePermission).mockResolvedValue(false);

      await expect(service.saveLibraryBooks([], { throwOnFailure: true })).rejects.toBe(error);
      expect(LibrarySvc.saveLibraryBooks).toHaveBeenCalledTimes(1);
      expect(requestStoragePermission).toHaveBeenCalledTimes(1);
    });

    test('reports later required saves without prompting again after permission was denied', async () => {
      service.isAndroidApp = true;
      const error = permError();
      vi.mocked(LibrarySvc.saveLibraryBooks).mockRejectedValue(error);
      vi.mocked(requestStoragePermission).mockResolvedValue(false);

      await expect(service.saveLibraryBooks([])).resolves.toBeUndefined();
      await expect(service.saveLibraryBooks([], { throwOnFailure: true })).rejects.toBe(error);
      expect(LibrarySvc.saveLibraryBooks).toHaveBeenCalledTimes(2);
      expect(requestStoragePermission).toHaveBeenCalledTimes(1);
    });

    test('propagates a retry failure after Android storage permission is granted', async () => {
      service.isAndroidApp = true;
      const retryError = new Error('disk full');
      vi.mocked(LibrarySvc.saveLibraryBooks)
        .mockRejectedValueOnce(permError())
        .mockRejectedValueOnce(retryError);
      vi.mocked(requestStoragePermission).mockResolvedValue(true);

      await expect(service.saveLibraryBooks([], { throwOnFailure: true })).rejects.toBe(retryError);
      expect(LibrarySvc.saveLibraryBooks).toHaveBeenCalledTimes(2);
      expect(requestStoragePermission).toHaveBeenCalledTimes(1);
    });

    test('only prompts once per session across repeated failing saves', async () => {
      service.isAndroidApp = true;
      vi.mocked(LibrarySvc.saveLibraryBooks).mockRejectedValue(permError());
      vi.mocked(requestStoragePermission).mockResolvedValue(false);

      await service.saveLibraryBooks([]);
      await service.saveLibraryBooks([]);
      expect(requestStoragePermission).toHaveBeenCalledTimes(1);
    });

    test('re-throws non-permission errors', async () => {
      service.isAndroidApp = true;
      vi.mocked(LibrarySvc.saveLibraryBooks).mockRejectedValue(new Error('disk full'));

      await expect(service.saveLibraryBooks([])).rejects.toThrow('disk full');
      expect(requestStoragePermission).not.toHaveBeenCalled();
    });

    test('does not intercept on non-Android platforms', async () => {
      service.isAndroidApp = false;
      vi.mocked(LibrarySvc.saveLibraryBooks).mockRejectedValue(permError());

      await expect(service.saveLibraryBooks([])).rejects.toThrow('Permission denied');
      expect(requestStoragePermission).not.toHaveBeenCalled();
    });
  });

  describe('file operations', () => {
    test('openFile delegates to fs', async () => {
      await service.openFile('test.epub', 'Books');
      expect(mockFs.openFile).toHaveBeenCalledWith('test.epub', 'Books');
    });

    test('copyFile delegates to fs', async () => {
      await service.copyFile('src.epub', 'None', 'dst.epub', 'Books');
      expect(mockFs.copyFile).toHaveBeenCalledWith('src.epub', 'None', 'dst.epub', 'Books');
    });

    test('readFile delegates to fs', async () => {
      const result = await service.readFile('test.txt', 'Data', 'text');
      expect(mockFs.readFile).toHaveBeenCalledWith('test.txt', 'Data', 'text');
      expect(result).toBe('content');
    });

    test('writeFile delegates to fs', async () => {
      await service.writeFile('test.txt', 'Data', 'hello', { atomic: true });
      expect(mockFs.writeFile).toHaveBeenCalledWith('test.txt', 'Data', 'hello', { atomic: true });
    });

    test('createDir delegates to fs', async () => {
      await service.createDir('newdir', 'Books');
      expect(mockFs.createDir).toHaveBeenCalledWith('newdir', 'Books', true);
    });

    test('createDir respects recursive parameter', async () => {
      await service.createDir('newdir', 'Books', false);
      expect(mockFs.createDir).toHaveBeenCalledWith('newdir', 'Books', false);
    });

    test('deleteFile delegates to fs.removeFile', async () => {
      await service.deleteFile('old.txt', 'Data');
      expect(mockFs.removeFile).toHaveBeenCalledWith('old.txt', 'Data');
    });

    test('deleteDir delegates to fs.removeDir', async () => {
      await service.deleteDir('olddir', 'Books');
      expect(mockFs.removeDir).toHaveBeenCalledWith('olddir', 'Books', true);
    });

    test('deleteDir respects recursive parameter', async () => {
      await service.deleteDir('olddir', 'Books', false);
      expect(mockFs.removeDir).toHaveBeenCalledWith('olddir', 'Books', false);
    });

    test('exists delegates to fs', async () => {
      const result = await service.exists('test.txt', 'Data');
      expect(mockFs.exists).toHaveBeenCalledWith('test.txt', 'Data');
      expect(result).toBe(true);
    });

    test('readDirectory delegates to fs.readDir', async () => {
      const result = await service.readDirectory('dir', 'Books');
      expect(mockFs.readDir).toHaveBeenCalledWith('dir', 'Books', undefined, undefined);
      expect(result).toEqual([{ path: 'a.txt', size: 10 }]);
    });

    test('readDirectory forwards the extensions filter and followLinks to fs.readDir', async () => {
      await service.readDirectory('dir', 'Books', ['epub', 'mobi'], true);
      expect(mockFs.readDir).toHaveBeenCalledWith('dir', 'Books', ['epub', 'mobi'], true);
    });

    test('getImageURL delegates to fs', async () => {
      const result = await service.getImageURL('/img.png');
      expect(mockFs.getImageURL).toHaveBeenCalledWith('/img.png');
      expect(result).toBe('image:url');
    });
  });

  describe('dictionary operations', () => {
    test('passes plugin imports and replacements into legacy duplicate detection', async () => {
      const oldPlugin = {
        id: 'old-plugin',
        kind: 'plugin',
        name: 'Old plugin',
        bundleDir: 'old-plugin-dir',
        files: { pluginSource: 'old.zip' },
        addedAt: 1,
      } as ImportedDictionary;
      const untouched = {
        id: 'untouched',
        kind: 'bgl',
        name: 'Untouched',
        bundleDir: 'untouched-dir',
        files: { bgl: 'untouched.bgl' },
        addedAt: 1,
      } as ImportedDictionary;
      const importedPlugin = {
        ...oldPlugin,
        id: 'imported-plugin',
        name: 'Imported plugin',
      };
      const replacementPlugin = {
        ...oldPlugin,
        id: 'replacement-plugin',
        name: 'Replacement plugin',
      };
      const unclaimed = [{ file: new File(['legacy'], 'legacy.bgl') }];
      const pluginImportResult = {
        imported: [importedPlugin],
        replacements: [{ oldIds: [oldPlugin.id], newDict: replacementPlugin }],
        unclaimed,
        failures: [{ name: 'broken.zip', message: 'Invalid Yomitan bank' }],
      };
      vi.mocked(PluginImport.importPluginDictionaries).mockResolvedValue(pluginImportResult);
      vi.mocked(DictSvc.importDictionaries).mockResolvedValue({
        imported: [],
        replacements: [],
        orphanFiles: [],
      });

      const result = await service.importDictionaries(unclaimed, [oldPlugin, untouched]);

      expect(DictSvc.importDictionaries).toHaveBeenCalledWith(mockFs, unclaimed, [
        untouched,
        importedPlugin,
        replacementPlugin,
      ]);
      expect(result).toMatchObject({ importErrors: pluginImportResult.failures });
    });

    test('returns committed plugin replacements when a legacy import fails', async () => {
      const oldPlugin = {
        id: 'old-plugin',
        kind: 'plugin',
        name: 'Old plugin',
        bundleDir: 'old-plugin-dir',
        files: { pluginSource: 'old.zip' },
        addedAt: 1,
      } as ImportedDictionary;
      const replacementPlugin = {
        ...oldPlugin,
        id: 'replacement-plugin',
        bundleDir: 'replacement-plugin-dir',
      };
      const legacyFile = { file: new File(['legacy'], 'legacy.bgl') };
      vi.mocked(PluginImport.importPluginDictionaries).mockResolvedValue({
        imported: [],
        replacements: [{ oldIds: [oldPlugin.id], newDict: replacementPlugin }],
        unclaimed: [legacyFile],
        failures: [],
      });
      vi.mocked(DictSvc.importDictionaries).mockRejectedValue(
        new Error('injected legacy write failure'),
      );

      await expect(service.importDictionaries([legacyFile], [oldPlugin])).resolves.toEqual({
        imported: [],
        replacements: [{ oldIds: [oldPlugin.id], newDict: replacementPlugin }],
        orphanFiles: [],
        importErrors: [{ name: 'legacy.bgl', message: 'injected legacy write failure' }],
      });
    });

    test('deletes the source of a plugin dictionary before its index, which waits for a build (#10007)', async () => {
      let buildEnded!: () => void;
      const removeDictionary = vi.fn(() => new Promise<void>((resolve) => (buildEnded = resolve)));
      vi.mocked(getDictionaryPluginControlStore).mockResolvedValue({
        removeDictionary,
      } as unknown as Awaited<ReturnType<typeof getDictionaryPluginControlStore>>);
      const dict = {
        id: 'plugin-dict',
        kind: 'plugin',
        name: 'Plugin dictionary',
        bundleDir: 'plugin-dir',
        files: { pluginSource: 'source.zip' },
        addedAt: 1,
      } as ImportedDictionary;

      let sourceDeleted!: () => void;
      vi.mocked(DictSvc.deleteDictionary).mockReturnValueOnce(
        new Promise((resolve) => (sourceDeleted = resolve)),
      );
      const deleting = service.deleteDictionary(dict);
      await vi.waitFor(() => expect(DictSvc.deleteDictionary).toHaveBeenCalledWith(mockFs, dict));
      expect(evictProvider).toHaveBeenCalledWith(dict.id);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(removeDictionary).not.toHaveBeenCalled();

      sourceDeleted();
      await vi.waitFor(() => expect(removeDictionary).toHaveBeenCalledWith(dict.id));
      buildEnded();
      await deleting;

      // The index goes even when the source can't be deleted.
      removeDictionary.mockClear().mockResolvedValue(undefined);
      vi.mocked(DictSvc.deleteDictionary).mockRejectedValueOnce(new Error('The file is in use'));
      await expect(service.deleteDictionary(dict)).rejects.toThrow('The file is in use');
      expect(removeDictionary).toHaveBeenCalledWith(dict.id);
    });
  });

  describe('resolveFilePath', () => {
    test('combines prefix with path', async () => {
      const result = await service.resolveFilePath('test.json', 'Data');
      expect(result).toBe('/base/books/test.json');
    });

    test('returns just prefix when path is empty', async () => {
      const result = await service.resolveFilePath('', 'Data');
      expect(result).toBe('/base/books');
    });

    // base 'None' carries a complete, absolute source path (in-place /
    // external books point `book.filePath` outside Books/<hash>/). Its prefix
    // is empty, so the path must be returned verbatim. Prepending a separator
    // produced `/C:\Users\...` on Windows (and `//Users/...` on POSIX), which
    // the native upload guard (transfer_file.rs `ensure_path_allowed`) rejects
    // as "path not in filesystem scope" — issue #4720.
    test('returns an absolute path unchanged when the prefix is empty (base None)', async () => {
      vi.mocked(mockFs.getPrefix).mockResolvedValue('');

      const windowsPath = "C:\\Users\\me\\Documents\\books\\Alice's Adventures.epub";
      expect(await service.resolveFilePath(windowsPath, 'None')).toBe(windowsPath);

      const posixPath = '/Users/me/Documents/books/Alice.epub';
      expect(await service.resolveFilePath(posixPath, 'None')).toBe(posixPath);
    });
  });

  describe('settings', () => {
    test('loadSettings delegates and updates localBooksDir', async () => {
      const settings = await service.loadSettings();
      expect(Settings.loadSettings).toHaveBeenCalled();
      expect(settings.localBooksDir).toBe('books-dir');
      expect(service.localBooksDir).toBe('books-dir');
    });

    test('saveSettings delegates to settingsService', async () => {
      const settings = { localBooksDir: 'dir' } as Parameters<typeof service.saveSettings>[0];
      await service.saveSettings(settings);
      expect(Settings.saveSettings).toHaveBeenCalledWith(mockFs, settings);
    });

    // Other windows re-read settings.json on this, so a window that loaded
    // earlier doesn't write its stale copy back over the save (#8532).
    test('saveSettings tells the other windows once the write is done', async () => {
      let finishWrite!: () => void;
      vi.mocked(Settings.saveSettings).mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finishWrite = resolve;
        }),
      );
      const settings = { localBooksDir: 'dir' } as Parameters<typeof service.saveSettings>[0];

      const saving = service.saveSettings(settings);
      await Promise.resolve();
      expect(broadcastGlobalSettings).not.toHaveBeenCalled();
      finishWrite();
      await saving;

      expect(broadcastGlobalSettings).toHaveBeenCalledWith(settings);
    });

    test('getDefaultViewSettings passes the desktop-app flag for spread defaults', () => {
      service.isDesktopApp = true;
      const result = service.getDefaultViewSettings();
      expect(Settings.getDefaultViewSettings).toHaveBeenCalledWith(
        expect.objectContaining({ isDesktopApp: true }),
      );
      expect(result).toEqual({ theme: 'light' });
    });
  });

  describe('cover image operations', () => {
    const mockBook = { hash: 'h1', title: 'Book' } as Parameters<
      typeof service.getCoverImageUrl
    >[0];

    test('getCoverImageUrl delegates', () => {
      const result = service.getCoverImageUrl(mockBook);
      expect(BookSvc.getCoverImageUrl).toHaveBeenCalled();
      expect(result).toBe('cover-url');
    });

    test('getCoverImageBlobUrl delegates', async () => {
      const result = await service.getCoverImageBlobUrl(mockBook);
      expect(BookSvc.getCoverImageBlobUrl).toHaveBeenCalled();
      expect(result).toBe('blob:cover');
    });

    test('getCachedImageUrl delegates', async () => {
      const result = await service.getCachedImageUrl('http://img.com/x.png');
      expect(BookSvc.getCachedImageUrl).toHaveBeenCalled();
      expect(result).toBe('cached:url');
    });

    test('generateCoverImageUrl delegates', async () => {
      const result = await service.generateCoverImageUrl(mockBook);
      expect(BookSvc.generateCoverImageUrl).toHaveBeenCalled();
      expect(result).toBe('generated:url');
    });
  });

  describe('library operations', () => {
    test('loadLibraryBooks delegates', async () => {
      const result = await service.loadLibraryBooks();
      expect(result).toEqual([{ title: 'Book1' }]);
    });

    test('a slow library save cannot overwrite a later addition', async () => {
      const { saveLibraryBooks } = await vi.importActual<typeof LibrarySvc>(
        '@/services/libraryService',
      );
      vi.mocked(LibrarySvc.saveLibraryBooks)
        .mockImplementationOnce(saveLibraryBooks)
        .mockImplementationOnce(saveLibraryBooks);
      const disk = new Map<string, string>();
      mockFs.readFile = async (path) => disk.get(path) ?? '[]';
      mockFs.writeFile = async (path, _, contents) => {
        if (contents === '[]') await new Promise<void>((resolve) => setImmediate(resolve));
        disk.set(path, String(contents));
      };
      const alice = {
        hash: 'c3fb0267501e739bcaba03de24d1d974',
        title: "Alice's Adventures in Wonderland",
      } as Parameters<TestAppService['deleteBook']>[0];

      await Promise.all([service.saveLibraryBooks([]), service.saveLibraryBooks([alice])]);

      expect(disk.get('library.json')).toBe(JSON.stringify([alice]));
      expect(disk.get('library.json.bak')).toBe(disk.get('library.json'));
    });
  });

  describe('deleteBook Speed Reading position', () => {
    test('drops the saved position only when the book is purged', async () => {
      const book = { hash: 'hash1', title: 'Book' } as Parameters<TestAppService['deleteBook']>[0];
      const positionOf = (key: string) =>
        new RSVPController({} as FoliateView, key).getStoredPosition();
      const stored = new Map<string, string>();
      vi.stubGlobal('localStorage', {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => stored.set(key, value),
        removeItem: (key: string) => stored.delete(key),
      });
      for (const hash of ['hash1', 'hash2']) {
        localStorage.setItem(`readest_rsvp_pos_${hash}`, '{"cfi":"c","wordText":"gate"}');
      }

      await service.deleteBook(book, 'local');
      expect(positionOf('hash1-view')).not.toBeNull();

      await service.deleteBook(book, 'purge');
      expect(positionOf('hash1-view')).toBeNull();
      expect(positionOf('hash2-view')).not.toBeNull();
      vi.unstubAllGlobals();
    });
  });

  describe('deleteBook X-Ray', () => {
    const book = { hash: 'book-hash', title: 'Book' } as Parameters<
      TestAppService['deleteBook']
    >[0];

    // It costs tokens to make again, so it stays with the book's progress and notes.
    test('drops the X-Ray only when the book is purged', async () => {
      await service.deleteBook(book, 'cloud');
      await service.deleteBook(book, 'local');
      expect(purgeBookXRay).not.toHaveBeenCalled();

      await service.deleteBook(book, 'purge');
      expect(purgeBookXRay).toHaveBeenCalledWith(service, 'book-hash');
    });

    test('purges the book though its X-Ray could not be dropped', async () => {
      vi.mocked(purgeBookXRay).mockRejectedValueOnce(new Error('database is locked'));
      await expect(service.deleteBook(book, 'purge')).resolves.toBeUndefined();
    });
  });

  test('deleteBook tells the other windows of a purge, once the folder is gone', async () => {
    const book = { hash: 'book-hash', title: 'Book' } as Parameters<
      TestAppService['deleteBook']
    >[0];
    service.hasWindow = true;
    await service.deleteBook(book, 'local');
    expect(broadcastBookPurge).not.toHaveBeenCalled();

    vi.mocked(CloudSvc.deleteBook).mockRejectedValueOnce(new Error('file in use'));
    await expect(service.deleteBook(book, 'purge')).rejects.toThrow('file in use');
    expect(broadcastBookPurge).not.toHaveBeenCalled();

    await service.deleteBook(book, 'purge');
    expect(broadcastBookPurge).toHaveBeenCalledWith('book-hash');
  });

  // A file mirror writes the cover and config.json after the book file.
  describe('a download that ends after its book was deleted (#9232)', () => {
    const before = { hash: 'late', title: 'Book' } as Parameters<TestAppService['deleteBook']>[0];
    const deleted = { ...before, deletedAt: 5 };

    test.each([
      ['purged', deleted],
      ['purged with the whole library', undefined],
    ])('leaves nothing of a book %s', async (_name, current) => {
      const purgesBefore = getPurgeCount('late');
      await service.deleteBook({ ...before }, 'purge');
      vi.mocked(CloudSvc.deleteBook).mockClear();

      expect(await discardDeletedDownload(service, before, current, purgesBefore)).toBe(true);
      expect(vi.mocked(CloudSvc.deleteBook).mock.calls.map((call) => call[2])).toEqual(['purge']);
    });

    test('keeps the notes of a book purged before it was downloaded again', async () => {
      await service.deleteBook({ ...before }, 'purge');
      vi.mocked(CloudSvc.deleteBook).mockClear();

      await discardDeletedDownload(service, before, deleted, getPurgeCount('late'));
      expect(vi.mocked(CloudSvc.deleteBook).mock.calls.map((call) => call[2])).toEqual(['local']);
    });
  });

  describe('deleteBook AI data', () => {
    const book = { hash: 'book-hash', title: 'Book' } as Parameters<
      TestAppService['deleteBook']
    >[0];

    // #8463: the index run kept embedding after the purge and left the purged
    // book's vectors in reedy.db.
    test('leaves no Reedy rows for a book purged while it was indexing', async () => {
      const db = await NodeDatabaseService.open(':memory:', { experimental: ['index_method'] });
      await migrate(db, getMigrations('reedy'));
      await new ReedyDb(db).ensureEmbeddingsTable(4);
      vi.spyOn(service, 'openDatabase').mockResolvedValue(db);
      const actual = await vi.importActual<typeof import('@/services/reedy/db/ReedyDb')>(
        '@/services/reedy/db/ReedyDb',
      );
      vi.mocked(deleteReedyBookData).mockImplementationOnce(actual.deleteReedyBookData);
      let answer!: () => void;
      const answered = new Promise<void>((resolve) => {
        answer = resolve;
      });
      const embed = vi.fn(async (texts: string[]) => {
        await answered;
        return texts.map(() => [1, 0, 0, 0]);
      });
      const indexingBook = { ...book, hash: 'indexing-book' };
      const bookDoc: BookDoc = {
        metadata: { title: 'T', author: 'A', language: 'en' },
        rendition: {},
        dir: 'ltr',
        sections: [0, 1].map((i) => ({
          id: `s${i}`,
          cfi: '',
          size: 1,
          linear: 'yes',
          createDocument: async () => ({}) as Document,
        })),
        splitTOCHref: () => [],
        getCover: async () => null,
      };
      const index = new BookIndexer(new ReedyDb(db))
        .indexBook(bookDoc, indexingBook.hash, { id: 'fake', dim: 4, batchSize: 1, embed })
        .catch(() => {});
      await vi.waitFor(() => expect(embed).toHaveBeenCalled());

      await service.deleteBook(indexingBook, 'purge');
      // Wherever the purge's Reedy cleanup has got to, the request comes back.
      await vi.mocked(deleteReedyBookData).mock.results[0]?.value;
      answer();
      await index;
      await vi.waitFor(() => expect(deleteReedyBookData).toHaveBeenCalled());
      await vi.mocked(deleteReedyBookData).mock.results[0]!.value;

      const rows = async (table: string) =>
        (
          await db.select<{ n: number }>(`SELECT count(*) AS n FROM ${table} WHERE book_hash = ?`, [
            indexingBook.hash,
          ])
        )[0]!.n;
      expect({
        chunks: await rows('reedy_book_chunks'),
        vectors: await rows('reedy_book_chunk_embeddings'),
        meta: await rows('reedy_book_meta'),
      }).toEqual({ chunks: 0, vectors: 0, meta: 0 });
      await db.close();
    });

    test('drains an aborted index before clearing a purged book', async () => {
      const { runBookIndex, checkBookIndexAbort } = await import('@/services/ai/bookIndexJobs');
      let release!: () => void;
      let activeSignal!: AbortSignal;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const index = runBookIndex(book.hash, async (signal) => {
        activeSignal = signal;
        await pending;
        checkBookIndexAbort(signal);
      }).catch((error: Error) => error.name);
      await Promise.resolve();
      const purge = service.deleteBook(book, 'purge');
      try {
        await vi.waitFor(() => expect(activeSignal.aborted).toBe(true));
        expect(aiStore.clearBook).not.toHaveBeenCalled();
      } finally {
        release();
        await purge;
      }
      expect(await index).toBe('AbortError');
      expect(aiStore.clearBook).toHaveBeenCalledWith(book.hash);
    });

    test('does not block purge on a Reedy write already waiting in the database queue', async () => {
      const { runBookIndex, checkBookIndexAbort } = await import('@/services/ai/bookIndexJobs');
      const isolatedBook = { ...book, hash: 'reedy-queued-book' };
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const index = runBookIndex(
        isolatedBook.hash,
        async (signal) => {
          await pending;
          checkBookIndexAbort(signal);
        },
        undefined,
        'reedy',
      ).catch((error: Error) => error.name);
      await Promise.resolve();
      try {
        const purge = service.deleteBook(isolatedBook, 'purge').then(() => 'finished');
        expect(
          await Promise.race([
            purge,
            new Promise((resolve) => setTimeout(() => resolve('blocked'), 1000)),
          ]),
        ).toBe('finished');
        expect(aiStore.clearBook).toHaveBeenCalledWith(isolatedBook.hash);
        expect(deleteReedyBookData).not.toHaveBeenCalledWith(service, isolatedBook.hash);
      } finally {
        release();
        expect(await index).toBe('AbortError');
        await vi.waitFor(() =>
          expect(deleteReedyBookData).toHaveBeenCalledWith(service, isolatedBook.hash),
        );
      }
    });

    test('drops Reedy and legacy AI data only when the book is purged', async () => {
      await service.deleteBook(book, 'cloud');
      await service.deleteBook(book, 'local');
      await service.deleteBook(book, 'both');
      expect(deleteReedyBookData).not.toHaveBeenCalled();
      expect(aiStore.clearBook).not.toHaveBeenCalled();
      expect(aiStore.clearBookConversations).not.toHaveBeenCalled();
      expect(mockClearAIChatBook).not.toHaveBeenCalled();

      await service.deleteBook(book, 'purge');
      await vi.waitFor(() =>
        expect(deleteReedyBookData).toHaveBeenCalledWith(service, 'book-hash'),
      );
      expect(aiStore.clearBook).toHaveBeenCalledWith('book-hash');
      expect(aiStore.clearBookConversations).toHaveBeenCalledWith('book-hash');
      expect(mockClearAIChatBook).toHaveBeenCalledWith('book-hash');
    });

    test('still clears legacy AI data if Reedy cleanup fails', async () => {
      vi.mocked(deleteReedyBookData).mockRejectedValueOnce(new Error('reedy.db unavailable'));
      await expect(service.deleteBook(book, 'purge')).resolves.toBeUndefined();
      expect(aiStore.clearBook).toHaveBeenCalledWith('book-hash');
      expect(aiStore.clearBookConversations).toHaveBeenCalledWith('book-hash');
      expect(mockClearAIChatBook).toHaveBeenCalledWith('book-hash');
    });

    test('still resolves and runs remaining AI and Reedy cleanup if legacy AI index cleanup fails', async () => {
      vi.mocked(aiStore.clearBook).mockRejectedValueOnce(new Error('indexedDB unavailable'));
      await expect(service.deleteBook(book, 'purge')).resolves.toBeUndefined();
      await vi.waitFor(() =>
        expect(deleteReedyBookData).toHaveBeenCalledWith(service, 'book-hash'),
      );
      expect(aiStore.clearBookConversations).toHaveBeenCalledWith('book-hash');
      expect(mockClearAIChatBook).toHaveBeenCalledWith('book-hash');
    });

    test('still clears in-memory AI chat state if legacy AI conversation cleanup fails', async () => {
      vi.mocked(aiStore.clearBookConversations).mockRejectedValueOnce(
        new Error('transaction aborted'),
      );
      await expect(service.deleteBook(book, 'purge')).resolves.toBeUndefined();
      expect(aiStore.clearBook).toHaveBeenCalledWith('book-hash');
      expect(mockClearAIChatBook).toHaveBeenCalledWith('book-hash');
    });

    test('finishes the purge while the Reedy cleanup still waits on reedy.db', async () => {
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      vi.mocked(deleteReedyBookData).mockReturnValueOnce(pending);
      const isolatedBook = { ...book, hash: 'reedy-cleanup-book' };
      const purge = service.deleteBook(isolatedBook, 'purge').then(() => 'finished');
      const timer = new Promise((resolve) => setTimeout(() => resolve('still waiting'), 1000));
      try {
        expect(await Promise.race([purge, timer])).toBe('finished');
        expect(aiStore.clearBookConversations).toHaveBeenCalledWith(isolatedBook.hash);
        await vi.waitFor(() =>
          expect(deleteReedyBookData).toHaveBeenCalledWith(service, isolatedBook.hash),
        );
      } finally {
        release();
        await purge;
      }
    });
  });

  describe('deleteBook TTS queue lifecycle', () => {
    const book = { hash: 'book-hash', title: 'Book' } as Parameters<
      TestAppService['deleteBook']
    >[0];

    test('clears queued downloads only when the local copy is deleted', async () => {
      await service.deleteBook(book, 'cloud');
      expect(ttsDownloadManager.removeBook).not.toHaveBeenCalled();
      expect(clearBookTTSDownloads).not.toHaveBeenCalled();

      await service.deleteBook(book, 'local');
      expect(ttsDownloadManager.removeBook).toHaveBeenCalledTimes(1);
      expect(ttsDownloadManager.removeBook).toHaveBeenCalledWith('book-hash');
      expect(clearBookTTSDownloads).toHaveBeenCalledWith(service, 'book-hash');
    });

    test('does not clear queued downloads when local deletion fails', async () => {
      vi.mocked(CloudSvc.deleteBook).mockRejectedValueOnce(new Error('disk failure'));

      await expect(service.deleteBook(book, 'local')).rejects.toThrow('disk failure');
      expect(ttsDownloadManager.removeBook).not.toHaveBeenCalled();
      expect(clearBookTTSDownloads).not.toHaveBeenCalled();
    });

    test('quiesces downloads and the live session before purging the cache directory', async () => {
      let finishDownloadCancellation: () => void = () => {};
      let finishSessionStop: () => void = () => {};
      vi.mocked(ttsDownloadManager.removeBook).mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finishDownloadCancellation = resolve;
        }),
      );
      vi.mocked(ttsSessionManager.stopBook).mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finishSessionStop = resolve;
        }),
      );

      const deletion = service.deleteBook(book, 'purge');

      await vi.waitFor(() => expect(ttsDownloadManager.removeBook).toHaveBeenCalled());
      expect(ttsDownloadManager.removeBook).toHaveBeenCalledWith('book-hash');
      expect(ttsSessionManager.stopBook).not.toHaveBeenCalled();
      expect(CloudSvc.deleteBook).not.toHaveBeenCalled();

      finishDownloadCancellation();
      await vi.waitFor(() => expect(ttsSessionManager.stopBook).toHaveBeenCalled());
      expect(ttsSessionManager.stopBook).toHaveBeenCalledWith('book-hash', 'deleted');
      expect(CloudSvc.deleteBook).not.toHaveBeenCalled();
      const open = vi.fn();
      await expect(ttsDownloadManager.openLibraryBook(book.hash, open)).rejects.toThrow();
      expect(open).not.toHaveBeenCalled();

      finishSessionStop();
      await deletion;
      expect(CloudSvc.deleteBook).toHaveBeenCalled();
    });

    test('waits for active download cancellation before clearing pinned audio', async () => {
      let finishCancellation: () => void = () => {};
      vi.mocked(ttsDownloadManager.removeBook).mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finishCancellation = resolve;
        }),
      );

      const deletion = service.deleteBook(book, 'local');
      await vi.waitFor(() => expect(ttsDownloadManager.removeBook).toHaveBeenCalled());
      expect(clearBookTTSDownloads).not.toHaveBeenCalled();

      finishCancellation();
      await deletion;
      expect(clearBookTTSDownloads).toHaveBeenCalledWith(service, 'book-hash');
    });
  });

  describe('runMigrations', () => {
    test('runs migration when version is lower', async () => {
      vi.mocked(mockFs.exists).mockResolvedValue(true);
      vi.mocked(mockFs.readFile).mockResolvedValue('library data');

      // Access protected method through init -> loadSettings -> runMigrations flow
      vi.mocked(Settings.loadSettings).mockResolvedValue({
        localBooksDir: 'dir',
        migrationVersion: 0,
      } as ReturnType<typeof Settings.loadSettings> extends Promise<infer T> ? T : never);

      // Create a service that calls runMigrations in init
      class MigratingService extends TestAppService {
        override async init() {
          await this.loadSettings();
          await this.runMigrations(0);
        }
      }

      const svc = new MigratingService(mockFs);
      await svc.init();

      // Migration should have checked for the old backup file
      expect(mockFs.exists).toHaveBeenCalledWith('library_backup.json', 'Books');
    });

    test('skips migration when version is current', async () => {
      class MigratingService extends TestAppService {
        override async init() {
          await this.runMigrations(99999999);
        }
      }

      const svc = new MigratingService(mockFs);
      await svc.init();

      // Should not have tried to read the backup file
      expect(mockFs.readFile).not.toHaveBeenCalledWith('library_backup.json', 'Books', 'text');
    });
  });

  // Issue #5675: the native downloader writes with `File::create`, which does
  // NOT create parent directories — a missing bundle dir surfaces as
  // "No such file or directory (os error 2)". The pull path only mints (and
  // mkdirs) a bundle dir for records it has never seen; a record whose
  // directory was lost afterwards, a transfer replayed from the persisted
  // queue, or a Retry All all reach the download with no directory. Book
  // downloads already guard this (cloudService.downloadBook), replica
  // downloads did not.
  describe('downloadReplicaFile', () => {
    test('creates the bundle directory before downloading', async () => {
      await service.downloadReplicaFile(
        'font',
        'c1',
        'Georgia.ttf',
        'v04c1uy/Georgia.ttf',
        'Fonts',
      );

      expect(mockFs.createDir).toHaveBeenCalledWith('v04c1uy', 'Fonts', true);
    });

    test('creates the directory before the download starts, not after', async () => {
      const CloudSvc = await import('@/services/cloudService');
      await service.downloadReplicaFile(
        'font',
        'c1',
        'Georgia.ttf',
        'v04c1uy/Georgia.ttf',
        'Fonts',
      );

      const mkdirOrder = (mockFs.createDir as ReturnType<typeof vi.fn>).mock
        .invocationCallOrder[0]!;
      const downloadOrder = (CloudSvc.downloadReplicaFileFromCloud as ReturnType<typeof vi.fn>).mock
        .invocationCallOrder[0]!;
      expect(mkdirOrder).toBeLessThan(downloadOrder);
    });

    test('nested bundle paths create the full parent chain', async () => {
      await service.downloadReplicaFile(
        'dictionary',
        'd1',
        'concise.css',
        'bundle-1/assets/concise.css',
        'Dictionaries',
      );

      expect(mockFs.createDir).toHaveBeenCalledWith('bundle-1/assets', 'Dictionaries', true);
    });

    test('a flat legacy path with no bundle dir does not create a directory', async () => {
      await service.downloadReplicaFile('font', 'c1', 'Georgia.ttf', 'Georgia.ttf', 'Fonts');

      expect(mockFs.createDir).not.toHaveBeenCalled();
    });

    test('still downloads to the resolved absolute destination', async () => {
      const CloudSvc = await import('@/services/cloudService');
      await service.downloadReplicaFile(
        'font',
        'c1',
        'Georgia.ttf',
        'v04c1uy/Georgia.ttf',
        'Fonts',
      );

      expect(CloudSvc.downloadReplicaFileFromCloud).toHaveBeenCalledWith(
        service,
        expect.objectContaining({
          kind: 'font',
          replicaId: 'c1',
          filename: 'Georgia.ttf',
          dst: expect.stringContaining('v04c1uy/Georgia.ttf'),
        }),
      );
    });
  });
});
