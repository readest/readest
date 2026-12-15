// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { SystemSettings } from '@/types/settings';

vi.mock('@/services/sync/cloudSyncProvider', () => ({
  isReadestCloudStorageActive: vi.fn(() => true),
}));

vi.mock('@/services/sync/syncCategories', () => ({
  isSyncCategoryEnabled: vi.fn(() => true),
}));

import { transferManager } from '@/services/transferManager';
import { queueOPDSBookUploads } from '@/services/opds/cloudUpload';
import { stripDeviceLocalFields } from '@/services/sync/file/wire';
import {
  canRemoveFromDeviceOnly,
  getBookContextMenuItemIds,
  selectDownloadableBooks,
} from '@/app/library/utils/libraryUtils';
import { uploadBook } from '@/services/cloudService';
import { FileSyncEngine } from '@/services/sync/file/engine';
import type { FileSyncProvider } from '@/services/sync/file/provider';
import type { LocalStore } from '@/services/sync/file/localStore';
import type { FileSystem } from '@/types/system';

const baseBook = (overrides: Partial<Book> = {}): Book => ({
  hash: 'hash-1',
  format: 'EPUB',
  title: 'Sample Book',
  author: 'Author',
  createdAt: 1000,
  updatedAt: 1000,
  ...overrides,
});

const opdsSource = (virtual: boolean) => ({
  catalogId: 'cat-1',
  catalogName: 'My Calibre',
  entryId: 'urn:book:1',
  acquisitionUrl: 'https://books.example.com/1.epub',
  mimeType: 'application/epub+zip',
  virtual,
});

