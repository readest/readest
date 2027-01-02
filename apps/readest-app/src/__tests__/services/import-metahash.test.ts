import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Book, BookConfig, BookNote } from '@/types/book';
import type { SystemSettings } from '@/types/settings';
import type { BookMetadata } from '@/libs/document';
import {
  formatAuthors,
  formatTitle,
  getBookWithUpdatedMetadata,
  getMetadataHash,
} from '@/utils/book';
import { transformBookFromDB, transformBookToDB } from '@/utils/transform';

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
import { WebAppService } from '@/services/webAppService';
import { buildBookLookupIndex, refreshBookMetadata } from '@/services/bookService';
import { packInkNotes } from '@/services/handwriting/inkFile';
import { applyOPDSMetadata } from '@/services/opds/metadata';
import { markMetadataEdits } from '@/utils/metadataEdits';

// Concrete test subclass of BaseAppService with mocked fs
class TestAppService extends BaseAppService {
  protected fs = {
    openFile: vi.fn(),
    readFile: vi.fn(),
    writeFile: vi.fn(),
    copyFile: vi.fn(),
    removeFile: vi.fn(),
    readDir: vi.fn().mockResolvedValue([]),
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

function makeBook(overrides: Partial<Book> = {}): Book {
  return {
    hash: 'old-hash-123',
    format: 'EPUB' as Book['format'],
    title: 'Test Book',
    sourceTitle: 'Test Book',
    author: 'Test Author',
    createdAt: Date.now() - 10000,
    updatedAt: Date.now() - 10000,
    downloadedAt: Date.now() - 10000,
    deletedAt: null,
    ...overrides,
  };
}

const TEST_METADATA = {
  title: 'Test Book',
  author: 'Test Author',
  language: 'en',
  identifier: 'isbn-123',
};

function setupMockBookDoc(metadata: Record<string, unknown> = TEST_METADATA) {
  const bookDoc = {
    metadata,
    getCover: vi.fn().mockResolvedValue(null),
  };
  mockOpen.mockResolvedValue({ book: bookDoc, format: 'EPUB' });
}

describe('importBook metaHash deduplication', () => {
  let service: TestAppService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new TestAppService();
    const fs = service.getFs();
    fs.exists.mockResolvedValue(false);
    fs.createDir.mockResolvedValue(undefined);
    fs.writeFile.mockResolvedValue(undefined);
    fs.removeDir.mockResolvedValue(undefined);
    fs.readFile.mockResolvedValue('{}');
  });

  it('should detect metaHash match and override existing book with new hash', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);

    const existingBook = makeBook({ hash: 'old-hash-123', metaHash });
    const books: Book[] = [existingBook];

    mockPartialMD5.mockResolvedValue('new-hash-456');
    setupMockBookDoc();

    const mockFile = new File(['new content'], 'test.epub', { type: 'application/epub+zip' });
    const result = await service.importBook(mockFile, books);

    // Should return the existing book, not a new one
    expect(result).toBe(existingBook);
    // One live book plus the tombstone row left for the retired hash
    expect(books.filter((b) => !b.deletedAt)).toHaveLength(1);
    // Hash should be updated to new file's content hash
    expect(existingBook.hash).toBe('new-hash-456');
    // Metadata should be overridden
    expect(existingBook.metadata).toEqual(TEST_METADATA);
    // metaHash should be set
    expect(existingBook.metaHash).toBe(metaHash);
  });

  it('clears file-sync deletion authorization when re-importing the same hash', async () => {
    const existingBook = makeBook({
      deletedAt: 100,
      fileSyncDeletionRequestedAt: 100,
    });
    const books: Book[] = [existingBook];

    mockPartialMD5.mockResolvedValue(existingBook.hash);
    setupMockBookDoc();

    const result = await service.importBook(
      new File(['same content'], 'test.epub', { type: 'application/epub+zip' }),
      books,
    );

    expect(result).toBe(existingBook);
    expect(existingBook.deletedAt).toBeNull();
    expect(existingBook.fileSyncDeletionRequestedAt).toBeNull();
  });

  // Cross-device file-update convergence (issue #4544 §E): re-importing an
  // edited file re-keys the hash and clears uploadedAt so the new bytes get
  // re-uploaded; the old entry is soft-deleted. Peers then pull the deleted
  // old-hash row (remove old) + the uploaded new-hash row (download new).
  it('clears uploadedAt on a metaHash re-import so the new file re-uploads', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);
    const existingBook = makeBook({
      hash: 'old-hash-123',
      metaHash,
      uploadedAt: Date.now() - 5000,
    });
    const books: Book[] = [existingBook];

    mockPartialMD5.mockResolvedValue('new-hash-456');
    setupMockBookDoc();

    const mockFile = new File(['new content'], 'test.epub', { type: 'application/epub+zip' });
    const result = await service.importBook(mockFile, books);

    expect(result).toBe(existingBook);
    expect(existingBook.hash).toBe('new-hash-456');
    // uploadedAt cleared → book sync / manual upload re-pushes the new file.
    expect(existingBook.uploadedAt).toBeNull();
  });

  // The re-key retires the old hash's directory on this device. Without a
  // tombstone row, sync peers whose library still lists the old hash keep
  // re-adding it as a live card whose file no longer exists ("Book file not
  // found"), because nothing ever told them the hash was retired.
  it('leaves a deletedAt tombstone for the hash a metaHash re-key retires', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);
    const existingBook = makeBook({ hash: 'old-hash-123', metaHash });
    const books: Book[] = [existingBook];

    mockPartialMD5.mockResolvedValue('new-hash-456');
    setupMockBookDoc();

    await service.importBook(
      new File(['new content'], 'test.epub', { type: 'application/epub+zip' }),
      books,
    );

    expect(existingBook.hash).toBe('new-hash-456');
    const tombstones = books.filter((b) => b.hash === 'old-hash-123');
    expect(tombstones).toHaveLength(1);
    // A fresh stamp so the tombstone wins row-level LWW at sync peers.
    expect(tombstones[0]!.deletedAt).toBeTruthy();
    expect(tombstones[0]!.updatedAt).toBeGreaterThanOrEqual(tombstones[0]!.deletedAt!);
    expect(books.filter((b) => !b.deletedAt)).toHaveLength(1);
  });

  // A finished badge asserts about the retired file's content, and the
  // reader's automatic status never demotes (only unread→reading and
  // ≥100%→finished), so a finished book re-keyed to an updated build would
  // stay badged Finished forever. Park it unread the same way the manual
  // "Mark as Unread" does: a field-only flip — position, notes and progress
  // stay, so opening the new build resumes where the old one left off.
  it('parks a finished book as unread when an updated build re-keys it', async () => {
    const existingBook = makeBook({
      hash: 'old-hash-123',
      metaHash: getMetadataHash(TEST_METADATA),
      readingStatus: 'finished',
      readingStatusUpdatedAt: Date.now() - 60000,
      progress: [10, 10],
    });
    const books: Book[] = [existingBook];

    mockPartialMD5.mockResolvedValue('new-hash-456');
    setupMockBookDoc();
    const stampBefore = Date.now();

    await service.importBook(
      new File(['new content'], 'test.epub', { type: 'application/epub+zip' }),
      books,
    );

    expect(existingBook.hash).toBe('new-hash-456');
    expect(existingBook.readingStatus).toBe('unread');
    // Fresh field-LWW stamp, or a peer holding the retired status wins it back.
    expect(existingBook.readingStatusUpdatedAt).toBeGreaterThanOrEqual(stampBefore);
    expect(existingBook.progress).toEqual([10, 10]);
    // The tombstone keeps the pre-import status for the retired hash.
    const tombstone = books.find((b) => b.hash === 'old-hash-123');
    expect(tombstone?.readingStatus).toBe('finished');
  });

  // A peer may have stamped the finished status with a clock ahead of this
  // device. The flip must land strictly ahead of the retired stamp, or the
  // field-level sync merges (the file-sync side compares with a strict >)
  // restore finished on the next pull.
  it('keeps the unread stamp ahead of a future-dated finished status', async () => {
    const futureStamp = Date.now() + 3_600_000;
    const existingBook = makeBook({
      hash: 'old-hash-123',
      metaHash: getMetadataHash(TEST_METADATA),
      readingStatus: 'finished',
      readingStatusUpdatedAt: futureStamp,
    });
    const books: Book[] = [existingBook];

    mockPartialMD5.mockResolvedValue('new-hash-456');
    setupMockBookDoc();

    await service.importBook(
      new File(['new content'], 'test.epub', { type: 'application/epub+zip' }),
      books,
    );

    expect(existingBook.readingStatus).toBe('unread');
    expect(existingBook.readingStatusUpdatedAt!).toBeGreaterThan(futureStamp);
  });

  it('keeps the finished status when the same bytes are re-imported', async () => {
    const existingBook = makeBook({
      hash: 'old-hash-123',
      metaHash: getMetadataHash(TEST_METADATA),
      readingStatus: 'finished',
      readingStatusUpdatedAt: Date.now() - 60000,
    });
    const books: Book[] = [existingBook];

    mockPartialMD5.mockResolvedValue('old-hash-123');
    setupMockBookDoc();

    await service.importBook(
      new File(['same content'], 'test.epub', { type: 'application/epub+zip' }),
      books,
    );

    expect(existingBook.readingStatus).toBe('finished');
  });

  it('leaves reading and abandoned statuses alone across a re-key', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);
    const readingBook = makeBook({
      hash: 'hash-reading',
      metaHash,
      readingStatus: 'reading',
      progress: [50, 200],
    });
    const abandonedBook = makeBook({
      hash: 'hash-abandoned',
      metaHash,
      readingStatus: 'abandoned',
    });
    const books: Book[] = [readingBook, abandonedBook];

    mockPartialMD5.mockResolvedValue('new-hash-456');
    setupMockBookDoc();

    await service.importBook(
      new File(['new content'], 'test.epub', { type: 'application/epub+zip' }),
      books,
    );

    expect(readingBook.hash).toBe('new-hash-456');
    expect(readingBook.readingStatus).toBe('reading');
    expect(readingBook.progress).toEqual([50, 200]);
    // The duplicate is retired but its parked status is not rewritten.
    expect(abandonedBook.deletedAt).toBeTruthy();
    expect(abandonedBook.readingStatus).toBe('abandoned');
  });

  it('strands no tombstone when the import fails before the rollback point', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);
    const existingBook = makeBook({ hash: 'old-hash-123', metaHash });
    const books: Book[] = [existingBook];

    mockPartialMD5.mockResolvedValue('new-hash-456');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) =>
      ['old-hash-123/config.json', 'old-hash-123'].includes(path),
    );
    fs.readFile.mockResolvedValue(
      JSON.stringify({
        audiobook: {
          version: 1,
          files: [
            {
              id: 'audio-0',
              name: 'book.m4b',
              path: 'old-hash-123/audiobook/1-audio-0-book.m4b',
              duration: 100,
            },
          ],
          chapters: [],
          mappings: [],
          createdAt: 1,
        },
      }),
    );
    fs.copyFile.mockRejectedValue(new Error('audio copy failed'));

    await expect(
      service.importBook(
        new File(['new content'], 'test.epub', { type: 'application/epub+zip' }),
        books,
      ),
    ).rejects.toThrow('audio copy failed');

    expect(books).toHaveLength(1);
    expect(books[0]).toBe(existingBook);
    expect(existingBook.hash).toBe('old-hash-123');
    expect(existingBook.deletedAt).toBeNull();
  });

  // One book, last import wins: re-importing the retired file is just another
  // update. The tombstone is un-deleted and the newer row is merged into it and
  // retired, so the library still shows one card.
  it('re-importing the retired file makes it the book again and retires the newer row', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);
    const liveBook = makeBook({ hash: 'new-hash-456', metaHash });
    const tombstone = makeBook({
      hash: 'old-hash-123',
      metaHash,
      deletedAt: Date.now() - 5000,
    });
    const books: Book[] = [liveBook, tombstone];
    const lookupIndex = buildBookLookupIndex(books);

    mockPartialMD5.mockResolvedValue('old-hash-123');
    setupMockBookDoc();
    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) => path === 'new-hash-456');

    const result = await service.importBook(
      new File(['old content'], 'test.epub', { type: 'application/epub+zip' }),
      books,
      { lookupIndex },
    );

    expect(result).toBe(tombstone);
    expect(tombstone.deletedAt).toBeNull();
    expect(liveBook.deletedAt).toBeTruthy();
    // A fresh stamp so the retirement wins row-level LWW at sync peers.
    expect(liveBook.updatedAt).toBeGreaterThanOrEqual(liveBook.deletedAt!);
    expect(fs.removeDir).toHaveBeenCalledWith('new-hash-456', 'Books', true);
    expect(books.filter((b) => !b.deletedAt)).toHaveLength(1);
  });

  // library/page.tsx reuses one lookup index across an import batch, so the
  // tombstone appended on a re-key must also take over the retired hash in
  // byHash: an in-session re-import of the old file then takes the book back,
  // matching what a fresh session (index rebuilt from library.json) does.
  it('registers the tombstone in the lookup index so an in-session re-import takes the book back', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);
    const liveBook = makeBook({ hash: 'old-hash-123', metaHash });
    const books: Book[] = [liveBook];
    const lookupIndex = buildBookLookupIndex(books);

    // Import the updated build: re-keys the row and leaves a tombstone.
    mockPartialMD5.mockResolvedValue('new-hash-456');
    setupMockBookDoc();
    await service.importBook(
      new File(['new content'], 'test.epub', { type: 'application/epub+zip' }),
      books,
      { lookupIndex },
    );
    expect(liveBook.hash).toBe('new-hash-456');
    const tombstone = lookupIndex.byHash.get('old-hash-123');
    expect(tombstone?.deletedAt).toBeTruthy();

    // Re-import the retired build in the SAME session.
    mockPartialMD5.mockResolvedValue('old-hash-123');
    setupMockBookDoc();
    const result = await service.importBook(
      new File(['old content'], 'test.epub', { type: 'application/epub+zip' }),
      books,
      { lookupIndex },
    );

    expect(result).toBe(tombstone);
    expect(tombstone!.deletedAt).toBeNull();
    expect(liveBook.deletedAt).toBeTruthy();
    expect(books.filter((b) => !b.deletedAt)).toHaveLength(1);
  });

  // The restored row was deleted when the batch's index was built, so it is in
  // neither byMetaKey nor byStableKey. A third build in the same batch must
  // still find it and update it, not shelve a second card.
  it('a later build in the same batch updates the restored row', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);
    const liveBook = makeBook({ hash: 'new-hash-456', metaHash });
    const tombstone = makeBook({
      hash: 'old-hash-123',
      metaHash,
      deletedAt: Date.now() - 5000,
    });
    const books: Book[] = [liveBook, tombstone];
    const lookupIndex = buildBookLookupIndex(books);

    mockPartialMD5.mockResolvedValue('old-hash-123');
    setupMockBookDoc();
    await service.importBook(
      new File(['old content'], 'test.epub', { type: 'application/epub+zip' }),
      books,
      { lookupIndex },
    );

    mockPartialMD5.mockResolvedValue('newest-hash-789');
    setupMockBookDoc();
    const result = await service.importBook(
      new File(['newest content'], 'test.epub', { type: 'application/epub+zip' }),
      books,
      { lookupIndex },
    );

    expect(result).toBe(tombstone);
    expect(tombstone.hash).toBe('newest-hash-789');
    expect(books.filter((b) => !b.deletedAt)).toHaveLength(1);
  });

  // The migrated config carries the old hash's notes sync watermark, so notes
  // older than it would never be pushed under the new hash, and a peer whose
  // metaHash differs (a fresh uuid per build) would never see them.
  it('resets the notes sync watermark when the config moves to a new hash', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);
    const existingBook = makeBook({ hash: 'old-hash-123', metaHash });
    const books: Book[] = [existingBook];

    mockPartialMD5.mockResolvedValue('new-hash-456');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) => path === 'old-hash-123/config.json');
    fs.readFile.mockResolvedValue(JSON.stringify({ lastSyncedAtNotes: Date.now() }));

    await service.importBook(
      new File(['new content'], 'test.epub', { type: 'application/epub+zip' }),
      books,
    );

    const configWrite = fs.writeFile.mock.calls.find(
      (c: unknown[]) => c[0] === 'new-hash-456/config.json',
    );
    expect(JSON.parse(configWrite![2] as string).lastSyncedAtNotes).toBe(0);
  });

  it('should not match metaHash for deleted books', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);

    const deletedBook = makeBook({
      hash: 'old-hash-123',
      metaHash,
      deletedAt: Date.now(),
    });
    const books: Book[] = [deletedBook];

    mockPartialMD5.mockResolvedValue('new-hash-456');
    setupMockBookDoc();

    const mockFile = new File(['new content'], 'test.epub', { type: 'application/epub+zip' });
    const result = await service.importBook(mockFile, books);

    // Should create a new book since the existing one is deleted
    expect(result).not.toBe(deletedBook);
    expect(books.length).toBe(2);
  });

  it('should migrate config to new directory with updated bookHash and metaHash', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);
    const existingBook = makeBook({ hash: 'old-hash-123', metaHash });
    const books: Book[] = [existingBook];

    mockPartialMD5.mockResolvedValue('new-hash-456');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) => {
      if (path === 'old-hash-123/config.json') return true;
      if (path === 'old-hash-123') return true;
      return false;
    });
    fs.readFile.mockResolvedValue('{"readProgress":0.5}');

    const mockFile = new File(['new content'], 'test.epub', { type: 'application/epub+zip' });
    await service.importBook(mockFile, books);

    // Should have read config from old directory
    expect(fs.readFile).toHaveBeenCalledWith('old-hash-123/config.json', 'Books', 'text');
    // Should have written config to new directory with updated bookHash and metaHash
    const writeCalls = fs.writeFile.mock.calls;
    const configWrite = writeCalls.find((c: unknown[]) => c[0] === 'new-hash-456/config.json');
    expect(configWrite).toBeDefined();
    const writtenConfig = JSON.parse(configWrite![2] as string);
    expect(writtenConfig.bookHash).toBe('new-hash-456');
    expect(writtenConfig.metaHash).toBe(metaHash);
    expect(writtenConfig.readProgress).toBe(0.5);
    // Should have removed old directory
    expect(fs.removeDir).toHaveBeenCalledWith('old-hash-123', 'Books', true);
  });

  it('takes the drawings in the old directory along', async () => {
    const existingBook = makeBook({ metaHash: getMetadataHash(TEST_METADATA) });
    mockPartialMD5.mockResolvedValue('new-hash-456');
    setupMockBookDoc();
    const drawing = {
      id: 'ink-1',
      type: 'ink' as const,
      cfi: 'epubcfi(/6/8!/4/2)',
      note: '',
      ink: [{ id: 's', color: '#000', width: 0.004, points: [[0.1, 0.2]] as [number, number][] }],
      createdAt: 1,
      updatedAt: 1,
    };
    const files: Record<string, string> = {
      'old-hash-123/config.json': '{"booknotes":[]}',
      'old-hash-123/ink.json': packInkNotes([drawing]),
    };
    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) => path in files);
    fs.readFile.mockImplementation(async (path: string) => files[path]);

    const mockFile = new File(['new content'], 'test.epub', { type: 'application/epub+zip' });
    await service.importBook(mockFile, [existingBook]);

    const written = fs.writeFile.mock.calls.find(([path]) => path === 'new-hash-456/config.json');
    expect(JSON.parse(written![2] as string).booknotes).toEqual([drawing]);
  });

  describe.each([
    ['one copy', ['old-hash-123']],
    ['two copies', ['old-hash-123', 'dup-hash']],
  ])('drawings of %s the import retires', (_name, hashes) => {
    const drawing = (id: string) => ({
      id,
      type: 'ink' as const,
      cfi: 'epubcfi(/6/8!/4/2)',
      note: '',
      ink: [{ id: 's', color: '#000', width: 0.004, points: [[0.1, 0.2]] as [number, number][] }],
      createdAt: 1,
      updatedAt: 1,
    });
    const importOver = async (files: Record<string, string>) => {
      const metaHash = getMetadataHash(TEST_METADATA);
      mockPartialMD5.mockResolvedValue('new-hash-456');
      setupMockBookDoc();
      const fs = service.getFs();
      fs.exists.mockImplementation(async (path: string) => path in files || hashes.includes(path));
      fs.readFile.mockImplementation(async (path: string) => {
        if (files[path]) return files[path];
        throw new Error(`cannot read ${path}`);
      });
      const mockFile = new File(['new content'], 'test.epub', { type: 'application/epub+zip' });
      await service.importBook(
        mockFile,
        hashes.map((hash) => makeBook({ hash, metaHash })),
      );
      const written = fs.writeFile.mock.calls.find(([path]) => path === 'new-hash-456/config.json');
      const { booknotes = [] } = JSON.parse(written![2] as string) as {
        booknotes?: { id: string }[];
      };
      return {
        drawings: booknotes.map(({ id }) => id).sort(),
        removed: fs.removeDir.mock.calls.map(([path]) => path).sort(),
      };
    };

    it('come along without a config beside them', async () => {
      const files = Object.fromEntries(
        hashes.map((hash) => [`${hash}/ink.json`, packInkNotes([drawing(hash)])]),
      );
      const { drawings, removed } = await importOver(files);
      expect(drawings).toEqual([...hashes].sort());
      expect(removed).toEqual([...hashes].sort());
    });

    it('stop the import when reading them fails, which leaves it all as it was', async () => {
      const files = { 'old-hash-123/config.json': '{"booknotes":[]}', 'old-hash-123/ink.json': '' };
      await expect(importOver(files)).rejects.toThrow('cannot read old-hash-123/ink.json');
      const removed = service.getFs().removeDir.mock.calls.map(([path]) => path);
      expect(removed.filter((path) => hashes.includes(path))).toEqual([]);
    });

    it('stay on disk when they are cut short', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { removed } = await importOver({
        'old-hash-123/config.json': '{"booknotes":[]}',
        'old-hash-123/ink.json': '{"version":1,"notes":[{"id":"cut o',
      });
      expect(removed).toEqual(hashes.filter((hash) => hash !== 'old-hash-123'));
      warn.mockRestore();
    });
  });

  describe('the translations of the replaced version', () => {
    const file = '0123456789abcdef0123456789abcdef.json';
    const replace = async (existing = ['old-hash-123'], failList = false) => {
      setupMockBookDoc();
      mockPartialMD5.mockResolvedValue('new-hash-456');
      const fs = service.getFs();
      fs.exists.mockImplementation(async (path: string) => existing.includes(path));
      fs.readDir.mockImplementation(async (path: string) => {
        if (path !== 'old-hash-123/translations') return [];
        if (failList) throw new Error('Cannot list');
        return [{ path: file, size: 10 }];
      });
      const books = [makeBook({ metaHash: getMetadataHash(TEST_METADATA as BookMetadata) })];
      await service.importBook(new File(['new'], 'test.epub'), books);
      return fs;
    };
    const order = (mock: ReturnType<typeof vi.fn>, path: string) =>
      mock.mock.invocationCallOrder[mock.mock.calls.findIndex(([p]) => p === path)];

    it('come along before its folder goes', async () => {
      const fs = await replace();
      const from = `old-hash-123/translations/${file}`;
      expect(fs.copyFile).toHaveBeenCalledWith(
        from,
        'Books',
        `new-hash-456/translations/${file}`,
        'Books',
      );
      expect(order(fs.copyFile, from)).toBeLessThan(order(fs.removeDir, 'old-hash-123')!);
    });

    it('stay in its folder when they cannot be copied', async () => {
      service.getFs().copyFile.mockRejectedValue(new Error('Disk full'));
      const fs = await replace();
      expect(fs.removeDir).not.toHaveBeenCalledWith('old-hash-123', 'Books', true);
    });

    it('stay in its folder when it cannot be listed', async () => {
      const fs = await replace(['old-hash-123', 'old-hash-123/translations'], true);
      expect(fs.removeDir).not.toHaveBeenCalledWith('old-hash-123', 'Books', true);
    });

    // Listing a missing folder fails in the apps.
    it('do not keep the folder of a version that has none', async () => {
      const fs = await replace(['old-hash-123'], true);
      expect(fs.removeDir).toHaveBeenCalledWith('old-hash-123', 'Books', true);
    });
  });

  it('copies paired audiobook files and rewrites their paths before removing the old hash', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);
    const existingBook = makeBook({ hash: 'old-hash-123', metaHash });
    const books: Book[] = [existingBook];
    mockPartialMD5.mockResolvedValue('new-hash-456');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) =>
      ['old-hash-123/config.json', 'old-hash-123'].includes(path),
    );
    fs.readFile.mockResolvedValue(
      JSON.stringify({
        audiobook: {
          version: 1,
          files: [
            {
              id: 'audio-0',
              name: 'book.m4b',
              path: 'old-hash-123/audiobook/1-audio-0-book.m4b',
              duration: 100,
            },
          ],
          chapters: [],
          mappings: [],
          createdAt: 1,
        },
      }),
    );

    await service.importBook(
      new File(['new content'], 'test.epub', { type: 'application/epub+zip' }),
      books,
    );

    expect(fs.createDir).toHaveBeenCalledWith('new-hash-456/audiobook', 'Books', true);
    expect(fs.copyFile).toHaveBeenCalledWith(
      'old-hash-123/audiobook/1-audio-0-book.m4b',
      'Books',
      'new-hash-456/audiobook/1-audio-0-book.m4b',
      'Books',
    );
    const configWrite = fs.writeFile.mock.calls.find(
      (call: unknown[]) => call[0] === 'new-hash-456/config.json',
    );
    const writtenConfig = JSON.parse(configWrite![2] as string);
    expect(writtenConfig.audiobook.files[0].path).toBe('new-hash-456/audiobook/1-audio-0-book.m4b');
    expect(
      fs.writeFile.mock.invocationCallOrder[fs.writeFile.mock.calls.indexOf(configWrite!)],
    ).toBeLessThan(fs.removeDir.mock.invocationCallOrder[0]!);
  });

  it('carries a streamed pairing over unchanged, copying nothing', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);
    const existingBook = makeBook({ hash: 'old-hash-123', metaHash });
    const books: Book[] = [existingBook];
    mockPartialMD5.mockResolvedValue('new-hash-456');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) =>
      ['old-hash-123/config.json', 'old-hash-123'].includes(path),
    );
    fs.readFile.mockResolvedValue(
      JSON.stringify({
        audiobook: {
          version: 1,
          files: [{ id: 'abs', name: 'Book', path: 'abs://srv1/item1', duration: 100 }],
          chapters: [],
          mappings: [],
          createdAt: 1,
          source: { kind: 'audiobookshelf', serverId: 'srv1', itemId: 'item1', tracks: [] },
        },
      }),
    );

    await service.importBook(
      new File(['new content'], 'test.epub', { type: 'application/epub+zip' }),
      books,
    );

    expect(fs.createDir).not.toHaveBeenCalledWith('new-hash-456/audiobook', 'Books', true);
    expect(fs.copyFile).not.toHaveBeenCalled();
    const configWrite = fs.writeFile.mock.calls.find(
      (call: unknown[]) => call[0] === 'new-hash-456/config.json',
    );
    const writtenConfig = JSON.parse(configWrite![2] as string);
    expect(writtenConfig.audiobook.files[0].path).toBe('abs://srv1/item1');
    expect(writtenConfig.audiobook.source.itemId).toBe('item1');
    expect(fs.removeDir).toHaveBeenCalledWith('old-hash-123', 'Books', true);
  });

  it('keeps the old book directory when paired-audio migration fails', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);
    const existingBook = makeBook({ hash: 'old-hash-123', metaHash });
    const books: Book[] = [existingBook];
    mockPartialMD5.mockResolvedValue('new-hash-456');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) =>
      ['old-hash-123/config.json', 'old-hash-123'].includes(path),
    );
    fs.readFile.mockResolvedValue(
      JSON.stringify({
        audiobook: {
          version: 1,
          files: [
            {
              id: 'audio-0',
              name: 'book.m4b',
              path: 'old-hash-123/audiobook/1-audio-0-book.m4b',
              duration: 100,
            },
          ],
          chapters: [],
          mappings: [],
          createdAt: 1,
        },
      }),
    );
    fs.copyFile.mockRejectedValue(new Error('audio copy failed'));

    await expect(
      service.importBook(
        new File(['new content'], 'test.epub', { type: 'application/epub+zip' }),
        books,
      ),
    ).rejects.toThrow('audio copy failed');

    expect(fs.removeDir).not.toHaveBeenCalledWith('old-hash-123', 'Books', true);
    expect(existingBook.hash).toBe('old-hash-123');
    expect(existingBook.deletedAt).toBeNull();
  });

  it('rejects paired-audio paths outside the book being migrated', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);
    const existingBook = makeBook({ hash: 'old-hash-123', metaHash });
    const books: Book[] = [existingBook];
    mockPartialMD5.mockResolvedValue('new-hash-456');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) =>
      ['old-hash-123/config.json', 'old-hash-123'].includes(path),
    );
    fs.readFile.mockResolvedValue(
      JSON.stringify({
        audiobook: {
          version: 1,
          files: [
            {
              id: 'audio-0',
              name: 'book.m4b',
              path: 'another-book/audiobook/book.m4b',
              duration: 100,
            },
          ],
          chapters: [],
          mappings: [],
          createdAt: 1,
        },
      }),
    );

    await expect(
      service.importBook(
        new File(['new content'], 'test.epub', { type: 'application/epub+zip' }),
        books,
      ),
    ).rejects.toThrow('Invalid paired audiobook path');

    expect(fs.copyFile).not.toHaveBeenCalled();
    expect(fs.removeDir).not.toHaveBeenCalledWith('old-hash-123', 'Books', true);
    expect(existingBook.hash).toBe('old-hash-123');
  });

  it('should prefer exact file hash match over metaHash match', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);

    const exactMatchBook = makeBook({ hash: 'same-hash', metaHash });
    const metaMatchBook = makeBook({ hash: 'different-hash', metaHash });
    const books: Book[] = [exactMatchBook, metaMatchBook];

    mockPartialMD5.mockResolvedValue('same-hash');
    setupMockBookDoc();

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    const result = await service.importBook(mockFile, books);

    // Should return the exact hash match, not the metaHash match
    expect(result).toBe(exactMatchBook);
    // metaHash duplicate should be soft-deleted during aggregation
    expect(metaMatchBook.deletedAt).toBeTruthy();
    expect(exactMatchBook.deletedAt).toBeNull();
  });

  it('should not check metaHash for transient imports', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);
    const existingBook = makeBook({ hash: 'old-hash', metaHash });
    const books: Book[] = [existingBook];

    mockPartialMD5.mockResolvedValue('new-hash');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.openFile.mockResolvedValue(new File(['content'], 'test.epub'));

    // Transient import requires string file path
    const result = await service.importBook('/path/to/test.epub', books, { transient: true });

    // Should create a new entry, not override existing
    expect(result).not.toBe(existingBook);
  });

  it('should promote extracted ISBN into metadata.isbn during import', async () => {
    const books: Book[] = [];

    mockPartialMD5.mockResolvedValue('new-hash-456');
    setupMockBookDoc({
      ...TEST_METADATA,
      identifier: 'calibre:abc123',
      altIdentifier: ['urn:isbn:9780316033664', 'mobi-asin:B004J4XGN6'],
    });

    const mockFile = new File(['new content'], 'test.epub', { type: 'application/epub+zip' });
    const result = await service.importBook(mockFile, books);
    expect(result).not.toBeNull();
    if (!result) {
      throw new Error('Expected importBook to return an imported book');
    }

    expect(result.metadata?.isbn).toBe('9780316033664');
  });
});

