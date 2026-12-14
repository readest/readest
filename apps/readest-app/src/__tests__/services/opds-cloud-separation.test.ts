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
});