describe('OPDS cloud sync separation and library utils', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('skips OPDS-backed books in queueOPDSBookUploads regardless of duplicate hash ordering', () => {
    const queueSpy = vi.spyOn(transferManager, 'queueUpload').mockReturnValue('tx-1');
    const plainBook = baseBook({ hash: 'plain-1', downloadedAt: 1000 });
    const opdsBackedBook = baseBook({
      hash: 'shared-hash',
      downloadedAt: 1000,
      opdsSource: opdsSource(false),
    });
    const plainSameHashAfter = baseBook({
      hash: 'shared-hash',
      downloadedAt: 1000,
    });
    const virtualBook = baseBook({
      hash: 'opds:abc',
      opdsSource: opdsSource(true),
    });

    // Even when a plain book with the same hash appears AFTER the OPDS-backed entry,
    // the hash must remain excluded from Readest Cloud uploads.
    queueOPDSBookUploads(true, {} as SystemSettings, [
      plainBook,
      opdsBackedBook,
      plainSameHashAfter,
      virtualBook,
    ]);
    vi.advanceTimersByTime(5000);

    expect(queueSpy).toHaveBeenCalledTimes(1);
    expect(queueSpy).toHaveBeenCalledWith(plainBook);
  });

  it('blocks OPDS-backed books directly in transferManager.queueUpload', () => {
    vi.spyOn(transferManager, 'isReady').mockReturnValue(true);
    const opdsBacked = baseBook({
      hash: 'opds-local-1',
      downloadedAt: 1000,
      opdsSource: opdsSource(false),
    });
    const virtualOpds = baseBook({
      hash: 'opds:abc',
      opdsSource: opdsSource(true),
    });

    expect(transferManager.queueUpload(opdsBacked)).toBeNull();
    expect(transferManager.queueUpload(virtualOpds)).toBeNull();
  });

  it('strips opdsSource in stripDeviceLocalFields before pushing to file sync index', () => {
    const opdsBacked = baseBook({
      hash: 'opds-local-1',
      downloadedAt: 1000,
      filePath: '/books/opds-local-1.epub',
      opdsSource: opdsSource(false),
    });
    const stripped = stripDeviceLocalFields(opdsBacked);
    expect(stripped.opdsSource).toBeUndefined();
    expect('opdsSource' in stripped).toBe(false);
    expect(stripped.downloadedAt).toBeUndefined();
    expect(stripped.filePath).toBeUndefined();
    expect(stripped.hash).toBe('opds-local-1');
  });

  it('allows Remove from Device Only for downloaded OPDS-backed books, but not virtual ones', () => {
    const downloadedOpds = baseBook({
      hash: 'opds-local-1',
      downloadedAt: 1000,
      opdsSource: opdsSource(false),
    });
    const offloadedOpds = baseBook({
      hash: 'opds-local-2',
      downloadedAt: null,
      opdsSource: opdsSource(false),
    });
    const virtualOpds = baseBook({
      hash: 'opds:abc',
      opdsSource: opdsSource(true),
    });
    const localOnly = baseBook({
      hash: 'local-1',
      downloadedAt: 1000,
    });

    expect(canRemoveFromDeviceOnly(downloadedOpds)).toBe(true);
    expect(canRemoveFromDeviceOnly(offloadedOpds)).toBe(false);
    expect(canRemoveFromDeviceOnly(virtualOpds)).toBe(false);
    expect(canRemoveFromDeviceOnly(localOnly)).toBe(false);
  });

  it('returns virtual-safe context menu items even with localSend/absOffline opts and excludes share on offloaded OPDS books', () => {
    const virtualOpds = baseBook({
      hash: 'opds:abc',
      opdsSource: opdsSource(true),
    });
    expect(getBookContextMenuItemIds(virtualOpds, { localSend: true, absOffline: true })).toEqual([
      'showDetails',
      'searchGoodreads',
      'download',
    ]);

    const downloadedOpds = baseBook({
      hash: 'opds-local-1',
      downloadedAt: 1000,
      opdsSource: opdsSource(false),
    });
    const downloadedIds = getBookContextMenuItemIds(downloadedOpds, { localSend: true });
    expect(downloadedIds).not.toContain('upload');
    expect(downloadedIds).not.toContain('download');
    expect(downloadedIds).not.toContain('share');
    expect(downloadedIds).toContain('delete');

    const offloadedOpds = baseBook({
      hash: 'opds-local-2',
      downloadedAt: null,
      opdsSource: opdsSource(false),
    });
    const offloadedIds = getBookContextMenuItemIds(offloadedOpds, { localSend: true });
    expect(offloadedIds).toContain('download');
    expect(offloadedIds).not.toContain('upload');
    expect(offloadedIds).not.toContain('share');
  });

  it('includes offloaded OPDS-backed books in selectDownloadableBooks while excluding virtual and already-downloaded ones', () => {
    const offloadedOpds = baseBook({
      hash: 'opds-offloaded',
      downloadedAt: null,
      opdsSource: opdsSource(false),
    });
    const downloadedOpds = baseBook({
      hash: 'opds-downloaded',
      downloadedAt: 1000,
      opdsSource: opdsSource(false),
    });
    const virtualOpds = baseBook({
      hash: 'opds:virtual',
      opdsSource: opdsSource(true),
    });
    const cloudBook = baseBook({
      hash: 'cloud-1',
      uploadedAt: 1000,
      downloadedAt: null,
    });
    const all = [offloadedOpds, downloadedOpds, virtualOpds, cloudBook];
    const selected = selectDownloadableBooks(
      all.map((b) => b.hash),
      all,
      all,
    );
    expect(selected.map((b) => b.hash)).toEqual(['opds-offloaded', 'cloud-1']);
  });

  it('excludes share in getBookContextMenuItemIds for downloaded OPDS-backed books while keeping it for plain books', () => {
    const downloadedOpds = baseBook({
      hash: 'opds-downloaded-share',
      downloadedAt: 1000,
      opdsSource: opdsSource(false),
    });
    const plainBook = baseBook({
      hash: 'plain-downloaded-share',
      downloadedAt: 1000,
    });

    expect(getBookContextMenuItemIds(downloadedOpds)).not.toContain('share');
    expect(getBookContextMenuItemIds(plainBook)).toContain('share');
  });

  it('rejects downloaded OPDS-backed books in cloudService.uploadBook', async () => {
    const downloadedOpds = baseBook({
      hash: 'opds-upload-guard',
      downloadedAt: 1000,
      opdsSource: opdsSource(false),
    });
    const fs = {
      exists: vi.fn(),
    } as unknown as FileSystem;
    const resolveFilePath = vi.fn();

    await expect(uploadBook(fs, resolveFilePath, downloadedOpds)).rejects.toThrow(
      /OPDS-backed books cannot be uploaded/i,
    );
    expect(fs.exists).not.toHaveBeenCalled();
    expect(resolveFilePath).not.toHaveBeenCalled();
  });

  it('excludes virtual OPDS books in FileSyncEngine.syncLibrary', async () => {
    const virtualOpds = baseBook({
      hash: 'opds:virtual-sync',
      opdsSource: opdsSource(true),
    });
    const plainBook = baseBook({
      hash: 'plain-sync-1',
      downloadedAt: 1000,
    });

    const writtenTexts = new Map<string, string>();
    const provider: FileSyncProvider = {
      rootPath: '/Readest',
      head: vi.fn(async () => null),
      readText: vi.fn(async () => null),
      readBinary: vi.fn(async () => null),
      writeText: vi.fn(async (path: string, body: string) => {
        writtenTexts.set(path, body);
      }),
      writeBinary: vi.fn(async () => {}),
      list: vi.fn(async () => []),
      ensureDir: vi.fn(async () => {}),
      deleteDir: vi.fn(async () => {}),
    };

    const loadConfig = vi.fn(async () => ({ updatedAt: 1000, booknotes: [] }));
    const store = {
      loadConfig,
      saveBookConfig: vi.fn(async () => {}),
      loadBookCover: vi.fn(async () => null),
      saveBookCover: vi.fn(async () => {}),
      loadBookFile: vi.fn(async () => null),
      updateBookMetadata: vi.fn(async () => {}),
      addBookToLibrary: vi.fn(async () => {}),
      deleteBookLocally: vi.fn(async () => {}),
      markBooksUploaded: vi.fn(async () => {}),
    } as unknown as LocalStore;

    const engine = new FileSyncEngine(provider, store);
    const result = await engine.syncLibrary([virtualOpds, plainBook], {
      syncBooks: false,
      strategy: 'send',
      deviceId: 'dev-1',
    });

    expect(result.totalBooks).toBe(1);
    expect(loadConfig).toHaveBeenCalledTimes(1);
    expect(loadConfig).toHaveBeenCalledWith(plainBook);

    const libraryJsonEntry = Array.from(writtenTexts.entries()).find(([path]) =>
      path.endsWith('library.json'),
    );
    expect(libraryJsonEntry).toBeDefined();
    const index = JSON.parse(libraryJsonEntry![1]) as {
      books: Array<{ hash: string }>;
    };
    expect(index.books.map((b) => b.hash)).toEqual(['plain-sync-1']);
  });
});