describe('importBook metaHash aggregation', () => {
  let service: TestAppService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new TestAppService();
    const fs = service.getFs();
    fs.exists.mockResolvedValue(false);
    fs.createDir.mockResolvedValue(undefined);
    fs.writeFile.mockResolvedValue(undefined);
    fs.removeDir.mockResolvedValue(undefined);
    fs.readFile.mockResolvedValue('{}');
  });

  it('should remove all duplicates with same metaHash and format', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);

    const book1 = makeBook({ hash: 'hash-1', metaHash });
    const book2 = makeBook({ hash: 'hash-2', metaHash });
    const book3 = makeBook({ hash: 'hash-3', metaHash });
    const unrelated = makeBook({ hash: 'other', metaHash: 'different' });
    const books: Book[] = [book1, book2, book3, unrelated];

    mockPartialMD5.mockResolvedValue('new-hash');
    setupMockBookDoc();

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    await service.importBook(mockFile, books);

    // Duplicates should be soft-deleted, survivor updated, unrelated untouched
    const active = books.filter((b) => b.metaHash === metaHash && !b.deletedAt);
    expect(active).toHaveLength(1);
    expect(active[0]!.hash).toBe('new-hash');
    expect(book2.deletedAt).toBeTruthy();
    expect(book3.deletedAt).toBeTruthy();
    expect(unrelated.deletedAt).toBeNull();
  });

  it('hands over the rows it deletes, for a caller whose library has moved on', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);
    const updated = makeBook({ hash: 'hash-1', metaHash });
    const duplicate = makeBook({ hash: 'hash-2', metaHash });
    mockPartialMD5.mockResolvedValue('new-hash');
    setupMockBookDoc();

    const retired: Book[] = [];
    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    await service.importBook(mockFile, [updated, duplicate], { retired });

    expect(retired.map((b) => [b.hash, !!b.deletedAt])).toEqual([
      ['hash-1', true],
      ['hash-2', true],
    ]);
    expect(updated.hash).toBe('new-hash');
  });

  it('should select base config with largest progress pagenum', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);

    const book1 = makeBook({ hash: 'hash-1', metaHash });
    const book2 = makeBook({ hash: 'hash-2', metaHash });
    const book3 = makeBook({ hash: 'hash-3', metaHash });
    const books: Book[] = [book1, book2, book3];

    mockPartialMD5.mockResolvedValue('new-hash');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) => {
      if (path.endsWith('/config.json')) return true;
      if (['hash-1', 'hash-2', 'hash-3'].includes(path)) return true;
      return false;
    });
    fs.readFile.mockImplementation(async (path: string) => {
      if (path === 'hash-1/config.json')
        return JSON.stringify({ updatedAt: 3000, progress: [10, 200], location: 'loc1' });
      if (path === 'hash-2/config.json')
        return JSON.stringify({ updatedAt: 1000, progress: [50, 200], location: 'loc2' });
      if (path === 'hash-3/config.json')
        return JSON.stringify({ updatedAt: 2000, progress: [30, 200], location: 'loc3' });
      return '{}';
    });

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    await service.importBook(mockFile, books);

    const writeCalls = fs.writeFile.mock.calls;
    const configWrite = writeCalls.find(
      (c: unknown[]) => (c[0] as string) === 'new-hash/config.json',
    );
    expect(configWrite).toBeDefined();
    const writtenConfig = JSON.parse(configWrite![2] as string);
    // Base config should be from hash-2 (largest progress page 50)
    expect(writtenConfig.location).toBe('loc2');
    expect(writtenConfig.progress).toEqual([50, 200]);
  });

  it('should merge booknotes with unique id from all configs', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);

    const book1 = makeBook({ hash: 'hash-1', metaHash });
    const book2 = makeBook({ hash: 'hash-2', metaHash });
    const books: Book[] = [book1, book2];

    mockPartialMD5.mockResolvedValue('new-hash');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) => {
      if (path.endsWith('/config.json')) return true;
      if (['hash-1', 'hash-2'].includes(path)) return true;
      return false;
    });
    fs.readFile.mockImplementation(async (path: string) => {
      if (path === 'hash-1/config.json')
        return JSON.stringify({
          updatedAt: 1000,
          progress: [80, 200],
          booknotes: [
            {
              id: 'note-a',
              type: 'annotation',
              cfi: 'cfi-a',
              note: 'A',
              createdAt: 1,
              updatedAt: 1,
            },
            {
              id: 'note-shared',
              type: 'annotation',
              cfi: 'cfi-s',
              note: 'old',
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        });
      if (path === 'hash-2/config.json')
        return JSON.stringify({
          updatedAt: 2000,
          progress: [20, 200],
          booknotes: [
            { id: 'note-b', type: 'bookmark', cfi: 'cfi-b', note: 'B', createdAt: 2, updatedAt: 2 },
            {
              id: 'note-shared',
              type: 'annotation',
              cfi: 'cfi-s',
              note: 'newer',
              createdAt: 1,
              updatedAt: 5,
            },
          ],
        });
      return '{}';
    });

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    await service.importBook(mockFile, books);

    const writeCalls = fs.writeFile.mock.calls;
    const configWrite = writeCalls.find(
      (c: unknown[]) => (c[0] as string) === 'new-hash/config.json',
    );
    expect(configWrite).toBeDefined();
    const writtenConfig = JSON.parse(configWrite![2] as string);
    // Base should be hash-1 (progress page 80 > 20)
    expect(writtenConfig.progress).toEqual([80, 200]);
    // Booknotes should be merged: note-a, note-b, and note-shared (latest updatedAt wins)
    const notes = writtenConfig.booknotes as Array<{ id: string; note: string; updatedAt: number }>;
    expect(notes).toHaveLength(3);
    expect(notes.find((n) => n.id === 'note-a')).toBeDefined();
    expect(notes.find((n) => n.id === 'note-b')).toBeDefined();
    const shared = notes.find((n) => n.id === 'note-shared');
    expect(shared!.note).toBe('newer');
    expect(shared!.updatedAt).toBe(5);
  });

  // The merge deletes the duplicate's folder, and with it notes nobody read.
  it("keeps a duplicate whose config can't be read", async () => {
    const metaHash = getMetadataHash(TEST_METADATA);
    const book1 = makeBook({ hash: 'hash-1', metaHash });
    const book2 = makeBook({ hash: 'hash-2', metaHash });
    mockPartialMD5.mockResolvedValue('new-hash');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.exists.mockImplementation(
      async (path: string) => path.endsWith('/config.json') || ['hash-1', 'hash-2'].includes(path),
    );
    fs.readFile.mockImplementation(async (path: string) => {
      if (path === 'hash-2/config.json') throw new Error('cannot be read');
      return '{}';
    });

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    await expect(service.importBook(mockFile, [book1, book2])).rejects.toThrow('cannot be read');
    expect(fs.removeDir).not.toHaveBeenCalled();
    expect(book1).toMatchObject({ hash: 'hash-1', deletedAt: null });
    expect(book2.deletedAt).toBeNull();
  });

  it('should handle configs with missing progress when merging', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);

    const book1 = makeBook({ hash: 'hash-1', metaHash });
    const book2 = makeBook({ hash: 'hash-2', metaHash });
    const books: Book[] = [book1, book2];

    mockPartialMD5.mockResolvedValue('new-hash');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) => {
      if (path.endsWith('/config.json')) return true;
      if (['hash-1', 'hash-2'].includes(path)) return true;
      return false;
    });
    fs.readFile.mockImplementation(async (path: string) => {
      if (path === 'hash-1/config.json')
        return JSON.stringify({ updatedAt: 1000, location: 'loc1' });
      if (path === 'hash-2/config.json')
        return JSON.stringify({ updatedAt: 2000, progress: [5, 100], location: 'loc2' });
      return '{}';
    });

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    await service.importBook(mockFile, books);

    const writeCalls = fs.writeFile.mock.calls;
    const configWrite = writeCalls.find(
      (c: unknown[]) => (c[0] as string) === 'new-hash/config.json',
    );
    expect(configWrite).toBeDefined();
    const writtenConfig = JSON.parse(configWrite![2] as string);
    // hash-2 has progress [5, 100], hash-1 has none (treated as 0) — hash-2 wins
    expect(writtenConfig.progress).toEqual([5, 100]);
    expect(writtenConfig.location).toBe('loc2');
  });

  it('should not aggregate books with different formats', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);

    const epubBook = makeBook({ hash: 'epub-hash', metaHash });
    const pdfBook = makeBook({
      hash: 'pdf-hash',
      metaHash,
      format: 'PDF' as Book['format'],
    });
    const books: Book[] = [epubBook, pdfBook];

    mockPartialMD5.mockResolvedValue('new-hash');
    setupMockBookDoc(); // Opens as EPUB

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    await service.importBook(mockFile, books);

    // PDF book should not be soft-deleted (different format)
    expect(pdfBook.deletedAt).toBeNull();
    // EPUB book should survive (promoted as existing, not a duplicate of itself)
    expect(epubBook.deletedAt).toBeNull();
  });

  it('should clean up directories of removed duplicates', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);

    const book1 = makeBook({ hash: 'hash-1', metaHash });
    const book2 = makeBook({ hash: 'hash-2', metaHash });
    const book3 = makeBook({ hash: 'hash-3', metaHash });
    const books: Book[] = [book1, book2, book3];

    mockPartialMD5.mockResolvedValue('new-hash');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) => {
      return ['hash-2', 'hash-3'].includes(path);
    });

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    await service.importBook(mockFile, books);

    // Duplicates should be soft-deleted and their directories cleaned up
    expect(book2.deletedAt).toBeTruthy();
    expect(book3.deletedAt).toBeTruthy();
    const removeDirPaths = fs.removeDir.mock.calls.map((c: unknown[]) => c[0]);
    expect(removeDirPaths).toContain('hash-2');
    expect(removeDirPaths).toContain('hash-3');
  });

  it('should remove metaHash duplicates even with exact hash match', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);

    const exactMatch = makeBook({ hash: 'exact-hash', metaHash });
    const dup1 = makeBook({ hash: 'dup-1', metaHash });
    const dup2 = makeBook({ hash: 'dup-2', metaHash });
    const books: Book[] = [exactMatch, dup1, dup2];

    mockPartialMD5.mockResolvedValue('exact-hash');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) => {
      return ['dup-1', 'dup-2'].includes(path);
    });

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    const result = await service.importBook(mockFile, books);

    expect(result).toBe(exactMatch);
    expect(exactMatch.deletedAt).toBeNull();
    expect(dup1.deletedAt).toBeTruthy();
    expect(dup2.deletedAt).toBeTruthy();
  });

  it('should merge configs on exact hash match with duplicates', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);

    const exactMatch = makeBook({ hash: 'exact-hash', metaHash });
    const dup = makeBook({ hash: 'dup-hash', metaHash });
    const books: Book[] = [exactMatch, dup];

    mockPartialMD5.mockResolvedValue('exact-hash');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) => {
      if (path.endsWith('/config.json')) return true;
      if (path === 'dup-hash') return true;
      return false;
    });
    fs.readFile.mockImplementation(async (path: string) => {
      if (path === 'exact-hash/config.json')
        return JSON.stringify({
          updatedAt: 1000,
          progress: [10, 100],
          booknotes: [
            { id: 'n1', type: 'annotation', cfi: 'c1', note: 'x', createdAt: 1, updatedAt: 1 },
          ],
        });
      if (path === 'dup-hash/config.json')
        return JSON.stringify({
          updatedAt: 5000,
          progress: [70, 100],
          location: 'newer',
          booknotes: [
            { id: 'n2', type: 'bookmark', cfi: 'c2', note: 'y', createdAt: 2, updatedAt: 2 },
          ],
        });
      return '{}';
    });

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    await service.importBook(mockFile, books);

    const writeCalls = fs.writeFile.mock.calls;
    const configWrite = writeCalls.find(
      (c: unknown[]) => (c[0] as string) === 'exact-hash/config.json',
    );
    expect(configWrite).toBeDefined();
    const writtenConfig = JSON.parse(configWrite![2] as string);
    // Base config from dup (progress page 70 > 10)
    expect(writtenConfig.progress).toEqual([70, 100]);
    expect(writtenConfig.location).toBe('newer');
    expect(writtenConfig.bookHash).toBe('exact-hash');
    // Merged booknotes from both
    expect(writtenConfig.booknotes).toHaveLength(2);
  });

  it('preserves a duplicate pairing when the progress-winning config has none', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);
    const exactMatch = makeBook({ hash: 'exact-hash', metaHash });
    const pairedDuplicate = makeBook({ hash: 'paired-hash', metaHash });
    const books: Book[] = [exactMatch, pairedDuplicate];
    mockPartialMD5.mockResolvedValue('exact-hash');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) => {
      if (path.endsWith('/config.json')) return true;
      return path === 'paired-hash';
    });
    fs.readFile.mockImplementation(async (path: string) => {
      if (path === 'exact-hash/config.json') {
        return JSON.stringify({ progress: [90, 100], location: 'winner' });
      }
      if (path === 'paired-hash/config.json') {
        return JSON.stringify({
          progress: [10, 100],
          audiobook: {
            version: 1,
            files: [
              {
                id: 'audio-0',
                name: 'book.m4b',
                path: 'paired-hash/audiobook/1-audio-0-book.m4b',
                duration: 100,
              },
            ],
            chapters: [],
            mappings: [],
            createdAt: 1,
          },
        });
      }
      return '{}';
    });

    await service.importBook(
      new File(['same content'], 'test.epub', { type: 'application/epub+zip' }),
      books,
    );

    expect(fs.copyFile).toHaveBeenCalledWith(
      'paired-hash/audiobook/1-audio-0-book.m4b',
      'Books',
      'exact-hash/audiobook/1-audio-0-book.m4b',
      'Books',
    );
    const configWrite = fs.writeFile.mock.calls.find(
      (call: unknown[]) => call[0] === 'exact-hash/config.json',
    );
    const writtenConfig = JSON.parse(configWrite![2] as string);
    expect(writtenConfig.progress).toEqual([90, 100]);
    expect(writtenConfig.audiobook.files[0].path).toBe('exact-hash/audiobook/1-audio-0-book.m4b');
    expect(
      fs.writeFile.mock.invocationCallOrder[fs.writeFile.mock.calls.indexOf(configWrite!)],
    ).toBeLessThan(fs.removeDir.mock.invocationCallOrder[0]!);
  });
});

