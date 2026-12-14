// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { useSettingsStore } from '@/store/settingsStore';
import { useTransferStore } from '@/store/transferStore';
import type { Book } from '@/types/book';
import type { SystemSettings } from '@/types/settings';

vi.mock('@/utils/event', () => ({
  eventDispatcher: {
    dispatch: vi.fn(),
    dispatchSync: vi.fn(),
  },
}));

import { readFlowState } from '@/services/sync/dataFlow/log';
import { transferManager } from '@/services/transferManager';
import { eventDispatcher } from '@/utils/event';

function makeBook(overrides: Partial<Book> = {}): Book {
  return {
    hash: 'hash-opds-1',
    format: 'EPUB',
    title: 'Sample Book',
    author: 'Author',
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

const resetTransferManager = () => {
  const mgr = transferManager as unknown as Record<string, unknown>;
  mgr['isInitialized'] = false;
  mgr['isInitializing'] = false;
  mgr['isProcessing'] = false;
  mgr['appService'] = null;
  mgr['getLibrary'] = null;
  mgr['updateBook'] = null;
  mgr['_'] = null;
  (mgr['abortControllers'] as Map<string, AbortController>).clear();
  let resolveReady: () => void = () => {};
  mgr['readyPromise'] = new Promise<void>((res) => {
    resolveReady = res;
  });
  mgr['readyResolve'] = resolveReady;
};

const resetTransferStore = () => {
  useTransferStore.setState({
    transfers: {},
    isQueuePaused: false,
    isTransferQueueOpen: false,
    maxConcurrent: 2,
    activeCount: 0,
  });
};

const settingsLoaded = (overrides: Partial<SystemSettings> = {}): void => {
  useSettingsStore.setState({
    settings: {
      version: 1,
      webdav: { enabled: false },
      googleDrive: { enabled: false },
      ...overrides,
    } as SystemSettings,
  });
};

function makeAppService(overrides: Record<string, unknown> = {}) {
  return {
    uploadBook: vi.fn().mockResolvedValue(undefined),
    downloadBook: vi.fn().mockResolvedValue(undefined),
    deleteBook: vi.fn().mockResolvedValue(undefined),
    uploadReplicaFile: vi.fn().mockResolvedValue(undefined),
    downloadReplicaFile: vi.fn().mockResolvedValue(undefined),
    deleteReplicaBundle: vi.fn().mockResolvedValue(undefined),
    isMacOSApp: false,
    ...overrides,
  } as Record<string, unknown>;
}

const translationFn = (key: string, params?: Record<string, string | number>) => {
  if (params) {
    return Object.entries(params).reduce((acc, [k, v]) => acc.replace(`{{${k}}}`, String(v)), key);
  }
  return key;
};

const flushAsync = async (ms = 5000) => {
  await vi.advanceTimersByTimeAsync(ms);
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  resetTransferStore();
  resetTransferManager();
  vi.clearAllMocks();
  localStorage.clear();
  settingsLoaded();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('TransferManager OPDS upload cancellation', () => {
  test('cancels a queued upload that gains opdsSource before execution and does not record success', async () => {
    const book = makeBook({ downloadedAt: 1000 });
    const updateBook = vi.fn().mockResolvedValue(undefined);
    const appService = makeAppService();

    await transferManager.initialize(appService as never, () => [book], updateBook, translationFn);
    // Let the initial empty processQueue() pass settle before pausing and queueing.
    await flushAsync(0);

    transferManager.pauseQueue();
    const id = transferManager.queueUpload(book);
    expect(id).toBeTruthy();
    expect(useTransferStore.getState().transfers[id!]?.status).toBe('pending');
    await flushAsync(0);

    // Book acquires opdsSource while the upload is still queued.
    book.opdsSource = {
      catalogId: 'cat-1',
      catalogName: 'My Calibre',
      entryId: 'urn:book:1',
      acquisitionUrl: 'https://books.example.com/1.epub',
      mimeType: 'application/epub+zip',
      virtual: false,
    };

    transferManager.resumeQueue();
    await flushAsync();

    const settled = useTransferStore.getState().transfers[id!];
    expect(settled?.status).toBe('cancelled');
    expect(settled?.cancelReason).toBe('policy');
    expect(appService['uploadBook']).not.toHaveBeenCalled();
    expect(updateBook).not.toHaveBeenCalled();
    expect(book.uploadedAt).toBeUndefined();
    expect(readFlowState().entries).toHaveLength(0);
    expect(eventDispatcher.dispatch).not.toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({ type: 'info' }),
    );
  });
});
