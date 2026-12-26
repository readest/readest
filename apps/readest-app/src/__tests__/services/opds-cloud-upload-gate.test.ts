// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { SystemSettings } from '@/types/settings';

vi.mock('@/services/transferManager', () => ({
  transferManager: { queueUpload: vi.fn(), waitUntilReady: vi.fn(async () => {}) },
}));

import { transferManager } from '@/services/transferManager';
import { useSettingsStore } from '@/store/settingsStore';
import { queueOPDSBookUploads } from '@/services/opds/cloudUpload';

const mockedQueueUpload = vi.mocked(transferManager.queueUpload);

const makeBook = (hash: string, overrides: Partial<Book> = {}): Book =>
  ({
    hash,
    format: 'EPUB',
    title: `Book ${hash}`,
    uploadedAt: null,
    downloadedAt: 1000,
    deletedAt: null,
    ...overrides,
  }) as Book;

const setSettings = (settings: Partial<SystemSettings>) => {
  useSettingsStore.setState({ settings: settings as SystemSettings });
};

beforeEach(() => {
  // Readest Cloud is active by default (no third-party provider enabled).
  setSettings({});
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('queueOPDSBookUploads', () => {
  test('queues an upload for a new book once the transfer manager is ready', async () => {
    vi.useFakeTimers();
    let ready = () => {};
    vi.mocked(transferManager.waitUntilReady).mockReturnValueOnce(
      new Promise((resolve) => (ready = resolve)),
    );
    const book = makeBook('b1');
    const queued = queueOPDSBookUploads(true, useSettingsStore.getState().settings, [book]);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(mockedQueueUpload).not.toHaveBeenCalled();
    vi.useRealTimers();

    ready();
    await queued;
    expect(mockedQueueUpload).toHaveBeenCalledWith(book);
  });

  test('does NOT queue when the Manage Sync "Books" category is off', async () => {
    setSettings({ syncCategories: { book: false } });
    await queueOPDSBookUploads(true, useSettingsStore.getState().settings, [makeBook('b1')]);

    expect(mockedQueueUpload).not.toHaveBeenCalled();
  });

  test('does NOT queue when logged out', async () => {
    await queueOPDSBookUploads(false, useSettingsStore.getState().settings, [makeBook('b1')]);

    expect(mockedQueueUpload).not.toHaveBeenCalled();
  });

  test('does NOT queue when Readest Cloud is switched off', async () => {
    setSettings({ readestCloud: { enabled: false } } as Partial<SystemSettings>);
    await queueOPDSBookUploads(true, useSettingsStore.getState().settings, [makeBook('b1')]);

    expect(mockedQueueUpload).not.toHaveBeenCalled();
  });

  test('skips books that already have a cloud copy and dedupes by hash', async () => {
    const fresh = makeBook('fresh');
    const uploaded = makeBook('uploaded', { uploadedAt: 123 });
    await queueOPDSBookUploads(true, useSettingsStore.getState().settings, [
      fresh,
      fresh,
      uploaded,
    ]);

    expect(mockedQueueUpload).toHaveBeenCalledTimes(1);
    expect(mockedQueueUpload).toHaveBeenCalledWith(fresh);
  });
});