// Its reader is another window or tab, which goes on saving to the folder of
// the version it opened.
describe('a book replaced by a newer version while a reader has it open', () => {
  const files = new Map<string, string>();
  const settings = { globalViewSettings: {} } as SystemSettings;
  const metaHash = getMetadataHash(TEST_METADATA);
  let service: TestAppService;

  const bookmark = (id: string, updatedAt: number, more: Partial<BookNote> = {}): BookNote => ({
    id,
    type: 'bookmark',
    cfi: `epubcfi(/6/8!/4/${updatedAt})`,
    note: '',
    createdAt: updatedAt,
    updatedAt,
    ...more,
  });
  const drawing = bookmark('ink', 60, {
    type: 'ink',
    ink: [{ id: 's', color: '#000', width: 0.004, points: [[0.1, 0.2]] }],
  });
  const at = (page: number, updatedAt: number, booknotes: BookNote[]): BookConfig => ({
    progress: [page, 100],
    location: `epubcfi(/6/8!/4/${page})`,
    updatedAt,
    booknotes,
  });
  const read = (hash: string, config: BookConfig) =>
    service.saveBookConfig(makeBook({ hash }), config, settings);
  const load = (hash: string) => service.loadBookConfig(makeBook({ hash }), settings);
  const importVersion = (hash: string, books: Book[]) => {
    mockPartialMD5.mockResolvedValue(hash);
    return service.importBook(new File([hash], 'test.epub'), books);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setupMockBookDoc();
    files.clear();
    service = new TestAppService();
    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) =>
      [...files.keys()].some((name) => name === path || name.startsWith(`${path}/`)),
    );
    fs.readFile.mockImplementation(async (path: string) => {
      if (!files.has(path)) throw new Error(`no ${path}`);
      return files.get(path);
    });
    fs.writeFile.mockImplementation(async (path: string, _base: string, content: string) => {
      files.set(path, content);
    });
    fs.removeDir.mockImplementation(async (path: string) => {
      for (const name of files.keys()) if (name.startsWith(`${path}/`)) files.delete(name);
    });
  });

  it('keeps what is read, marked and drawn there afterwards', async () => {
    const books = [makeBook({ hash: 'v1', metaHash })];
    await read('v1', at(4, 40, [bookmark('before', 40)]));
    await importVersion('v2', books);
    await read('v1', at(16, 60, [bookmark('before', 40), bookmark('after', 60), drawing]));

    const config = await load('v2');
    expect(config.booknotes?.map(({ id }) => id)).toEqual(['before', 'after', 'ink']);
    expect(config.booknotes?.at(-1)?.ink).toEqual(drawing.ink);
    expect(config).toMatchObject(at(16, 60, config.booknotes!));
    // New to this version, though older than its last sync may be.
    expect(config.lastSyncedAtNotes).toBe(0);
  });

  it('keeps it when it had saved nothing before, and over a further version', async () => {
    const books = [makeBook({ hash: 'v1', metaHash })];
    await importVersion('v2', books);
    await importVersion('v3', books);
    await read('v1', at(2, 20, [bookmark('after', 20)]));

    expect((await load('v3')).booknotes?.map(({ id }) => id)).toEqual(['after']);
  });

  it.each([
    [16, 10],
    [10, 16],
  ])('opens at the furthest page read since, whichever version it was in: %i and %i', async (v1, v2) => {
    const books = [makeBook({ hash: 'v1', metaHash })];
    await read('v1', at(4, 40, []));
    await importVersion('v2', books);
    await importVersion('v3', books);
    await read('v1', at(v1, v1 === 16 ? 60 : 70, []));
    await read('v2', at(v2, v2 === 16 ? 60 : 70, []));

    expect((await load('v3')).progress?.[0]).toBe(16);
  });

  // On desktop a window goes on taking a folder it has seen for there, so its
  // next save fails in the one the import removed.
  it('has the folder of the replaced version made again to save to it', async () => {
    const books = [makeBook({ hash: 'v1', metaHash })];
    await read('v1', at(4, 40, []));
    await importVersion('v2', books);
    const fs = service.getFs();
    const write = fs.writeFile.getMockImplementation()!;
    fs.writeFile.mockImplementation(async (path, base, content, options) => {
      if (!options?.remakeDir) throw new Error('No such file or directory');
      return write(path, base, content, options);
    });
    await read('v1', at(16, 60, [bookmark('after', 60), drawing]));

    expect((await load('v2')).booknotes?.map(({ id }) => id)).toEqual(['after', 'ink']);
  });

  it('keeps a drawing saved while the import was removing its folder', async () => {
    const books = [makeBook({ hash: 'v1', metaHash })];
    await read('v1', at(4, 40, []));
    const fs = service.getFs();
    const write = fs.writeFile.getMockImplementation()!;
    fs.writeFile.mockImplementation(async (path, base, content, options) => {
      if (path === 'v2/config.json') await read('v1', at(4, 60, [drawing]));
      return write(path, base, content, options);
    });
    await importVersion('v2', books);
    fs.writeFile.mockImplementation(write);
    expect(files.has('v1/ink.json')).toBe(false);
    await read('v1', at(5, 70, [drawing]));

    expect((await load('v2')).booknotes?.map(({ id }) => id)).toEqual(['ink']);
  });

  it('opens where it was read on, when it had only drawings before', async () => {
    const books = [makeBook({ hash: 'v1', metaHash })];
    await read('v1', at(4, 40, [drawing]));
    files.delete('v1/config.json');
    await importVersion('v2', books);
    await read('v1', at(16, 60, [drawing]));

    expect((await load('v2')).progress?.[0]).toBe(16);
  });

  // The drawings are written first, so a crash can leave them on their own.
  it('keeps drawings saved there without a config', async () => {
    await importVersion('v2', [makeBook({ hash: 'v1', metaHash })]);
    await read('v1', at(16, 60, [drawing]));
    files.delete('v1/config.json');

    expect((await load('v2')).booknotes?.map(({ id }) => id)).toEqual(['ink']);
  });

  it('keeps it when an exact copy is imported and neither had saved anything', async () => {
    await importVersion('v2', [
      makeBook({ hash: 'v2', metaHash }),
      makeBook({ hash: 'v1', metaHash }),
    ]);
    await read('v1', at(2, 20, [bookmark('after', 20)]));

    expect((await load('v2')).booknotes?.map(({ id }) => id)).toEqual(['after']);
  });

  it('keeps it when the config taken over is that of another copy', async () => {
    const books = [makeBook({ hash: 'v1', metaHash })];
    await importVersion('v2', books);
    books.push(makeBook({ hash: 'copy', metaHash }));
    await read('copy', at(30, 50, []));
    await importVersion('v3', books);
    await read('v1', at(2, 20, [bookmark('after', 20)]));

    expect((await load('v3')).booknotes?.map(({ id }) => id)).toEqual(['after']);
  });

  it('leaves what changed since in the newer version as it is', async () => {
    const books = [makeBook({ hash: 'v1', metaHash })];
    await importVersion('v2', books);
    await read('v1', at(16, 60, [bookmark('a', 40), bookmark('b', 60)]));
    const removed = bookmark('a', 40, { updatedAt: 70, deletedAt: 70 });
    await read('v2', { ...(await load('v2')), ...at(3, 80, [removed, bookmark('b', 60)]) });
    const { lastSyncedAtNotes: _reset, ...stored } = await load('v2');
    await read('v2', { ...stored, updatedAt: 80, lastSyncedAtNotes: 90 });

    const config = await load('v2');
    expect(config).toMatchObject({ progress: [3, 100], updatedAt: 80, lastSyncedAtNotes: 90 });
    expect(config.booknotes?.map(({ id, deletedAt }) => [id, deletedAt])).toEqual([
      ['a', 70],
      ['b', undefined],
    ]);
  });

  it('opens when what is left there is damaged', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const books = [makeBook({ hash: 'v1', metaHash })];
    await read('v1', at(4, 40, [bookmark('before', 40)]));
    await importVersion('v2', books);
    files.set('v1/config.json', '{"booknotes":[');

    expect((await load('v2')).booknotes?.map(({ id }) => id)).toEqual(['before']);
    warn.mockRestore();
  });

  it('does not bring back the notes of a book deleted before the import', async () => {
    const books = [makeBook({ hash: 'v1', metaHash, deletedAt: 50 })];
    await read('v1', at(16, 60, [bookmark('deleted', 60)]));
    await importVersion('v2', books);

    expect((await load('v2')).booknotes ?? []).toEqual([]);
  });

  // The reader saves nothing more to a purged book, which is one without progress.
  it('is not taken for a purged one when its row had no progress yet', async () => {
    const [cloudRow, duplicate] = ['v1', 'v1-copy'].map((hash) =>
      makeBook({ hash, metaHash, progress: null }),
    );
    const books = [cloudRow!, duplicate!];
    await importVersion('v2', books);

    const retired = books.filter((book) => book.deletedAt);
    expect(retired.map(({ hash }) => hash).sort()).toEqual(['v1', 'v1-copy']);
    expect(retired.filter(({ progress }) => progress === null)).toEqual([]);
  });
});

// PDF metadata is often generic (e.g. every PowerPoint export is titled
// "PowerPoint Presentation" with the same author), so metaHash alone wrongly
// collapses distinct PDFs into one book (issue #5411). PDF metaHash is salted
// with the original filename so only same-named files dedupe.
describe('importBook PDF filename-aware dedup', () => {
  let service: TestAppService;

  const PDF_METADATA = {
    title: 'PowerPoint Presentation',
    author: 'Alice Author',
    language: 'en',
  };

  function setupMockPdfDoc(metadata = PDF_METADATA) {
    const bookDoc = {
      metadata: { ...metadata },
      getCover: vi.fn().mockResolvedValue(null),
    };
    mockOpen.mockResolvedValue({ book: bookDoc, format: 'PDF' });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    service = new TestAppService();
    const fs = service.getFs();
    fs.exists.mockResolvedValue(false);
    fs.createDir.mockResolvedValue(undefined);
    fs.writeFile.mockResolvedValue(undefined);
    fs.removeDir.mockResolvedValue(undefined);
    fs.readFile.mockResolvedValue('{}');
  });

  it('imports PDFs with identical metadata but different filenames as separate books', async () => {
    const books: Book[] = [];

    mockPartialMD5.mockResolvedValue('pdf-hash-1');
    setupMockPdfDoc();
    const book1 = await service.importBook(
      new File(['slides 1'], 'lecture-01.pdf', { type: 'application/pdf' }),
      books,
    );

    mockPartialMD5.mockResolvedValue('pdf-hash-2');
    setupMockPdfDoc();
    const book2 = await service.importBook(
      new File(['slides 2'], 'lecture-02.pdf', { type: 'application/pdf' }),
      books,
    );

    expect(book2).not.toBe(book1);
    expect(books.filter((b) => !b.deletedAt)).toHaveLength(2);
    expect(book1).toMatchObject({
      title: 'lecture-01',
      originalFilename: 'lecture-01.pdf',
      sourceTitle: PDF_METADATA.title,
      metadata: PDF_METADATA,
      metaHash: getMetadataHash(PDF_METADATA, 'lecture-01'),
    });
    expect(book2).toMatchObject({ title: 'lecture-02', originalFilename: 'lecture-02.pdf' });
  });

  it('still dedupes a PDF re-imported with the same filename and metadata', async () => {
    const books: Book[] = [];

    mockPartialMD5.mockResolvedValue('pdf-hash-1');
    setupMockPdfDoc();
    const book1 = await service.importBook(
      new File(['v1'], 'deck.pdf', { type: 'application/pdf' }),
      books,
    );

    mockPartialMD5.mockResolvedValue('pdf-hash-2');
    setupMockPdfDoc();
    const book2 = await service.importBook(
      new File(['v2'], 'deck.pdf', { type: 'application/pdf' }),
      books,
    );

    expect(book2).toBe(book1);
    expect(books.filter((b) => !b.deletedAt)).toHaveLength(1);
    expect(book1!.hash).toBe('pdf-hash-2');
  });

  it('refreshes parsed metadata without comparing stored bytes on an exact-hash PDF re-import', async () => {
    const originalMetadata = {
      title: 'Canon R7 Custom Buttons',
      author: 'Canon',
      language: 'en',
    };
    const changedMetadata = { ...originalMetadata, author: 'Canon.com' };
    const existingBook = makeBook({
      hash: 'same-partial-hash',
      format: 'PDF' as Book['format'],
      metaHash: getMetadataHash(originalMetadata, 'canon-r7-custom-buttons'),
      title: originalMetadata.title,
      sourceTitle: originalMetadata.title,
      author: originalMetadata.author,
      metadata: originalMetadata,
    });
    const originalFile = new File(['original metadata bytes'], 'canon-r7-custom-buttons.pdf', {
      type: 'application/pdf',
    });
    const changedFile = new File(['changed metadata bytes'], 'canon-r7-custom-buttons.pdf', {
      type: 'application/pdf',
    });

    mockPartialMD5.mockResolvedValue(existingBook.hash);
    setupMockPdfDoc(changedMetadata);
    service.getFs().exists.mockImplementation(async (path: string) => path.endsWith('.pdf'));
    service.getFs().stats.mockResolvedValue({ size: originalFile.size });
    service.getFs().openFile.mockResolvedValue(originalFile);

    const imported = await service.importBook(changedFile, [existingBook]);

    expect(imported).toBe(existingBook);
    expect(existingBook).toMatchObject({
      title: originalMetadata.title,
      metaHash: getMetadataHash(originalMetadata, 'canon-r7-custom-buttons'),
    });
    expect(existingBook.originalFilename).toBeUndefined();
    expect(existingBook.sourceTitle).toBe(originalMetadata.title);
    expect(existingBook.author).toBe(changedMetadata.author);
    expect(existingBook.metadata).toEqual(changedMetadata);
    expect(existingBook.metadataUpdatedAt).toBe(existingBook.updatedAt);
    expect(service.getFs().openFile).not.toHaveBeenCalled();
  });

  it('preserves an edited PDF title and both hashes on reimport', async () => {
    const books: Book[] = [];
    mockPartialMD5.mockResolvedValue('pdf-hash');
    setupMockPdfDoc();
    const book = (await service.importBook(new File(['pdf'], 'Original.pdf'), books))!;
    const originalMetaHash = book.metaHash;
    book.title = 'My edited title';

    setupMockPdfDoc({ ...PDF_METADATA, author: 'Updated author' });
    const reimported = await service.importBook(new File(['pdf'], 'Renamed.pdf'), books);

    expect(reimported).toBe(book);
    expect(reimported).toMatchObject({
      title: 'My edited title',
      hash: 'pdf-hash',
      metaHash: originalMetaHash,
      originalFilename: 'Original.pdf',
    });
  });

  it('preserves an existing PDF with no original filename on external reimport', async () => {
    const legacy = makeBook({
      hash: 'legacy-pdf',
      format: 'PDF',
      title: 'Existing title',
      metaHash: 'existing-meta-hash',
      sourceTitle: PDF_METADATA.title,
    });
    mockPartialMD5.mockResolvedValue(legacy.hash);
    setupMockPdfDoc();
    const reimported = await service.importBook(new File(['pdf'], 'New name.pdf'), [legacy]);
    expect(reimported).toMatchObject({
      title: 'Existing title',
      hash: 'legacy-pdf',
      metaHash: 'existing-meta-hash',
    });
    expect(reimported!.originalFilename).toBeUndefined();
  });

  it('keeps the original filename and PDF title when re-importing the managed copy', async () => {
    mockPartialMD5.mockResolvedValue('pdf-hash-1');
    setupMockPdfDoc();
    const books: Book[] = [];
    const book = await service.importBook(new File(['pdf'], 'Device_Manual_V2.1.PDF'), books);

    service.getFs().openFile.mockResolvedValue(new File(['pdf'], 'PowerPoint Presentation.pdf'));
    setupMockPdfDoc();
    const reimported = await service.importBook(
      '/library/Books/pdf-hash-1/PowerPoint Presentation.pdf',
      books,
    );

    expect(reimported).toBe(book);
    expect(reimported).toMatchObject({
      originalFilename: 'Device_Manual_V2.1.PDF',
      title: 'Device_Manual_V2.1',
      sourceTitle: PDF_METADATA.title,
    });
  });

  it.each([
    'windows',
    'macos',
    'ios',
    'linux',
  ] as const)('preserves synced managed-copy identity using %s path comparison', async (osPlatform) => {
    mockPartialMD5.mockResolvedValue('pdf-hash-1');
    setupMockPdfDoc();
    const imported = await service.importBook(new File(['pdf'], 'Device_Manual_V2.1.PDF'), []);
    const dbBook = transformBookToDB(imported!, 'test-user');
    const synced = transformBookFromDB({ ...dbBook, original_filename: undefined });
    expect(synced.originalFilename).toBeUndefined();
    service.getFs().getPrefix.mockResolvedValue('/library/Books');
    service.getFs().openFile.mockResolvedValue(new File(['pdf'], 'PowerPoint Presentation.pdf'));
    setupMockPdfDoc();
    service.osPlatform = osPlatform;

    const reimported = await service.importBook(
      osPlatform === 'linux'
        ? '/library/Books/pdf-hash-1/PowerPoint Presentation.pdf'
        : '/LIBRARY/BOOKS/pdf-hash-1/POWERPOINT PRESENTATION.PDF',
      [synced],
    );

    expect(reimported).toBe(synced);
    expect(reimported).toMatchObject({
      title: 'Device_Manual_V2.1',
      metaHash: imported!.metaHash,
      sourceTitle: PDF_METADATA.title,
    });
    expect(reimported!.originalFilename).toBeUndefined();
  });

  it.each([
    ['EPUB', 'novel.epub'],
    ['MOBI', 'novel.mobi'],
    ['CBZ', 'comic.cbz'],
    ['FB2', 'novel.fb2'],
    ['MD', 'notes.md'],
    ['HTML', 'article.html'],
  ] as const)('saves the original basename for %s without replacing its metadata title', async (format, name) => {
    mockPartialMD5.mockResolvedValue('book-hash');
    mockOpen.mockResolvedValue({
      format,
      book: { metadata: { ...TEST_METADATA }, getCover: vi.fn().mockResolvedValue(null) },
    });

    const book = await service.importBook(new File(['book'], name), []);

    expect(book).toMatchObject({ originalFilename: name, title: TEST_METADATA.title });
  });

  it.each([
    ['/home/reader/manuals/安全 Manual.v2.pdf', '安全 Manual.v2.pdf'],
    ['C:\\Users\\reader\\manuals\\Device_Manual.pdf', 'Device_Manual.pdf'],
  ])('saves only the basename when importing %s', async (path, name) => {
    mockPartialMD5.mockResolvedValue('pdf-hash');
    setupMockPdfDoc();
    service.getFs().openFile.mockResolvedValue(new File(['pdf'], name));

    const book = await service.importBook(path, []);

    expect(book).toMatchObject({ originalFilename: name, title: name.replace(/\.pdf$/, '') });
  });

  it.each([
    'file',
    'path',
  ] as const)('keeps PDFs with question marks distinct when importing a %s', async (source) => {
    const books: Book[] = [];
    for (const revision of [1, 2]) {
      const name = `manual?rev${revision}.pdf`;
      mockPartialMD5.mockResolvedValue(`pdf-revision-${revision}`);
      setupMockPdfDoc();
      service.getFs().openFile.mockResolvedValue(new File(['pdf'], name));
      const book = await service.importBook(
        source === 'file' ? new File([`revision ${revision}`], name) : `/library/${name}`,
        books,
      );
      expect(book).toMatchObject({
        originalFilename: name,
        title: `manual?rev${revision}`,
        metaHash: getMetadataHash(PDF_METADATA, `manual?rev${revision}`),
      });
    }
    expect(books.filter((book) => !book.deletedAt)).toHaveLength(2);
  });

  it.each([
    'file',
    'path',
  ] as const)('preserves literal POSIX backslashes when importing a %s', async (source) => {
    for (const edition of ['first', 'second']) {
      const name = `${edition}\\chapter.pdf`;
      mockPartialMD5.mockResolvedValue(`pdf-${edition}`);
      setupMockPdfDoc();
      service.getFs().openFile.mockResolvedValue(new File(['pdf'], name));
      const book = await service.importBook(
        source === 'file' ? new File([edition], name) : `/library/${name}`,
        [],
      );
      expect(book).toMatchObject({
        originalFilename: name,
        title: `${edition}\\chapter`,
        metaHash: getMetadataHash(PDF_METADATA, 'chapter'),
      });
    }
  });

  it.each([
    ['https://example.com/manual.pdf?token=abc.def', undefined, 'manual.pdf'],
    ['https://example.com/manual.pdf#page=2', undefined, 'manual.pdf'],
    ['https://example.com/manual.pdf?token=abc.def#page=2', undefined, 'manual.pdf'],
    ['https://example.com/manual.pdf#page=2', 'resolved?edition#1.pdf', 'resolved?edition#1.pdf'],
    ['https://example.com/C%2B%2B.pdf', undefined, 'C++.pdf'],
    ['https://example.com/manual.pdf?type=application/pdf', undefined, 'manual.pdf'],
    ['https://example.com/manual.pdf?token=%FF', undefined, 'manual.pdf'],
    ['https://example.com/manual%FF.pdf', undefined, 'manual%FF.pdf'],
    ['https://example.com/one%5Cpart.pdf', undefined, 'one\\part.pdf'],
    ['https://example.com/two%5Cpart.pdf', undefined, 'two\\part.pdf'],
  ])('uses a clean URL fallback for %s while preserving resolved filename %s', async (url, resolvedFilename, name) => {
    mockPartialMD5.mockResolvedValue('pdf-hash');
    setupMockPdfDoc();
    const web = new WebAppService();
    const fetcher = vi.fn().mockResolvedValue(
      new Response(null, {
        headers: { 'content-length': '3', 'content-type': 'application/pdf' },
      }),
    );
    const file = await web.fs.openFile(url, 'None', resolvedFilename, fetcher);
    service.getFs().openFile.mockResolvedValue(file);

    const book = await service.importBook(url, []);
    const title = name.slice(0, -4);
    expect(book).toMatchObject({
      originalFilename: name,
      title,
      metaHash: getMetadataHash(PDF_METADATA, title.replace(/\\/g, '/').split('/').pop()),
    });
  });

  it('keeps decoded URL slashes in the displayed import filename', async () => {
    const web = new WebAppService();
    const fetcher = vi.fn().mockResolvedValue(
      new Response(null, {
        headers: { 'content-length': '3', 'content-type': 'application/pdf' },
      }),
    );
    for (const prefix of ['one', 'two']) {
      const url = `https://example.com/${prefix}%2Fpart.pdf`;
      const file = await web.fs.openFile(url, 'None', undefined, fetcher);
      service.getFs().openFile.mockResolvedValue(file);
      mockPartialMD5.mockResolvedValue(`pdf-${prefix}`);
      setupMockPdfDoc();

      const book = await service.importBook(url, []);

      expect(book).toMatchObject({
        originalFilename: `${prefix}/part.pdf`,
        title: `${prefix}/part`,
        metaHash: getMetadataHash(PDF_METADATA, 'part'),
      });
    }
  });

  it('uses the existing metadata hash calculation for an extensionless PDF', async () => {
    mockPartialMD5.mockResolvedValue('pdf-download');
    setupMockPdfDoc();
    const book = await service.importBook(new File(['pdf'], 'download'), []);
    expect(book).toMatchObject({
      hash: 'pdf-download',
      title: 'download',
      originalFilename: 'download',
      metaHash: getMetadataHash(PDF_METADATA, 'download'),
    });
  });

  it('keeps a legacy PDF metadata hash and its batch index unchanged', async () => {
    const legacyHash = getMetadataHash(PDF_METADATA, 'download');
    const legacy: Book = {
      hash: 'legacy-pdf',
      format: 'PDF',
      title: 'download',
      sourceTitle: PDF_METADATA.title,
      author: PDF_METADATA.author,
      metadata: PDF_METADATA,
      metaHash: legacyHash,
      createdAt: 1,
      updatedAt: 1,
    };
    const books = [legacy];
    const lookupIndex = buildBookLookupIndex(books);
    mockPartialMD5.mockResolvedValue('legacy-pdf');
    setupMockPdfDoc();
    await service.importBook(new File(['pdf'], 'download'), books, { lookupIndex });

    expect(legacy.metaHash).toBe(legacyHash);
    expect(lookupIndex.byMetaKey.get(`${legacyHash}:PDF`)).toEqual([legacy]);
    expect(books.filter((book) => !book.deletedAt)).toHaveLength(1);
    expect(legacy.hash).toBe('legacy-pdf');
    expect(service.getFs().removeDir).not.toHaveBeenCalled();
  });

  it('keeps PDF title and hashes when its managed filename is sanitized', async () => {
    const books: Book[] = [];
    mockPartialMD5.mockResolvedValue('untitled-download');
    setupMockPdfDoc({ ...PDF_METADATA, title: '' });
    const book = await service.importBook(new File(['pdf'], 'download?rev1'), books);
    const originalMetaHash = book!.metaHash;
    const originalTitle = book!.title;

    setupMockPdfDoc({ ...PDF_METADATA, title: '' });
    service.getFs().openFile.mockResolvedValue(new File(['pdf'], 'download_rev1.pdf'));
    const reimported = await service.importBook(
      '/library/Books/untitled-download/download_rev1.pdf',
      books,
    );
    expect(reimported!.title).toEqual(originalTitle);
    expect(reimported!.metaHash).toBe(originalMetaHash);
    expect(reimported!.originalFilename).toBe('download?rev1');
  });

  it('saves the resolved Android provider name instead of the opaque content URI', async () => {
    mockPartialMD5.mockResolvedValue('pdf-hash');
    setupMockPdfDoc();
    service.getFs().openFile.mockResolvedValue(new File(['pdf'], 'Original Manual.pdf'));

    const book = await service.importBook(
      'content://com.android.providers.downloads.documents/document/7421',
      [],
    );

    expect(book).toMatchObject({
      originalFilename: 'Original Manual.pdf',
      title: 'Original Manual',
      metaHash: getMetadataHash(PDF_METADATA, 'Original Manual'),
    });
  });

  it('preserves the unmodified basename before removing a download duplicate marker', async () => {
    mockPartialMD5.mockResolvedValue('pdf-hash');
    setupMockPdfDoc();

    const book = await service.importBook(new File(['pdf'], 'manual.pdf (1)'), []);

    expect(book).toMatchObject({ originalFilename: 'manual.pdf (1)', title: 'manual' });
  });

  // Issue #7313: web-novel downloaders save each chapter as its own HTML file
  // carrying the book's title and author, so metadata alone merges chapters.
  it('imports HTML chapters with identical metadata as separate books', async () => {
    const books: Book[] = [];
    for (const name of ['0001.html', '0002.htm']) {
      mockPartialMD5.mockResolvedValue(`html-${name}`);
      mockOpen.mockResolvedValue({
        book: { metadata: { ...PDF_METADATA }, getCover: vi.fn().mockResolvedValue(null) },
        format: 'HTML',
      });
      const book = await service.importBook(new File(['chapter'], name), books);
      expect(book!.metaHash).toBe(getMetadataHash(PDF_METADATA, name.replace(/\..*$/, '')));
    }
    expect(books.filter((b) => !b.deletedAt)).toHaveLength(2);
  });

  it('salts the metaHash when re-importing an HTML book that has none', async () => {
    const books: Book[] = [makeBook({ hash: 'html-old', format: 'HTML' })];
    mockPartialMD5.mockResolvedValue('html-old');
    mockOpen.mockResolvedValue({
      book: { metadata: { ...PDF_METADATA }, getCover: vi.fn().mockResolvedValue(null) },
      format: 'HTML',
    });

    const book = await service.importBook(new File(['chapter'], '0003.html'), books);

    expect(book!.metaHash).toBe(getMetadataHash(PDF_METADATA, '0003'));
  });

  it('refreshBookMetadata preserves the salted metaHash for HTML', async () => {
    const book = makeBook({ hash: 'html-hash', format: 'HTML', metaHash: 'salted-import-hash' });
    const fs = service.getFs();
    fs.exists.mockResolvedValue(true);
    fs.openFile.mockResolvedValue(new File(['html'], 'Test Book.html'));
    mockOpen.mockResolvedValue({
      book: { metadata: { ...PDF_METADATA }, getCover: vi.fn().mockResolvedValue(null) },
      format: 'HTML',
    });

    await refreshBookMetadata(fs as unknown as Parameters<typeof refreshBookMetadata>[0], book);

    expect(book.metaHash).toBe('salted-import-hash');
  });

  describe('comic series from the file name (#9239)', () => {
    const openComic = (series?: { name: string; position: string }) =>
      mockOpen.mockImplementation(async () => ({
        format: 'CBZ',
        book: {
          metadata: { title: 'comic', author: '', language: 'en', belongsTo: series && { series } },
          getCover: vi.fn().mockResolvedValue(null),
        },
      }));
    const importComic = (name: string, books: Book[] = []) => {
      mockPartialMD5.mockResolvedValue('comic-hash');
      return service.importBook(new File(['comic'], name), books);
    };

    it('fills in the series, volume and chapter when the archive names none', async () => {
      openComic();
      const book = await importComic('Night Rail Vol. 1 Ch. 5.cbz');
      expect(book!.metadata).toMatchObject({
        series: 'Night Rail',
        seriesIndex: 5,
        belongsTo: { series: { name: 'Night Rail', volume: '1', position: '5' } },
      });
    });

    it('keeps the series the archive names', async () => {
      openComic({ name: 'Ink Harbor', position: '12a' });
      const book = await importComic('Night Rail Vol. 1 Ch. 5.cbz');
      expect(book!.metadata).toMatchObject({ series: 'Ink Harbor', seriesIndex: 12 });
    });

    it.each([
      ['the stored file name', 'Paper Moon 100.cbz', 100],
      ['the file itself when an older row has no name', undefined, 7],
    ])('reads %s on import and on Refresh Metadata', async (_label, originalFilename, index) => {
      openComic();
      const books = [(await importComic('Paper Moon 100.cbz'))!];
      books[0]!.originalFilename = originalFilename;

      const book = (await importComic('Paper Moon 007.cbz', books))!;
      expect(book.metadata).toMatchObject({ series: 'Paper Moon', seriesIndex: index });

      const fs = service.getFs();
      fs.exists.mockResolvedValue(true);
      fs.openFile.mockResolvedValue(new File(['comic'], 'Paper Moon 007.cbz'));
      await refreshBookMetadata(fs as unknown as Parameters<typeof refreshBookMetadata>[0], book);
      expect(book.metadata).toMatchObject({ series: 'Paper Moon', seriesIndex: index });
    });
  });

  it("refreshBookMetadata keeps the book's own KOSync file name (#7864)", async () => {
    const book = makeBook({
      hash: 'epub-hash',
      metadata: { ...PDF_METADATA, kosyncFilename: 'Author - Title.epub' },
    });
    const fs = service.getFs();
    fs.exists.mockResolvedValue(true);
    fs.openFile.mockResolvedValue(new File(['epub'], 'Test Book.epub'));
    mockOpen.mockResolvedValue({
      book: { metadata: { ...PDF_METADATA }, getCover: vi.fn().mockResolvedValue(null) },
      format: 'EPUB',
    });

    await refreshBookMetadata(fs as unknown as Parameters<typeof refreshBookMetadata>[0], book);

    expect(book.metadata?.kosyncFilename).toBe('Author - Title.epub');
  });

  it.each([
    [
      'BookOrbit',
      {
        bookOrbitSource: 'bookorbit:ebook:7:70',
        bookOrbitFileHash: 'newer-hash',
        bookOrbitHasAudiobook: true,
        bookOrbitSeen: { status: null, size: 1000 },
        bookOrbitUpdate: true,
      },
    ],
    ['Grimmory', { grimmorySource: 'grimmory:book:7', grimmorySeen: { kb: 1, size: 1000 } }],
    [
      'Audiobookshelf',
      {
        absSource: 'abs://server/item',
        absMediaType: 'ebook' as const,
        absDuration: 60,
        absFileHash: 'file-hash',
      },
    ],
  ])('refreshBookMetadata keeps the link to the book on %s (#10326)', async (_server, link) => {
    const book = makeBook({
      hash: 'epub-hash',
      metadata: { ...PDF_METADATA, publisher: 'Old', ...link },
    });
    const fs = service.getFs();
    fs.exists.mockResolvedValue(true);
    fs.openFile.mockResolvedValue(new File(['epub'], 'Test Book.epub'));
    mockOpen.mockResolvedValue({
      book: {
        metadata: { ...PDF_METADATA, publisher: 'New' },
        getCover: vi.fn().mockResolvedValue(null),
      },
      format: 'EPUB',
    });

    await refreshBookMetadata(fs as unknown as Parameters<typeof refreshBookMetadata>[0], book);

    expect(book.metadata).toMatchObject({ publisher: 'New', ...link });
  });

  describe("Refresh Metadata on a catalog's book", () => {
    const FILE_METADATA = {
      title: 'File Title',
      author: 'File Author',
      language: 'en',
      publisher: 'File Press',
      subject: ['File Subject'],
      identifier: 'urn:isbn:9780316769488',
      belongsTo: { series: { name: 'File Series', position: '9', total: '12' } },
    };
    const openFile = (metadata = FILE_METADATA) =>
      mockOpen.mockImplementation(async () => ({
        format: 'EPUB',
        book: { metadata: structuredClone(metadata), getCover: vi.fn().mockResolvedValue(null) },
      }));
    const refresh = async (book: Book) => {
      const fs = service.getFs();
      fs.exists.mockResolvedValue(true);
      fs.openFile.mockResolvedValue(new File(['epub'], 'Test Book.epub'));
      await refreshBookMetadata(fs as unknown as Parameters<typeof refreshBookMetadata>[0], book);
    };
    const importFile = async (books: Book[] = []) => {
      mockPartialMD5.mockResolvedValue('catalog-hash');
      return (await service.importBook(new File(['epub'], 'Test Book.epub'), books))!;
    };
    // The library is stored and synced as JSON.
    const reload = (book: Book): Book => JSON.parse(JSON.stringify(book));

    it('merges the feed and the file again, as the download did', async () => {
      openFile();
      const downloaded = await importFile();
      applyOPDSMetadata(downloaded, {
        title: 'Feed Title',
        language: 'fr',
        subject: ['Feed Subject'],
        series: 'Feed Series',
        identifier: 'urn:uuid:feed-entry',
      });

      const book = reload(downloaded);
      book.title = 'My Title';
      await refresh(book);
      await refresh(book);

      expect(book.metadata).toMatchObject({
        title: 'Feed Title',
        author: 'File Author',
        publisher: 'File Press',
        subject: ['Feed Subject'],
        series: 'Feed Series',
        isbn: '9780316769488',
      });
      expect(reload(book).metadata).toEqual(reload(downloaded).metadata);
      expect(book.primaryLanguage).toBe('fr');
      expect(book.metaHash).toBe(downloaded.metaHash);
      expect(book.title).toBe('My Title');
    });

    it("keeps the feed's series over the one in a comic's file name", async () => {
      mockOpen.mockImplementation(async () => ({
        format: 'CBZ',
        book: {
          metadata: { title: 'comic', author: '', language: 'en' },
          getCover: vi.fn().mockResolvedValue(null),
        },
      }));
      mockPartialMD5.mockResolvedValue('comic-hash');
      const book = (await service.importBook(new File(['comic'], 'Night Rail 005.cbz'), []))!;
      expect(book.metadata).toMatchObject({ series: 'Night Rail', seriesIndex: 5 });
      applyOPDSMetadata(book, { series: 'Feed Series', seriesIndex: 2 });

      await refresh(book);

      expect(book.metadata).toMatchObject({ series: 'Feed Series', seriesIndex: 2 });
      expect(book.metadata?.belongsTo?.series).toBeUndefined();
    });

    it("picks up the file's changes in the fields the feed does not send", async () => {
      openFile();
      const book = await importFile();
      applyOPDSMetadata(book, { subject: ['Feed Subject'] });

      openFile({ ...FILE_METADATA, publisher: 'New Press', subject: ['New Subject'] });
      await refresh(book);

      expect(book.metadata).toMatchObject({
        publisher: 'New Press',
        subject: ['Feed Subject'],
        series: 'File Series',
        seriesIndex: 9,
      });
    });

    it('keeps the fields edited in Book Details, over the feed and the file', async () => {
      openFile();
      const book = await importFile();
      applyOPDSMetadata(book, { subject: ['Feed Subject'], description: 'Feed description' });
      book.metadata = markMetadataEdits(book.metadata!, {
        ...book.metadata!,
        title: 'My Title',
        language: 'fr',
        subject: ['My Subject'],
        publisher: '',
      });

      openFile({ ...FILE_METADATA, publisher: 'New Press' });
      const refreshed = reload(book);
      await refresh(refreshed);
      await refresh(refreshed);

      expect(refreshed.metadata).toMatchObject({
        title: 'My Title',
        subject: ['My Subject'],
        publisher: '',
        // Not edited: the feed's and the file's.
        description: 'Feed description',
        author: 'File Author',
        series: 'File Series',
        seriesIndex: 9,
        // What each edit now replaces.
        original: {
          title: 'File Title',
          language: 'en',
          subject: ['Feed Subject'],
          publisher: 'New Press',
        },
      });
      expect(refreshed.primaryLanguage).toBe('fr');
      expect(refreshed.metaHash).toBe(book.metaHash);
    });

    it("does not number an edited series with the file's index", async () => {
      openFile();
      const book = await importFile();
      book.metadata = markMetadataEdits(book.metadata!, {
        ...book.metadata!,
        series: 'My Series',
        seriesIndex: undefined,
        seriesTotal: undefined,
      });
      const refreshed = reload(book);
      await refresh(refreshed);
      expect(refreshed.metadata?.series).toBe('My Series');
      expect(refreshed.metadata?.seriesIndex).toBeUndefined();
      expect(refreshed.metadata?.seriesTotal).toBeUndefined();
    });

    it('forgets the feed once the book is imported again from a file', async () => {
      openFile();
      const books = [await importFile()];
      applyOPDSMetadata(books[0]!, { series: 'Feed Series' });

      const book = await importFile(books);
      await refresh(book);

      expect(book.metadata).toMatchObject({ series: 'File Series', seriesIndex: 9 });
    });
  });

  it.each([
    ['no title', ''],
    ['its file name for a title', 'My: File.epub'],
  ])('refreshBookMetadata names a file with %s after the file, as the import does', async (_label, title) => {
    mockOpen.mockImplementation(async () => ({
      book: { metadata: { ...PDF_METADATA, title }, getCover: vi.fn().mockResolvedValue(null) },
      format: 'EPUB',
    }));
    mockPartialMD5.mockResolvedValue('untitled-hash');
    const book = (await service.importBook(new File(['epub'], 'My: File.epub'), []))!;
    expect(book.metadata?.title).toBe('My: File');
    const { metaHash } = book;

    const fs = service.getFs();
    fs.exists.mockResolvedValue(true);
    // The stored copy's name leaves out characters a file system refuses.
    fs.openFile.mockResolvedValue(new File(['epub'], 'My_ File.epub'));
    await refreshBookMetadata(fs as unknown as Parameters<typeof refreshBookMetadata>[0], book);

    expect(book.metadata?.title).toBe('My: File');
    expect(book.metaHash).toBe(metaHash);
  });

  it("refreshBookMetadata keeps the ISBN in the file's identifier, as the import does", async () => {
    const metadata = { ...PDF_METADATA, identifier: 'urn:isbn:9780316769488' };
    mockOpen.mockImplementation(async () => ({
      book: { metadata: { ...metadata }, getCover: vi.fn().mockResolvedValue(null) },
      format: 'EPUB',
    }));
    mockPartialMD5.mockResolvedValue('isbn-hash');
    const book = (await service.importBook(new File(['epub'], 'Test Book.epub'), []))!;
    expect(book.metadata?.isbn).toBe('9780316769488');

    const fs = service.getFs();
    fs.exists.mockResolvedValue(true);
    fs.openFile.mockResolvedValue(new File(['epub'], 'Test Book.epub'));
    await refreshBookMetadata(fs as unknown as Parameters<typeof refreshBookMetadata>[0], book);

    expect(book.metadata?.isbn).toBe('9780316769488');
  });

  it('refreshBookMetadata preserves the salted metaHash for PDFs', async () => {
    // The original filename is lost after import (files are stored under the
    // metadata title), so re-parsing the file cannot reproduce the salt and
    // must keep the metaHash stamped at import time.
    const book = makeBook({
      hash: 'pdf-hash-1',
      format: 'PDF' as Book['format'],
      metaHash: 'salted-import-hash',
    });

    const fs = service.getFs();
    fs.exists.mockResolvedValue(true);
    fs.openFile.mockResolvedValue(new File(['pdf'], 'Test Book.pdf'));
    setupMockPdfDoc();

    const refreshed = await refreshBookMetadata(
      fs as unknown as Parameters<typeof refreshBookMetadata>[0],
      book,
    );

    expect(refreshed).toBe(true);
    expect(book.metaHash).toBe('salted-import-hash');
  });
});

describe('importBook with BookLookupIndex', () => {
  let service: TestAppService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new TestAppService();
    const fs = service.getFs();
    fs.exists.mockResolvedValue(false);
    fs.createDir.mockResolvedValue(undefined);
    fs.writeFile.mockResolvedValue(undefined);
    fs.removeDir.mockResolvedValue(undefined);
    fs.readFile.mockResolvedValue('{}');
  });

  it('updates the lookup index after a successful new-book import', async () => {
    const books: Book[] = [];
    const lookupIndex = buildBookLookupIndex(books);

    mockPartialMD5.mockResolvedValue('imported-hash');
    setupMockBookDoc();

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    const result = await service.importBook(mockFile, books, { lookupIndex });

    expect(result).not.toBeNull();
    expect(result?.hash).toBe('imported-hash');
    // The lookup index must contain the freshly imported book
    expect(lookupIndex.byHash.get('imported-hash')).toBe(result);
    if (result?.metaHash) {
      const key = `${result.metaHash}:${result.format}`;
      expect(lookupIndex.byMetaKey.get(key)).toContain(result);
    }
  });

  it('finds existing book via lookup index without scanning books array', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);
    const existingBook = makeBook({ hash: 'existing', metaHash });
    // Pass an EMPTY books array but a lookup index that already contains the book.
    // If the implementation falls back to books.find(), it will fail to find the
    // existing book and create a new one. If it consults the lookup index, it
    // will discover the existing book and update it.
    const books: Book[] = [];
    const lookupIndex = buildBookLookupIndex([existingBook]);

    mockPartialMD5.mockResolvedValue('existing'); // same hash as existing
    setupMockBookDoc();

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    const result = await service.importBook(mockFile, books, { lookupIndex });

    // Should reuse the existing book object via lookup index
    expect(result).toBe(existingBook);
  });

  it('buildBookLookupIndex skips deleted and url-backed books in byFilePath', async () => {
    const inPlaceBook = makeBook({
      hash: 'a',
      filePath: '/lib/a.epub',
    });
    const deletedBook = makeBook({
      hash: 'b',
      filePath: '/lib/b.epub',
      deletedAt: Date.now(),
    });
    const urlBook = makeBook({ hash: 'c', filePath: 'https://example.com/c.epub' });

    const lookupIndex = buildBookLookupIndex([inPlaceBook, deletedBook, urlBook], 'linux');

    expect(lookupIndex.byFilePath.get('/lib/a.epub')).toBe(inPlaceBook);
    expect(lookupIndex.byFilePath.has('/lib/b.epub')).toBe(false);
    expect(lookupIndex.byFilePath.has('https://example.com/c.epub')).toBe(false);
  });
});

// Issue #5959: AO3 serves calibre-built EPUBs, and calibre mints a fresh random
// dc:identifier uuid on every export. Re-importing the same work after an update
// therefore misses both the partialMD5 and the metaHash lookup, and the reader
// ends up with two library entries instead of an updated one.
describe('importBook volatile-identifier dedup (issue #5959)', () => {
  let service: TestAppService;

  const AO3_TITLE = 'The Amazing Traveling Circus Part 2 - The Golden Butterfly';
  const metadataWithUuid = (uuid: string) => ({
    title: AO3_TITLE,
    author: 'KicsterAsh',
    language: 'en',
    identifier: uuid,
    altIdentifier: `urn:uuid:${uuid}`,
  });

  const OLD_METADATA = metadataWithUuid('08bc8344-c0c9-485c-afcb-c15202570205');
  const NEW_METADATA = metadataWithUuid('d559a18b-88fa-4560-9f1d-4922e2471ba4');

  beforeEach(() => {
    vi.clearAllMocks();
    service = new TestAppService();
    const fs = service.getFs();
    fs.exists.mockResolvedValue(false);
    fs.createDir.mockResolvedValue(undefined);
    fs.writeFile.mockResolvedValue(undefined);
    fs.removeDir.mockResolvedValue(undefined);
    fs.readFile.mockResolvedValue('{}');
  });

  it('updates the existing book when the re-download only re-mints the uuid', async () => {
    const existingBook = makeBook({
      hash: 'old-file-hash',
      title: AO3_TITLE,
      sourceTitle: AO3_TITLE,
      author: 'KicsterAsh',
      metaHash: getMetadataHash(OLD_METADATA),
      metadata: OLD_METADATA,
    });
    const books: Book[] = [existingBook];

    mockPartialMD5.mockResolvedValue('new-file-hash');
    setupMockBookDoc(NEW_METADATA);

    const result = await service.importBook(
      new File(['updated fic'], 'The_Amazing_Traveling.epub', { type: 'application/epub+zip' }),
      books,
    );

    expect(result).toBe(existingBook);
    expect(books.filter((b) => !b.deletedAt)).toHaveLength(1);
    expect(existingBook.hash).toBe('new-file-hash');
    expect(existingBook.metaHash).toBe(getMetadataHash(NEW_METADATA));
    expect(existingBook.metadata).toEqual(NEW_METADATA);
  });

  it('matches through the lookup index used by batch imports', async () => {
    const existingBook = makeBook({
      hash: 'old-file-hash',
      title: AO3_TITLE,
      author: 'KicsterAsh',
      metaHash: getMetadataHash(OLD_METADATA),
      metadata: OLD_METADATA,
    });
    const books: Book[] = [existingBook];
    const lookupIndex = buildBookLookupIndex(books);

    mockPartialMD5.mockResolvedValue('new-file-hash');
    setupMockBookDoc(NEW_METADATA);

    const result = await service.importBook(
      new File(['updated fic'], 'The_Amazing_Traveling.epub', { type: 'application/epub+zip' }),
      books,
      { lookupIndex },
    );

    expect(result).toBe(existingBook);
    expect(books.filter((b) => !b.deletedAt)).toHaveLength(1);
  });

  it('re-importing an older build retires the newer one even though the uuid differs', async () => {
    const liveBook = makeBook({
      hash: 'new-file-hash',
      title: AO3_TITLE,
      author: 'KicsterAsh',
      metaHash: getMetadataHash(NEW_METADATA),
      metadata: NEW_METADATA,
    });
    const tombstone = makeBook({
      hash: 'old-file-hash',
      title: AO3_TITLE,
      author: 'KicsterAsh',
      metaHash: getMetadataHash(OLD_METADATA),
      metadata: OLD_METADATA,
      deletedAt: Date.now() - 5000,
    });
    const books: Book[] = [liveBook, tombstone];
    const lookupIndex = buildBookLookupIndex(books);

    mockPartialMD5.mockResolvedValue('old-file-hash');
    setupMockBookDoc(OLD_METADATA);

    const result = await service.importBook(
      new File(['older fic'], 'The_Amazing_Traveling.epub', { type: 'application/epub+zip' }),
      books,
      { lookupIndex },
    );

    expect(result).toBe(tombstone);
    expect(tombstone.deletedAt).toBeNull();
    expect(liveBook.deletedAt).toBeTruthy();
    expect(books.filter((b) => !b.deletedAt)).toHaveLength(1);
  });

  describe('when the library shows another title or author than the file', () => {
    /** The book as its first import left it, then changed by `change`. */
    const importedThen = async (change: (book: Book) => void | Promise<void>) => {
      const books: Book[] = [];
      mockPartialMD5.mockResolvedValue('old-file-hash');
      setupMockBookDoc(OLD_METADATA);
      const file = new File(['fic'], 'The_Amazing_Traveling.epub');
      const book = (await service.importBook(file, books))!;
      await change(book);
      return { book, books };
    };
    const edit = (book: Book, changes: Partial<BookMetadata>) => {
      book.metadata = markMetadataEdits(book.metadata!, { ...book.metadata!, ...changes });
      book.title = formatTitle(book.metadata.title);
      book.author = formatAuthors(book.metadata.author);
    };
    const refresh = async (book: Book) => {
      const fs = service.getFs();
      fs.openFile.mockResolvedValue(new File(['fic'], 'fic.epub'));
      fs.exists.mockResolvedValue(true);
      await refreshBookMetadata(fs as unknown as Parameters<typeof refreshBookMetadata>[0], book);
      fs.exists.mockResolvedValue(false);
    };
    const importUpdate = (books: Book[], useIndex: boolean, metadata = NEW_METADATA) => {
      mockPartialMD5.mockResolvedValue('new-file-hash');
      setupMockBookDoc(metadata);
      return service.importBook(
        new File(['updated fic'], 'The_Amazing_Traveling.epub'),
        books,
        useIndex ? { lookupIndex: buildBookLookupIndex(books) } : {},
      );
    };
    const live = (books: Book[]) => books.filter((b) => !b.deletedAt);
    const feed = { title: 'Circus, Part 2', author: 'Ash, Kicster', identifier: 'tag:feed,2' };

    it.each([
      ['edited', (book: Book) => edit(book, { title: 'Circus 2', author: 'Kicster Ash' })],
      ['set by the catalog', (book: Book) => applyOPDSMetadata(book, feed)],
      [
        'set by the catalog, refreshed and edited',
        async (book: Book) => {
          applyOPDSMetadata(book, feed);
          await refresh(book);
          edit(book, { title: 'Circus 2' });
        },
      ],
      [
        'edited before edits were recorded',
        (book: Book) => {
          book.metadata = { ...book.metadata!, title: 'Circus 2' };
        },
      ],
    ])('updates a book whose details were %s', async (_label, change) => {
      for (const useIndex of [false, true]) {
        const { book, books } = await importedThen(change);
        expect(await importUpdate(books, useIndex)).toBe(book);
        expect(live(books)).toHaveLength(1);
      }
    });

    it('keeps the edits when a newer export updates the book', async () => {
      const mine = { title: 'Circus 2', author: 'Kicster Ash', series: 'Circus', seriesIndex: 2 };
      const { book, books } = await importedThen((b) => edit(b, mine));
      await importUpdate(books, true, { ...NEW_METADATA, language: 'fr' });

      expect(book).toMatchObject({
        hash: 'new-file-hash',
        title: 'Circus 2',
        author: 'Kicster Ash',
      });
      expect(book).toMatchObject({ sourceTitle: AO3_TITLE, primaryLanguage: 'fr' });
      expect(book.metadata).toMatchObject({ ...mine, language: 'fr' });
      expect(book.metadata!.original).toMatchObject({ title: AO3_TITLE, author: 'KicsterAsh' });
    });

    it('keeps the edits when the newer export is downloaded from the catalog', async () => {
      const mine = { title: 'Circus 2', description: 'My notes' };
      const { book, books } = await importedThen((b) => {
        applyOPDSMetadata(b, feed);
        edit(b, mine);
      });
      await importUpdate(books, true);
      applyOPDSMetadata(book, { ...feed, title: 'Circus, Part Two', subject: ['Fair'] });

      expect(book).toMatchObject({ title: 'Circus 2', author: 'Ash, Kicster' });
      expect(book.metadata).toMatchObject({ ...mine, subject: ['Fair'] });
      // What a reset puts back: the catalog's title, and no description.
      expect(book.metadata!.original).toEqual({ title: 'Circus, Part Two', description: null });
      expect(await importUpdate(books, true)).toBe(book);
    });

    it('drops the edits when the same file is imported again', async () => {
      const { book, books } = await importedThen((b) => edit(b, { title: 'Circus 2' }));
      mockPartialMD5.mockResolvedValue('old-file-hash');
      expect(await service.importBook(new File(['fic'], 'fic.epub'), books)).toBe(book);
      expect(book.title).toBe(AO3_TITLE);
      expect(book.metadata).toEqual(OLD_METADATA);
    });

    it.each([
      ['', (book: Book, title: string) => edit(book, { title })],
      [
        ' before edits were recorded',
        (book: Book, title: string) => {
          book.metadata = { ...book.metadata!, title };
        },
      ],
    ])('does not take over a book that was only renamed to the title of the new file%s', async (_label, rename) => {
      const other = { ...NEW_METADATA, title: 'A Completely Different Fic' };
      for (const useIndex of [false, true]) {
        const { book, books } = await importedThen((book) => rename(book, other.title));
        expect(await importUpdate(books, useIndex, other)).not.toBe(book);
        expect(live(books)).toHaveLength(2);
      }
    });

    it.each([
      ['the library', refresh],
      [
        'Book Details, which saves the metadata alone',
        async (book: Book) => {
          const refreshed = { ...book };
          await refresh(refreshed);
          Object.assign(book, getBookWithUpdatedMetadata(book, { ...refreshed.metadata! }));
        },
      ],
    ])('does not take over a book by the title its file had before a refresh from %s', async (_label, refreshFrom) => {
      const retitle = async (book: Book) => {
        setupMockBookDoc({ ...OLD_METADATA, title: 'The Final Title' });
        await refreshFrom(book);
      };
      for (const useIndex of [false, true]) {
        const { book, books } = await importedThen(retitle);
        expect(book.metadata!.title).toBe('The Final Title');
        expect(await importUpdate(books, useIndex)).not.toBe(book);
        expect(live(books)).toHaveLength(2);
      }
    });

    it("does not pair the file's title with an author edited before edits were recorded", async () => {
      const other = { ...NEW_METADATA, author: 'Another Author' };
      const editBoth = (book: Book) => {
        book.metadata = { ...book.metadata!, title: 'Circus 2', author: other.author };
      };
      for (const useIndex of [false, true]) {
        const { book, books } = await importedThen(editBoth);
        expect(await importUpdate(books, useIndex, other)).not.toBe(book);
        expect(live(books)).toHaveLength(2);
      }
    });

    it('keeps both books when one batch brings the shown title and the title in the file', async () => {
      const { book, books } = await importedThen((book) => {
        book.metadata = { ...book.metadata!, title: 'Circus 2' };
      });
      const lookupIndex = buildBookLookupIndex(books);
      const add = (title: string, uuid: string) => {
        mockPartialMD5.mockResolvedValue(`hash-${uuid}`);
        setupMockBookDoc({ ...metadataWithUuid(uuid), title });
        return service.importBook(new File(['fic'], 'fic.epub'), books, { lookupIndex });
      };
      const other = await add('Circus 2', '1b0e0f9c-3d0c-4d0e-9c55-0d5f0a6f1c11');
      expect(other).not.toBe(book);
      expect(await add(AO3_TITLE, '2c1f1a0d-4e1d-4e1f-8d66-1e6a1b7a2d22')).toBe(book);
      expect(await add('Circus 2', '3d2a2b1e-5f2e-4f2a-9e77-2f7b2c8b3e33')).toBe(other);
      expect(live(books)).toHaveLength(2);
    });
  });

  it('keeps different works apart even when both carry a random uuid', async () => {
    const otherMetadata = { ...NEW_METADATA, title: 'A Completely Different Fic' };
    const existingBook = makeBook({
      hash: 'old-file-hash',
      title: AO3_TITLE,
      author: 'KicsterAsh',
      metaHash: getMetadataHash(OLD_METADATA),
      metadata: OLD_METADATA,
    });
    const books: Book[] = [existingBook];

    mockPartialMD5.mockResolvedValue('other-file-hash');
    setupMockBookDoc(otherMetadata);

    const result = await service.importBook(
      new File(['another fic'], 'other.epub', { type: 'application/epub+zip' }),
      books,
    );

    expect(result).not.toBe(existingBook);
    expect(books.filter((b) => !b.deletedAt)).toHaveLength(2);
  });

  // The reporter of #5959 had set their own cover art on the book. The merge
  // re-keys the row to the incoming file's hash directory and retires the old
  // one, so a cover the user chose has to travel with it.
  it('carries a cover the user chose across the merge', async () => {
    const existingBook = makeBook({
      hash: 'old-file-hash',
      title: AO3_TITLE,
      author: 'KicsterAsh',
      metaHash: getMetadataHash(OLD_METADATA),
      metadata: OLD_METADATA,
      coverUpdatedAt: Date.now() - 60000,
    });
    const books: Book[] = [existingBook];
    const fs = service.getFs();
    const present = new Set<string>(['old-file-hash/cover.png']);
    fs.exists.mockImplementation(async (path: string) => present.has(path));
    fs.copyFile.mockImplementation(async (_src: string, _sb: string, dst: string) => {
      present.add(dst);
    });
    fs.writeFile.mockImplementation(async (path: string) => {
      present.add(path);
    });

    mockPartialMD5.mockResolvedValue('new-file-hash');
    mockOpen.mockResolvedValue({
      book: {
        metadata: NEW_METADATA,
        getCover: vi.fn().mockResolvedValue(new Blob(['embedded'], { type: 'image/png' })),
      },
      format: 'EPUB',
    });

    await service.importBook(
      new File(['updated fic'], 'The_Amazing_Traveling.epub', { type: 'application/epub+zip' }),
      books,
    );

    expect(fs.copyFile).toHaveBeenCalledWith(
      'old-file-hash/cover.png',
      'Books',
      'new-file-hash/cover.png',
      'Books',
    );
    // ...and the file's own artwork must not overwrite the carried one.
    expect(fs.writeFile).not.toHaveBeenCalledWith(
      'new-file-hash/cover.png',
      'Books',
      expect.anything(),
    );
    expect(existingBook.coverImageUrl).toBe(await service.generateCoverImageUrl(existingBook));
  });

  // A cover that failed to upload has no `coverUpdatedAt` (#9772). Its recorded
  // hash can't tell either: file sync also leaves it when it pulls a peer's copy.
  it.each([
    ['carries a picked cover that failed to upload', 'picked-cover', 'picked-cover', true],
    ['replaces the original cover', 'original-cover', undefined, false],
    ["replaces a peer's copy of the original cover", 'peer-cover', undefined, false],
    ["replaces a peer's copy synced over a picked cover", 'peer-cover', 'picked-cover', false],
  ])('%s', async (_name, stored, pickedCoverHash, kept) => {
    const existingBook = makeBook({
      hash: 'old-file-hash',
      title: AO3_TITLE,
      author: 'KicsterAsh',
      metaHash: getMetadataHash(OLD_METADATA),
      metadata: OLD_METADATA,
      uploadedAt: Date.now() - 60000,
      coverHash: 'original-cover',
      pickedCoverHash,
    });
    const fs = service.getFs();
    const covers = new Map([['old-file-hash/cover.png', stored]]);
    fs.exists.mockImplementation(async (path: string) => covers.has(path));
    fs.openFile.mockImplementation(async (path: string) => covers.get(path));
    fs.copyFile.mockImplementation(async (src: string, _sb: string, dst: string) => {
      covers.set(dst, covers.get(src)!);
    });
    fs.writeFile.mockImplementation(async (path: string) => {
      covers.set(path, 'embedded-cover');
    });

    mockPartialMD5.mockImplementation(async (file: File | string) =>
      typeof file === 'string' ? file : 'new-file-hash',
    );
    mockOpen.mockResolvedValue({
      book: {
        metadata: NEW_METADATA,
        getCover: vi.fn().mockResolvedValue(new Blob(['embedded'], { type: 'image/png' })),
      },
      format: 'EPUB',
    });

    await service.importBook(
      new File(['updated fic'], 'The_Amazing_Traveling.epub', { type: 'application/epub+zip' }),
      [existingBook],
    );

    expect(existingBook.hash).toBe('new-file-hash');
    expect(covers.get('new-file-hash/cover.png')).toBe(kept ? stored : 'embedded-cover');
    // The recorded hash now matches the picked cover, so its clock has to tell.
    expect(existingBook.coverUpdatedAt).toEqual(kept ? expect.any(Number) : undefined);
  });

  it("lets the new file's own cover win when the user never chose one", async () => {
    const existingBook = makeBook({
      hash: 'old-file-hash',
      title: AO3_TITLE,
      author: 'KicsterAsh',
      metaHash: getMetadataHash(OLD_METADATA),
      metadata: OLD_METADATA,
    });
    const books: Book[] = [existingBook];
    const fs = service.getFs();
    const present = new Set<string>(['old-file-hash/cover.png']);
    fs.exists.mockImplementation(async (path: string) => present.has(path));
    fs.writeFile.mockImplementation(async (path: string) => {
      present.add(path);
    });

    mockPartialMD5.mockResolvedValue('new-file-hash');
    mockOpen.mockResolvedValue({
      book: {
        metadata: NEW_METADATA,
        getCover: vi.fn().mockResolvedValue(new Blob(['embedded'], { type: 'image/png' })),
      },
      format: 'EPUB',
    });

    await service.importBook(
      new File(['updated fic'], 'The_Amazing_Traveling.epub', { type: 'application/epub+zip' }),
      books,
    );

    expect(fs.copyFile).not.toHaveBeenCalledWith(
      'old-file-hash/cover.png',
      'Books',
      'new-file-hash/cover.png',
      'Books',
    );
    expect(fs.writeFile).toHaveBeenCalledWith(
      'new-file-hash/cover.png',
      'Books',
      expect.anything(),
    );
  });

  it('leaves the PDF filename rule from #5411 alone', async () => {
    const pdfMetadata = (uuid: string) => ({
      title: 'PowerPoint Presentation',
      author: 'Alice Author',
      language: 'en',
      altIdentifier: `urn:uuid:${uuid}`,
    });
    const setupMockPdfDoc = (metadata: Record<string, unknown>) => {
      mockOpen.mockResolvedValue({
        book: { metadata, getCover: vi.fn().mockResolvedValue(null) },
        format: 'PDF',
      });
    };
    const books: Book[] = [];

    mockPartialMD5.mockResolvedValue('pdf-hash-1');
    setupMockPdfDoc(pdfMetadata('4444dddd-4444-4444-8444-444444444444'));
    const first = await service.importBook(
      new File(['slides 1'], 'lecture-01.pdf', { type: 'application/pdf' }),
      books,
    );

    mockPartialMD5.mockResolvedValue('pdf-hash-2');
    setupMockPdfDoc(pdfMetadata('5555eeee-5555-4555-8555-555555555555'));
    const second = await service.importBook(
      new File(['slides 2'], 'lecture-02.pdf', { type: 'application/pdf' }),
      books,
    );

    expect(second).not.toBe(first);
    expect(books.filter((b) => !b.deletedAt)).toHaveLength(2);
  });

  // Issue #7150: an FB2's document-info id is a GUID its editor mints once for
  // the document and keeps across revisions, so it tells two FB2s with the
  // same title and author apart rather than marking a throwaway export.
  it('keeps two FB2 documents of the same title apart (issue #7150)', async () => {
    const fb2Metadata = (id: string) => ({
      title: 'Реквием для убийцы',
      author: [{ name: 'Джеймс Хэдли Чейз', sortAs: 'Чейз, Джеймс Хэдли' }],
      language: 'ru',
      identifier: id,
    });
    const setupMockFb2Doc = (metadata: Record<string, unknown>) => {
      mockOpen.mockResolvedValue({
        book: { metadata, getCover: vi.fn().mockResolvedValue(null) },
        format: 'FB2',
      });
    };
    const books: Book[] = [];
    const lookupIndex = buildBookLookupIndex(books);

    mockPartialMD5.mockResolvedValue('fb2-hash-1');
    setupMockFb2Doc(fb2Metadata('BBF748F5-2994-4DE2-B907-6C2B05324A92'));
    const first = await service.importBook(
      new File(['ocr 2012'], '041 1957 Реквием для убийцы.fb2'),
      books,
      { lookupIndex },
    );

    mockPartialMD5.mockResolvedValue('fb2-hash-2');
    setupMockFb2Doc(fb2Metadata('A75CD08C-B1D1-4F5C-BAEF-13EEAF130115'));
    const second = await service.importBook(
      new File(['fb tools 2006'], '041 1957 Реквием для убийцы 2.fb2'),
      books,
      { lookupIndex },
    );

    expect(second).not.toBe(first);
    expect(books.filter((b) => !b.deletedAt).map((b) => b.hash)).toEqual([
      'fb2-hash-1',
      'fb2-hash-2',
    ]);
  });
});

describe('importBook narration badge', () => {
  const importNarrated = async (audioBytes: number, books: Book[] = []) => {
    const service = new TestAppService();
    service.getFs().exists.mockResolvedValue(false);
    service.getFs().readFile.mockResolvedValue('{}');
    mockPartialMD5.mockResolvedValue(`narrated-${audioBytes}`);
    mockOpen.mockResolvedValue({
      format: 'EPUB',
      book: {
        metadata: { ...TEST_METADATA },
        getCover: vi.fn().mockResolvedValue(null),
        sections: [{ id: 'ch1.xhtml', mediaOverlay: { href: 'ch1.smil', id: 'smil1' } }],
        loadText: async () =>
          '<smil><body><par><text src="ch1.xhtml#s1"/><audio src="ch1.mp3" clipEnd="3s"/></par></body></smil>',
        loadBlob: vi.fn(),
        getSize: () => audioBytes,
      },
    });
    return service.importBook(new File(['book'], 'narrated.epub'), books);
  };

  it('marks a book that carries its recording, not one whose audio was stripped (#8598)', async () => {
    expect((await importNarrated(4096))!.hasNarration).toBe(true);
    expect((await importNarrated(0))!.hasNarration).toBeUndefined();
  });

  it('updates the badge of a book already in the library (#8598)', async () => {
    const books: Book[] = [];
    const row = await importNarrated(0, books);
    row!.hasNarration = true;

    // The same file again, then another edition of the same book.
    expect(await importNarrated(0, books)).toBe(row);
    expect(row!.hasNarration).toBeUndefined();
    expect(await importNarrated(4096, books)).toBe(row);
    expect(row!.hasNarration).toBe(true);
  });
});
