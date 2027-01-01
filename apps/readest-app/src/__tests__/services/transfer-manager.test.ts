// @vitest-environment happy-dom
import { describe, test, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';
import { useTransferStore, TransferItem } from '@/store/transferStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useLibraryStore } from '@/store/libraryStore';
import type { SystemSettings } from '@/types/settings';
import { setCachedUserPlan } from '@/services/sync/cloudSyncProvider';
import { runFileBookDownload } from '@/services/sync/file/runLibrarySync';

vi.mock('@/services/sync/file/runLibrarySync', () => ({
  runFileBookDownload: vi.fn(async () => true),
}));

// ── Mocks ────────────────────────────────────────────────────────────
// The transferManager module is a singleton, so we need to mock its
// dependencies before importing it.

vi.mock('@/utils/event', () => ({
  eventDispatcher: {
    dispatch: vi.fn(),
  },
}));

// After the module-level mock declarations, import the SUT
import { transferManager } from '@/services/transferManager';
import { eventDispatcher } from '@/utils/event';
import { readFlowState } from '@/services/sync/dataFlow/log';
import type { Book } from '@/types/book';
import type { EnvConfigType } from '@/services/environment';
import { recordPurge } from '@/services/deletedDownload';
import { markBookDeleted } from '@/utils/book';

// ── Helpers ──────────────────────────────────────────────────────────
function makeBook(overrides: Partial<Book> = {}): Book {
  return {
    hash: 'hash1',
    format: 'EPUB',
    title: 'Test Book',
    author: 'Author',
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

function makeTransferItem(overrides: Partial<TransferItem> = {}): TransferItem {
  return {
    id: 't1',
    kind: 'book',
    bookHash: 'hash1',
    bookTitle: 'Test Book',
    type: 'upload',
    status: 'pending',
    progress: 0,
    totalBytes: 0,
    transferredBytes: 0,
    transferSpeed: 0,
    retryCount: 0,
    maxRetries: 3,
    createdAt: Date.now(),
    priority: 10,
    isBackground: false,
    ...overrides,
  };
}

// Reset the singleton and store before each test.
// Because TransferManager is a singleton with private isInitialized flag,
// we access the internal state via the exported instance.
const resetTransferManager = () => {
  // Reset internal state via prototype hacking
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only introspection
  const mgr = transferManager as unknown as Record<string, unknown>;
  mgr['isInitialized'] = false;
  mgr['isProcessing'] = false;
  mgr['appService'] = null;
  mgr['getLibrary'] = null;
  mgr['updateBook'] = null;
  mgr['_'] = null;
  (mgr['abortControllers'] as Map<string, AbortController>).clear();
  // Re-arm the readyPromise so each test starts with a pending one.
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

// Minimal AppService mock
function makeAppService() {
  return {
    uploadBook: vi.fn().mockResolvedValue(undefined),
    downloadBook: vi.fn().mockResolvedValue(undefined),
    deleteBook: vi.fn().mockResolvedValue(undefined),
    isMacOSApp: false,
  } as Record<string, unknown>;
}

const translationFn = (key: string, params?: Record<string, string | number>) => {
  if (params) {
    return Object.entries(params).reduce((acc, [k, v]) => acc.replace(`{{${k}}}`, String(v)), key);
  }
  return key;
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  resetTransferStore();
  resetTransferManager();
  vi.clearAllMocks();
  vi.mocked(runFileBookDownload).mockResolvedValue(true);
  localStorage.clear();
  // Book uploads are gated on the selected cloud sync provider and
  // deferred until settings hydrate; hydrate with Readest Cloud selected
  // so the pre-gating behavior under test is preserved.
  useSettingsStore.setState({
    settings: {
      version: 1,
      webdav: { enabled: false },
      googleDrive: { enabled: false },
    } as SystemSettings,
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  setCachedUserPlan('free');
  vi.restoreAllMocks();
});

// ── Tests ────────────────────────────────────────────────────────────
describe('TransferManager', () => {
  // ── Singleton ────────────────────────────────────────────────────
  describe('getInstance / singleton', () => {
    test('always returns the same instance', async () => {
      // The module export is the singleton; importing again should yield the same ref.
      const { transferManager: tm2 } = await import('@/services/transferManager');
      expect(tm2).toBe(transferManager);
    });
  });

  // ── isReady ──────────────────────────────────────────────────────
  describe('isReady', () => {
    test('returns false before initialization', () => {
      expect(transferManager.isReady()).toBe(false);
    });

    test('returns true after initialization', async () => {
      const appService = makeAppService();
      await transferManager.initialize(appService as never, () => [], vi.fn(), translationFn);
      expect(transferManager.isReady()).toBe(true);
    });
  });

  // ── waitUntilReady ───────────────────────────────────────────────
  describe('waitUntilReady', () => {
    test('does not resolve before initialize', async () => {
      let resolved = false;
      void transferManager.waitUntilReady().then(() => {
        resolved = true;
      });
      // Yield to the microtask queue so any spurious early resolution would land.
      await Promise.resolve();
      await Promise.resolve();
      expect(resolved).toBe(false);
    });

    test('resolves once initialize completes', async () => {
      let resolved = false;
      void transferManager.waitUntilReady().then(() => {
        resolved = true;
      });
      const appService = makeAppService();
      await transferManager.initialize(appService as never, () => [], vi.fn(), translationFn);
      await Promise.resolve();
      expect(resolved).toBe(true);
    });

    test('returns an already-resolved promise after initialize', async () => {
      const appService = makeAppService();
      await transferManager.initialize(appService as never, () => [], vi.fn(), translationFn);
      // After init this should resolve in the next microtask, not block.
      let resolved = false;
      void transferManager.waitUntilReady().then(() => {
        resolved = true;
      });
      await Promise.resolve();
      expect(resolved).toBe(true);
    });
  });

  // ── initialize ───────────────────────────────────────────────────
  describe('initialize', () => {
    test('loads persisted queue from localStorage', async () => {
      const item = makeTransferItem({ id: 'persisted-1', status: 'pending' });
      const data = {
        transfers: { 'persisted-1': item },
        isQueuePaused: true,
      };
      localStorage.setItem('readest_transfer_queue', JSON.stringify(data));

      const appService = makeAppService();
      await transferManager.initialize(appService as never, () => [], vi.fn(), translationFn);

      const store = useTransferStore.getState();
      expect(store.transfers['persisted-1']).toBeDefined();
      expect(store.isQueuePaused).toBe(true);
    });

    test('persists provider activity completed before manager initialization', async () => {
      const store = useTransferStore.getState();
      const id = store.addFileTransfer('s3', '/Readest/library.json', 'download');
      store.setTransferStatus(id, 'completed');
      localStorage.clear();
      await transferManager.initialize(makeAppService() as never, () => [], vi.fn(), translationFn);
      const persisted = JSON.parse(localStorage.getItem('readest_transfer_queue')!);
      expect(persisted.transfers[id]).toMatchObject({ provider: 's3', status: 'completed' });
    });

    test('concurrent initialization shares one queue restore and the first app service', async () => {
      const first = makeAppService();
      const second = makeAppService();
      const book = makeBook();
      await Promise.all([
        transferManager.initialize(first as never, () => [book], vi.fn(), translationFn),
        transferManager.initialize(second as never, () => [book], vi.fn(), translationFn),
      ]);
      transferManager.queueDownload(book);
      await vi.advanceTimersByTimeAsync(500);
      expect(first['downloadBook']).toHaveBeenCalledTimes(1);
      expect(second['downloadBook']).not.toHaveBeenCalled();
    });

    test('is idempotent — second call is a no-op', async () => {
      const appService = makeAppService();
      const getLibrary = () => [] as Book[];
      await transferManager.initialize(appService as never, getLibrary, vi.fn(), translationFn);

      // Change appService ref to detect if it gets overwritten
      const appService2 = makeAppService();
      await transferManager.initialize(appService2 as never, getLibrary, vi.fn(), translationFn);

      // The first appService should still be in use
      const mgr = transferManager as unknown as Record<string, unknown>;
      expect(mgr['appService']).toBe(appService);
    });
  });

  // ── queueUpload ──────────────────────────────────────────────────
  describe('queueUpload', () => {
    test('returns null when not initialized', () => {
      const result = transferManager.queueUpload(makeBook());
      expect(result).toBeNull();
    });

    test('queues an upload and returns a transfer id', async () => {
      const appService = makeAppService();
      await transferManager.initialize(
        appService as never,
        () => [makeBook()],
        vi.fn(),
        translationFn,
      );

      const id = transferManager.queueUpload(makeBook());
      expect(id).toBeTruthy();
      expect(typeof id).toBe('string');

      const transfer = useTransferStore.getState().transfers[id!];
      expect(transfer).toBeDefined();
      expect(transfer!.type).toBe('upload');
      expect(transfer!.bookHash).toBe('hash1');
    });

    test('returns existing id if already queued', async () => {
      const appService = makeAppService();
      await transferManager.initialize(
        appService as never,
        () => [makeBook()],
        vi.fn(),
        translationFn,
      );

      const id1 = transferManager.queueUpload(makeBook());
      const id2 = transferManager.queueUpload(makeBook());
      expect(id1).toBe(id2);
    });

    test.each([
      { bookOrbitSource: 'bookorbit:ebook:1:2' },
      { grimmorySource: 'grimmory:book:1' },
    ])('never uploads a book of %o to Readest Cloud', async (source) => {
      const appService = makeAppService();
      await transferManager.initialize(
        appService as never,
        () => [makeBook()],
        vi.fn(),
        translationFn,
      );

      const book = makeBook({
        downloadedAt: 1,
        metadata: {
          title: 'T',
          author: 'A',
          language: 'en',
          ...source,
        },
      });
      expect(transferManager.queueUpload(book)).toBeNull();
      expect(Object.keys(useTransferStore.getState().transfers)).toEqual([]);
    });

    test('respects custom priority', async () => {
      const appService = makeAppService();
      await transferManager.initialize(
        appService as never,
        () => [makeBook()],
        vi.fn(),
        translationFn,
      );

      const id = transferManager.queueUpload(makeBook(), 1);
      const transfer = useTransferStore.getState().transfers[id!];
      expect(transfer!.priority).toBe(1);
    });
  });

  // ── queueDownload ────────────────────────────────────────────────
  describe('queueDownload', () => {
    test('returns null when not initialized', () => {
      const result = transferManager.queueDownload(makeBook());
      expect(result).toBeNull();
    });

    test('queues a download and returns a transfer id', async () => {
      const appService = makeAppService();
      await transferManager.initialize(
        appService as never,
        () => [makeBook()],
        vi.fn(),
        translationFn,
      );

      const id = transferManager.queueDownload(makeBook());
      expect(id).toBeTruthy();
      const transfer = useTransferStore.getState().transfers[id!];
      expect(transfer!.type).toBe('download');
    });

    test('returns existing id if already queued', async () => {
      const appService = makeAppService();
      await transferManager.initialize(
        appService as never,
        () => [makeBook()],
        vi.fn(),
        translationFn,
      );

      const id1 = transferManager.queueDownload(makeBook());
      const id2 = transferManager.queueDownload(makeBook());
      expect(id1).toBe(id2);
    });

    test('supports isBackground flag so bulk downloads skip per-book toasts (#6418)', async () => {
      const appService = makeAppService();
      await transferManager.initialize(
        appService as never,
        () => [makeBook()],
        vi.fn(),
        translationFn,
      );

      const id = transferManager.queueDownload(makeBook(), 10, true);
      const transfer = useTransferStore.getState().transfers[id!];
      expect(transfer!.isBackground).toBe(true);
    });
  });

  // ── queueDelete ──────────────────────────────────────────────────
  describe('queueDelete', () => {
    test('returns null when not initialized', () => {
      const result = transferManager.queueDelete(makeBook());
      expect(result).toBeNull();
    });

    test('queues a delete and returns a transfer id', async () => {
      const appService = makeAppService();
      await transferManager.initialize(
        appService as never,
        () => [makeBook()],
        vi.fn(),
        translationFn,
      );

      const id = transferManager.queueDelete(makeBook());
      expect(id).toBeTruthy();
      const transfer = useTransferStore.getState().transfers[id!];
      expect(transfer!.type).toBe('delete');
    });

    test('supports isBackground flag', async () => {
      const appService = makeAppService();
      await transferManager.initialize(
        appService as never,
        () => [makeBook()],
        vi.fn(),
        translationFn,
      );

      const id = transferManager.queueDelete(makeBook(), 10, true);
      const transfer = useTransferStore.getState().transfers[id!];
      expect(transfer!.isBackground).toBe(true);
    });
  });

  // ── queueBatchUploads ────────────────────────────────────────────
  describe('queueBatchUploads', () => {
    test('returns empty array when not initialized', () => {
      const result = transferManager.queueBatchUploads([makeBook()]);
      expect(result).toEqual([]);
    });

    test('queues multiple uploads', async () => {
      const book1 = makeBook({ hash: 'h1', title: 'B1' });
      const book2 = makeBook({ hash: 'h2', title: 'B2' });
      const appService = makeAppService();
      await transferManager.initialize(
        appService as never,
        () => [book1, book2],
        vi.fn(),
        translationFn,
      );

      const ids = transferManager.queueBatchUploads([book1, book2]);
      expect(ids).toHaveLength(2);
      ids.forEach((id) => {
        expect(useTransferStore.getState().transfers[id]).toBeDefined();
      });
    });
  });

  // ── cancelTransfer ───────────────────────────────────────────────
  describe('cancelTransfer', () => {
    test('sets status to cancelled', async () => {
      const appService = makeAppService();
      await transferManager.initialize(
        appService as never,
        () => [makeBook()],
        vi.fn(),
        translationFn,
      );

      const id = transferManager.queueUpload(makeBook())!;
      transferManager.cancelTransfer(id);

      const transfer = useTransferStore.getState().transfers[id];
      expect(transfer!.status).toBe('cancelled');
    });

    test('aborts an active abort controller', async () => {
      const appService = makeAppService();
      await transferManager.initialize(
        appService as never,
        () => [makeBook()],
        vi.fn(),
        translationFn,
      );

      const id = transferManager.queueUpload(makeBook())!;

      // Manually inject an abort controller to simulate active transfer
      const abortController = new AbortController();
      const abortSpy = vi.spyOn(abortController, 'abort');
      const mgr = transferManager as unknown as Record<string, unknown>;
      (mgr['abortControllers'] as Map<string, AbortController>).set(id, abortController);

      transferManager.cancelTransfer(id);

      expect(abortSpy).toHaveBeenCalled();
    });

    test('persists queue after cancel', async () => {
      const appService = makeAppService();
      await transferManager.initialize(
        appService as never,
        () => [makeBook()],
        vi.fn(),
        translationFn,
      );

      const id = transferManager.queueUpload(makeBook())!;
      transferManager.cancelTransfer(id);

      const stored = localStorage.getItem('readest_transfer_queue');
      expect(stored).toBeTruthy();
      const data = JSON.parse(stored!);
      expect(data.transfers[id].status).toBe('cancelled');
    });
  });

  // ── retryTransfer ────────────────────────────────────────────────
  describe('retryTransfer', () => {
    test('resets a failed transfer to pending', async () => {
      const appService = makeAppService();
      await transferManager.initialize(
        appService as never,
        () => [makeBook()],
        vi.fn(),
        translationFn,
      );

      const id = transferManager.queueUpload(makeBook())!;
      useTransferStore.getState().setTransferStatus(id, 'failed', 'Network error');

      transferManager.retryTransfer(id);

      const transfer = useTransferStore.getState().transfers[id];
      expect(transfer!.status).toBe('pending');
      expect(transfer!.error).toBeUndefined();
    });
  });

  // ── retryAllFailed ───────────────────────────────────────────────
  describe('retryAllFailed', () => {
    test('retries all failed transfers', async () => {
      const book1 = makeBook({ hash: 'h1', title: 'B1' });
      const book2 = makeBook({ hash: 'h2', title: 'B2' });
      const appService = makeAppService();
      await transferManager.initialize(
        appService as never,
        () => [book1, book2],
        vi.fn(),
        translationFn,
      );

      const id1 = transferManager.queueUpload(book1)!;
      const id2 = transferManager.queueDownload(book2)!;
      useTransferStore.getState().setTransferStatus(id1, 'failed', 'err1');
      useTransferStore.getState().setTransferStatus(id2, 'failed', 'err2');

      transferManager.retryAllFailed();

      expect(useTransferStore.getState().transfers[id1]!.status).toBe('pending');
      expect(useTransferStore.getState().transfers[id2]!.status).toBe('pending');
    });
  });

  // ── pauseQueue / resumeQueue ─────────────────────────────────────
  describe('pauseQueue / resumeQueue', () => {
    test('pauseQueue pauses the store queue', async () => {
      const appService = makeAppService();
      await transferManager.initialize(appService as never, () => [], vi.fn(), translationFn);

      transferManager.pauseQueue();
      expect(useTransferStore.getState().isQueuePaused).toBe(true);
    });

    test('resumeQueue resumes the store queue', async () => {
      const appService = makeAppService();
      await transferManager.initialize(appService as never, () => [], vi.fn(), translationFn);

      transferManager.pauseQueue();
      transferManager.resumeQueue();
      expect(useTransferStore.getState().isQueuePaused).toBe(false);
    });

    test('pauseQueue persists state', async () => {
      const appService = makeAppService();
      await transferManager.initialize(appService as never, () => [], vi.fn(), translationFn);

      transferManager.pauseQueue();
      const stored = JSON.parse(localStorage.getItem('readest_transfer_queue')!);
      expect(stored.isQueuePaused).toBe(true);
    });
  });

  // ── clearPending ─────────────────────────────────────────────────
  describe('clearPending', () => {
    test('removes pending transfers, keeps others, and persists the queue', async () => {
      const book1 = makeBook({ hash: 'h1', title: 'B1' });
      const book2 = makeBook({ hash: 'h2', title: 'B2' });
      const appService = makeAppService();
      await transferManager.initialize(
        appService as never,
        () => [book1, book2],
        vi.fn(),
        translationFn,
      );

      // Pause first so queued items stay pending instead of being processed.
      transferManager.pauseQueue();
      const id1 = transferManager.queueUpload(book1)!;
      const id2 = transferManager.queueDownload(book2)!;
      useTransferStore.getState().setTransferStatus(id2, 'completed');

      transferManager.clearPending();

      expect(useTransferStore.getState().transfers[id1]).toBeUndefined();
      expect(useTransferStore.getState().transfers[id2]).toBeDefined();

      const stored = JSON.parse(localStorage.getItem('readest_transfer_queue')!);
      expect(stored.transfers[id1]).toBeUndefined();
      expect(stored.transfers[id2]).toBeDefined();
    });
  });

  // ── clearCompleted ───────────────────────────────────────────────
  describe('clearCompleted', () => {
    test('removes completed transfers, keeps others, and persists the queue', async () => {
      const book1 = makeBook({ hash: 'h1', title: 'B1' });
      const book2 = makeBook({ hash: 'h2', title: 'B2' });
      const appService = makeAppService();
      await transferManager.initialize(
        appService as never,
        () => [book1, book2],
        vi.fn(),
        translationFn,
      );

      transferManager.pauseQueue();
      const id1 = transferManager.queueUpload(book1)!;
      const id2 = transferManager.queueDownload(book2)!;
      useTransferStore.getState().setTransferStatus(id1, 'completed');

      transferManager.clearCompleted();

      expect(useTransferStore.getState().transfers[id1]).toBeUndefined();
      expect(useTransferStore.getState().transfers[id2]).toBeDefined();

      const stored = JSON.parse(localStorage.getItem('readest_transfer_queue')!);
      expect(stored.transfers[id1]).toBeUndefined();
      expect(stored.transfers[id2]).toBeDefined();
    });
  });

  // ── clearFailed ──────────────────────────────────────────────────
  describe('clearFailed', () => {
    test('removes failed/cancelled transfers, keeps others, and persists the queue', async () => {
      const book1 = makeBook({ hash: 'h1', title: 'B1' });
      const book2 = makeBook({ hash: 'h2', title: 'B2' });
      const appService = makeAppService();
      await transferManager.initialize(
        appService as never,
        () => [book1, book2],
        vi.fn(),
        translationFn,
      );

      transferManager.pauseQueue();
      const id1 = transferManager.queueUpload(book1)!;
      const id2 = transferManager.queueDownload(book2)!;
      useTransferStore.getState().setTransferStatus(id1, 'failed', 'boom');

      transferManager.clearFailed();

      expect(useTransferStore.getState().transfers[id1]).toBeUndefined();
      expect(useTransferStore.getState().transfers[id2]).toBeDefined();

      const stored = JSON.parse(localStorage.getItem('readest_transfer_queue')!);
      expect(stored.transfers[id1]).toBeUndefined();
      expect(stored.transfers[id2]).toBeDefined();
    });
  });

  // ── clearAll ─────────────────────────────────────────────────────
  describe('clearAll', () => {
    test('removes every transfer and persists the empty queue', async () => {
      const book1 = makeBook({ hash: 'h1', title: 'B1' });
      const book2 = makeBook({ hash: 'h2', title: 'B2' });
      const appService = makeAppService();
      await transferManager.initialize(
        appService as never,
        () => [book1, book2],
        vi.fn(),
        translationFn,
      );

      transferManager.pauseQueue();
      transferManager.queueUpload(book1);
      transferManager.queueDownload(book2);

      transferManager.clearAll();

      expect(Object.keys(useTransferStore.getState().transfers)).toHaveLength(0);

      const stored = JSON.parse(localStorage.getItem('readest_transfer_queue')!);
      expect(Object.keys(stored.transfers)).toHaveLength(0);
    });
  });

  // ── Queue processing (integration-style) ─────────────────────────
  describe('queue processing', () => {
    test('an upload that works clears the failed one saved in an earlier session', async () => {
      const book = makeBook();
      const failed = makeTransferItem({ status: 'failed', retryCount: 3, error: 'Upload failed' });
      localStorage.setItem(
        'readest_transfer_queue',
        JSON.stringify({ transfers: { t1: failed }, isQueuePaused: false }),
      );
      await transferManager.initialize(
        makeAppService() as never,
        () => [book],
        vi.fn().mockResolvedValue(undefined),
        translationFn,
      );
      expect(useTransferStore.getState().getQueueStats().failed).toBe(1);

      const id = transferManager.queueUpload(book)!;
      await vi.advanceTimersByTimeAsync(500);

      const saved = JSON.parse(localStorage.getItem('readest_transfer_queue')!);
      expect(saved.transfers).toEqual({ [id]: expect.objectContaining({ status: 'completed' }) });
    });

    describe('data flow', () => {
      const setup = async (appService: ReturnType<typeof makeAppService>, book: Book) => {
        localStorage.clear();
        await transferManager.initialize(
          appService as never,
          () => [book],
          vi.fn().mockResolvedValue(undefined),
          translationFn,
        );
      };

      test('counts an uploaded book file under Readest Cloud', async () => {
        const book = makeBook({ hash: 'h1', title: 'Dune' });
        await setup(makeAppService(), book);

        transferManager.queueUpload(book);
        await vi.advanceTimersByTimeAsync(500);

        expect(readFlowState().entries[0]).toMatchObject({
          connector: 'readest-cloud',
          direction: 'push',
          kind: 'books',
          count: 1,
          bookTitle: 'Dune',
        });
      });

      test('leaves a file backend download to the backend that served it', async () => {
        const book = makeBook({ hash: 'h1', title: 'Dune' });
        await setup(makeAppService(), book);

        const id = transferManager.queueDownload(book)!;
        useTransferStore.getState().setTransferProvider(id, 'webdav');
        await vi.advanceTimersByTimeAsync(500);

        expect(readFlowState().entries).toEqual([]);
      });

      test('records a transfer only after its last retry fails', async () => {
        const book = makeBook({ hash: 'h1', title: 'Dune' });
        const appService = makeAppService();
        appService['uploadBook'] = vi
          .fn()
          .mockRejectedValue(new Error('Insufficient storage quota'));
        await setup(appService, book);

        transferManager.queueUpload(book);
        await vi.advanceTimersByTimeAsync(500);

        expect(readFlowState().entries[0]).toMatchObject({
          direction: 'push',
          error: 'Insufficient storage quota',
        });
      });

      test('flags the file backend when it does not hold a book and there is no cloud copy', async () => {
        setCachedUserPlan('plus');
        useSettingsStore.setState({
          settings: {
            version: 1,
            readestCloud: { enabled: false },
            webdav: { enabled: true, serverUrl: 'http://dav', username: 'u', password: 'p' },
            googleDrive: { enabled: false },
          } as unknown as SystemSettings,
        });
        vi.mocked(runFileBookDownload).mockResolvedValue(false);
        const book = makeBook({ hash: 'h1', title: 'Dune' });
        await setup(makeAppService(), book);

        transferManager.queueDownload(book);
        await vi.advanceTimersByTimeAsync(30000);

        const { entries } = readFlowState();
        expect(entries[0]).toMatchObject({ connector: 'webdav', direction: 'pull', kind: 'books' });
        expect(entries[0]?.error).toBeTruthy();
        expect(entries.some((entry) => entry.connector === 'readest-cloud')).toBe(false);
      });

      test('leaves cloud deletes out of the counts', async () => {
        const book = makeBook({ hash: 'h1', title: 'Dune' });
        await setup(makeAppService(), book);

        transferManager.queueDelete(book);
        await vi.advanceTimersByTimeAsync(500);

        expect(readFlowState().entries).toEqual([]);
      });
    });

    test('successful upload calls appService.uploadBook and updates book', async () => {
      const book = makeBook({ hash: 'h1', title: 'Test Upload' });
      const appService = makeAppService();
      const updateBook = vi.fn().mockResolvedValue(undefined);

      await transferManager.initialize(
        appService as never,
        () => [book],
        updateBook,
        translationFn,
      );

      const id = transferManager.queueUpload(book)!;

      // Let the async queue processing run
      await vi.advanceTimersByTimeAsync(500);

      expect(appService['uploadBook']).toHaveBeenCalled();
      expect(updateBook).toHaveBeenCalled();

      const transfer = useTransferStore.getState().transfers[id];
      expect(transfer!.status).toBe('completed');
    });

    test('successful download calls appService.downloadBook and updates book', async () => {
      const book = makeBook({ hash: 'h1', title: 'Test Download' });
      const appService = makeAppService();
      const updateBook = vi.fn().mockResolvedValue(undefined);

      await transferManager.initialize(
        appService as never,
        () => [book],
        updateBook,
        translationFn,
      );

      const id = transferManager.queueDownload(book)!;

      await vi.advanceTimersByTimeAsync(500);

      expect(appService['downloadBook']).toHaveBeenCalled();
      expect(updateBook).toHaveBeenCalled();

      const transfer = useTransferStore.getState().transfers[id];
      expect(transfer!.status).toBe('completed');
    });

    test.each([
      'webdav',
      'googleDrive',
      's3',
      'onedrive',
      'icloud',
    ] as const)('downloads queued books through %s without calling Readest Cloud', async (provider) => {
      const book = makeBook({ uploadedAt: 1000 });
      const appService = makeAppService();
      const updateBook = vi.fn();
      setCachedUserPlan('plus');
      useSettingsStore.setState({
        settings: {
          ...useSettingsStore.getState().settings,
          readestCloud: { enabled: false },
          [provider]: { enabled: true },
        } as SystemSettings,
      });
      await transferManager.initialize(
        appService as never,
        () => [book],
        updateBook,
        translationFn,
      );

      const id = transferManager.queueDownload(book, 10, true)!;
      await vi.advanceTimersByTimeAsync(500);

      expect(runFileBookDownload).toHaveBeenCalledWith(
        expect.objectContaining({ getAppService: expect.any(Function) }),
        expect.objectContaining({ hash: book.hash }),
        expect.any(Function),
        id,
      );
      expect(appService['downloadBook']).not.toHaveBeenCalled();
      expect(updateBook).toHaveBeenCalledWith({ ...book, downloadedAt: expect.any(Number) });
      expect(useTransferStore.getState().transfers[id]?.status).toBe('completed');
    });

    test.each([
      true,
      false,
    ])('falls back to Readest Cloud only when enabled (%s) after a file-provider miss', async (readestEnabled) => {
      const book = makeBook({ uploadedAt: 1000 });
      const appService = makeAppService();
      const updateBook = vi.fn();
      setCachedUserPlan('plus');
      useSettingsStore.setState({
        settings: {
          version: 1,
          readestCloud: { enabled: readestEnabled },
          s3: { enabled: true },
        } as SystemSettings,
      });
      vi.mocked(runFileBookDownload).mockResolvedValue(false);
      await transferManager.initialize(
        appService as never,
        () => [book],
        updateBook,
        translationFn,
      );

      const id = transferManager.queueDownload(book)!;
      await vi.advanceTimersByTimeAsync(500);

      expect(runFileBookDownload).toHaveBeenCalled();
      expect(appService['downloadBook']).toHaveBeenCalledTimes(readestEnabled ? 1 : 0);
      expect(updateBook).toHaveBeenCalledTimes(readestEnabled ? 1 : 0);
      expect(!!updateBook.mock.lastCall?.[0].downloadedAt).toBe(readestEnabled);
      const transfer = useTransferStore.getState().transfers[id]!;
      if (readestEnabled) {
        expect(transfer.status).toBe('completed');
      } else {
        expect(transfer.status).not.toBe('completed');
        expect(transfer.retryCount).toBeGreaterThan(0);
      }
    });

    test('provider-owned file activity persists without occupying queue slots or being retried', async () => {
      const book = makeBook();
      const appService = makeAppService();
      await transferManager.initialize(appService as never, () => [book], vi.fn(), translationFn);
      const store = useTransferStore.getState();
      const fileId = store.addFileTransfer('s3', '/Readest/library.json', 'download');
      transferManager.cancelTransfer(fileId);
      expect(useTransferStore.getState().transfers[fileId]?.status).toBe('in_progress');
      const id = transferManager.queueDownload(book)!;
      await vi.advanceTimersByTimeAsync(500);
      expect(useTransferStore.getState().transfers[id]?.status).toBe('completed');
      store.setTransferStatus(fileId, 'failed', 'Offline');
      transferManager.retryAllFailed();
      expect(useTransferStore.getState().transfers[fileId]?.status).toBe('failed');
      const persisted = JSON.parse(localStorage.getItem('readest_transfer_queue')!);
      expect(persisted.transfers[fileId]).toMatchObject({ provider: 's3', status: 'failed' });
    });

    test('successful delete calls appService.deleteBook', async () => {
      const book = makeBook({ hash: 'h1', title: 'Test Delete' });
      const appService = makeAppService();
      const updateBook = vi.fn().mockResolvedValue(undefined);

      await transferManager.initialize(
        appService as never,
        () => [book],
        updateBook,
        translationFn,
      );

      const id = transferManager.queueDelete(book)!;

      await vi.advanceTimersByTimeAsync(500);

      expect(appService['deleteBook']).toHaveBeenCalled();

      const transfer = useTransferStore.getState().transfers[id];
      expect(transfer!.status).toBe('completed');
    });

    describe('reading the book during a transfer (#9146)', () => {
      const saveLibraryBooks = vi.fn().mockResolvedValue(undefined);
      const envConfig = {
        getAppService: async () => ({ saveLibraryBooks }),
      } as unknown as EnvConfigType;
      const turnPage = () =>
        useLibraryStore.getState().updateBookProgress('h1', [50, 100], 'reading');
      const savedBook = () => saveLibraryBooks.mock.lastCall![0][0] as Book;
      // What cloudService.uploadBook sets on the book it is given.
      const finishUpload = (b: Book, at: number) => {
        b.deletedAt = null;
        b.fileSyncDeletionRequestedAt = null;
        b.updatedAt = b.uploadedAt = b.downloadedAt = b.coverDownloadedAt = at;
      };

      const setup = async (overrides: Partial<Book> = {}) => {
        const book = makeBook({ hash: 'h1', progress: [1, 100], ...overrides });
        useLibraryStore.getState().setLibrary([book]);
        const appService = makeAppService();
        await transferManager.initialize(
          appService as never,
          () => useLibraryStore.getState().library,
          (b) => useLibraryStore.getState().updateBook(envConfig, b),
          translationFn,
        );
        return { book, appService };
      };

      test('an upload keeps the new progress and saves what the upload set', async () => {
        const { book, appService } = await setup({ deletedAt: 1500 });
        const finishedAt = Date.now() + 1000;
        (appService['uploadBook'] as Mock).mockImplementation(async (b: Book) => {
          turnPage();
          finishUpload(b, finishedAt);
        });

        transferManager.queueUpload(book);
        await vi.advanceTimersByTimeAsync(500);

        expect(savedBook().progress).toEqual([50, 100]);
        expect(savedBook()).toMatchObject({
          readingStatus: 'reading',
          deletedAt: null,
          fileSyncDeletionRequestedAt: null,
          updatedAt: finishedAt,
          uploadedAt: expect.any(Number),
          downloadedAt: finishedAt,
          coverDownloadedAt: finishedAt,
        });
      });

      test.each([
        ['after a page turn', true],
        ['without a page turn', false],
      ])('a book deleted during its upload stays deleted (%s) (#9229)', async (_name, turned) => {
        const { book, appService } = await setup();
        const deletedAt = Date.now();
        (appService['uploadBook'] as Mock).mockImplementation(async (b: Book) => {
          if (turned) turnPage();
          const current = useLibraryStore.getState().library[0]!;
          markBookDeleted(current, deletedAt, false);
          await useLibraryStore.getState().updateBook(envConfig, current);
          finishUpload(b, deletedAt + 1000);
        });

        transferManager.queueUpload(book);
        await vi.advanceTimersByTimeAsync(500);

        expect(savedBook()).toMatchObject({
          deletedAt,
          fileSyncDeletionRequestedAt: deletedAt,
          downloadedAt: null,
          coverDownloadedAt: null,
          uploadedAt: expect.any(Number),
        });
      });

      test('a local copy removed during an upload stays removed (#9229)', async () => {
        const { book, appService } = await setup({ downloadedAt: 1000 });
        (appService['uploadBook'] as Mock).mockImplementation(async (b: Book) => {
          const current = useLibraryStore.getState().library[0]!;
          current.downloadedAt = null;
          await useLibraryStore.getState().updateBook(envConfig, current);
          finishUpload(b, Date.now());
        });

        transferManager.queueUpload(book);
        await vi.advanceTimersByTimeAsync(500);

        expect(savedBook()).toMatchObject({
          downloadedAt: null,
          uploadedAt: expect.any(Number),
        });
      });

      const uploadStatus = () =>
        Object.values(useTransferStore.getState().transfers).find((t) => t.type === 'upload')!
          .status;

      test('a book deleted while its upload waits is never uploaded (#9229)', async () => {
        const { book, appService } = await setup();
        transferManager.pauseQueue();
        transferManager.queueUpload(book);

        transferManager.queueDelete(book, 1, true);
        await vi.advanceTimersByTimeAsync(0);
        transferManager.resumeQueue();
        await vi.advanceTimersByTimeAsync(500);

        expect(uploadStatus()).toBe('cancelled');
        expect(appService['uploadBook']).not.toHaveBeenCalled();
      });

      test('a book deleted during its upload is not reported uploaded (#9229)', async () => {
        const { book, appService } = await setup();
        (appService['uploadBook'] as Mock).mockImplementation(async (b: Book) => {
          const current = useLibraryStore.getState().library[0]!;
          markBookDeleted(current, Date.now(), false);
          await useLibraryStore.getState().updateBook(envConfig, current);
          transferManager.queueDelete(current, 1, true);
          finishUpload(b, Date.now());
        });

        transferManager.queueUpload(book);
        await vi.advanceTimersByTimeAsync(500);

        expect(uploadStatus()).toBe('cancelled');
        expect(eventDispatcher.dispatch).not.toHaveBeenCalledWith(
          'toast',
          expect.objectContaining({ message: 'Book uploaded: Test Book' }),
        );
        // The queued cloud delete still finds the files the upload put there.
        expect(appService['deleteBook']).toHaveBeenCalledWith(
          expect.objectContaining({ uploadedAt: expect.any(Number) }),
          'cloud',
        );
      });

      test('a download keeps the new progress and saves what the download set', async () => {
        const { book, appService } = await setup({ uploadedAt: 1000 });
        (appService['downloadBook'] as Mock).mockImplementation(async (b: Book) => {
          turnPage();
          b.downloadedAt = b.coverDownloadedAt = Date.now();
        });

        transferManager.queueDownload(book);
        await vi.advanceTimersByTimeAsync(500);

        expect(savedBook().progress).toEqual([50, 100]);
        expect(savedBook()).toMatchObject({
          downloadedAt: expect.any(Number),
          coverDownloadedAt: expect.any(Number),
        });
        // The download doesn't stamp updatedAt, so the page turn's must survive.
        expect(savedBook().updatedAt).toBeGreaterThan(2000);
      });

      const downloadStatus = () =>
        Object.values(useTransferStore.getState().transfers).find((t) => t.type === 'download')!
          .status;
      const deleteBook = async (purge = false) => {
        const current = useLibraryStore.getState().library[0]!;
        markBookDeleted(current, Date.now(), purge);
        await useLibraryStore.getState().updateBook(envConfig, current);
      };

      test.each([
        ['deleted', false],
        ['purged', true],
      ])('a book %s during its download loses the file again (#9232)', async (_name, purge) => {
        const { book, appService } = await setup({ uploadedAt: 1000 });
        (appService['downloadBook'] as Mock).mockImplementation(async (b: Book) => {
          await deleteBook(purge);
          b.downloadedAt = b.coverDownloadedAt = Date.now();
        });

        transferManager.queueDownload(book);
        await vi.advanceTimersByTimeAsync(500);

        expect(useLibraryStore.getState().library[0]).toMatchObject({
          deletedAt: expect.any(Number),
          downloadedAt: null,
          coverDownloadedAt: null,
        });
        expect(appService['deleteBook']).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ hash: 'h1' }),
          'local',
        );
        expect(downloadStatus()).toBe('cancelled');
        expect(eventDispatcher.dispatch).not.toHaveBeenCalled();
      });

      test('a clock set back does not make an old purge count again (#9232)', async () => {
        const { book, appService } = await setup({ uploadedAt: 1000 });
        (appService['downloadBook'] as Mock).mockImplementation(() => deleteBook());
        recordPurge('h1');
        await vi.advanceTimersByTimeAsync(1000);
        vi.setSystemTime(Date.now() - 3_600_000);

        transferManager.queueDownload(book);
        await vi.advanceTimersByTimeAsync(500);

        expect(appService['deleteBook']).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ hash: 'h1' }),
          'local',
        );
      });

      test('Delete All Books during a download leaves no file behind (#9232)', async () => {
        const { book, appService } = await setup({ uploadedAt: 1000 });
        (appService['downloadBook'] as Mock).mockImplementation(async (b: Book) => {
          useLibraryStore.getState().setLibrary([]);
          b.downloadedAt = Date.now();
        });

        transferManager.queueDownload(book);
        await vi.advanceTimersByTimeAsync(500);

        expect(appService['deleteBook']).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ hash: 'h1' }),
          'local',
        );
        expect(downloadStatus()).toBe('cancelled');
        expect(useLibraryStore.getState().library).toEqual([]);
      });

      test('a download that fails after its book was deleted is not retried (#9232)', async () => {
        const { book, appService } = await setup({ uploadedAt: 1000 });
        (appService['downloadBook'] as Mock).mockImplementation(async () => {
          await deleteBook();
          throw new Error('No such file or directory');
        });

        transferManager.queueDownload(book);
        await vi.advanceTimersByTimeAsync(5000);

        expect(downloadStatus()).toBe('cancelled');
        expect(appService['downloadBook']).toHaveBeenCalledTimes(1);
      });

      test('a book deleted while its download waits is never downloaded (#9232)', async () => {
        const { book, appService } = await setup({ uploadedAt: 1000 });
        transferManager.pauseQueue();
        transferManager.queueDownload(book);
        await deleteBook();
        transferManager.resumeQueue();
        await vi.advanceTimersByTimeAsync(500);

        expect(downloadStatus()).toBe('cancelled');
        expect(appService['downloadBook']).not.toHaveBeenCalled();
      });

      test('a cloud delete keeps the new progress and saves what the delete set', async () => {
        const { book, appService } = await setup({ uploadedAt: 1000 });
        (appService['deleteBook'] as Mock).mockImplementation(async (b: Book) => {
          turnPage();
          b.uploadedAt = null;
          b.updatedAt = Date.now() + 1000;
        });

        transferManager.queueDelete(book);
        await vi.advanceTimersByTimeAsync(500);

        expect(savedBook().progress).toEqual([50, 100]);
        expect(savedBook()).toMatchObject({ uploadedAt: null, updatedAt: book.updatedAt });
      });

      test('a cloud delete that stamps nothing keeps the page turn time', async () => {
        const { book, appService } = await setup();
        (appService['deleteBook'] as Mock).mockImplementation(async () => turnPage());

        transferManager.queueDelete(book);
        await vi.advanceTimersByTimeAsync(500);

        expect(savedBook().progress).toEqual([50, 100]);
        expect(savedBook().updatedAt).toBeGreaterThan(2000);
      });
    });

    test('dispatches toast on success for non-background transfers', async () => {
      const book = makeBook({ hash: 'h1', title: 'Toast Book' });
      const appService = makeAppService();

      await transferManager.initialize(
        appService as never,
        () => [book],
        vi.fn().mockResolvedValue(undefined),
        translationFn,
      );

      transferManager.queueUpload(book);
      await vi.advanceTimersByTimeAsync(500);

      expect(eventDispatcher.dispatch).toHaveBeenCalledWith(
        'toast',
        expect.objectContaining({ type: 'info' }),
      );
    });

    test('does not dispatch toast for background transfers', async () => {
      const book = makeBook({ hash: 'h1', title: 'BG Book' });
      const appService = makeAppService();

      await transferManager.initialize(
        appService as never,
        () => [book],
        vi.fn().mockResolvedValue(undefined),
        translationFn,
      );

      transferManager.queueDelete(book, 10, true);
      await vi.advanceTimersByTimeAsync(500);

      // The toast dispatch should not include an 'info' toast
      const calls = (eventDispatcher.dispatch as Mock).mock.calls;
      const infoToasts = calls.filter(
        (c) => c[0] === 'toast' && (c[1] as Record<string, unknown>)?.['type'] === 'info',
      );
      expect(infoToasts).toHaveLength(0);
    });

    describe('waiting to retry a failed transfer', () => {
      const setup = async () => {
        const book = makeBook({ hash: 'h1' });
        const appService = makeAppService();
        const start = Date.now();
        const tries: number[] = [];
        (appService['uploadBook'] as Mock).mockImplementation(async () => {
          tries.push(Math.round((Date.now() - start) / 1000));
          throw new Error('Network fail');
        });
        await transferManager.initialize(
          appService as never,
          () => [book],
          vi.fn().mockResolvedValue(undefined),
          translationFn,
        );
        return { id: transferManager.queueUpload(book)!, tries };
      };

      test('retries wait 2, 4 and 8 seconds, unless asked for', async () => {
        const { tries } = await setup();
        await vi.advanceTimersByTimeAsync(30000);
        expect(tries).toEqual([0, 2, 6, 14]);

        transferManager.retryAllFailed();
        await vi.advanceTimersByTimeAsync(500);
        expect(tries).toEqual([0, 2, 6, 14, 30]);
      });

      test('a transfer cancelled while it waits can be retried at once', async () => {
        const { id, tries } = await setup();
        await vi.advanceTimersByTimeAsync(1000);
        transferManager.cancelTransfer(id);
        transferManager.retryTransfer(id);
        await vi.advanceTimersByTimeAsync(30000);
        // The wait that was cancelled doesn't cut the next one short either.
        expect(tries).toEqual([0, 1, 5, 13]);
      });
    });

    test('failed transfer with retries schedules retry', async () => {
      const book = makeBook({ hash: 'h1', title: 'Retry Book' });
      const appService = makeAppService();
      (appService['uploadBook'] as Mock).mockRejectedValue(new Error('Network fail'));

      await transferManager.initialize(
        appService as never,
        () => [book],
        vi.fn().mockResolvedValue(undefined),
        translationFn,
      );

      const id = transferManager.queueUpload(book)!;
      await vi.advanceTimersByTimeAsync(500);

      // After first failure, retryCount should be incremented and status back to pending
      const transfer = useTransferStore.getState().transfers[id];
      expect(transfer!.retryCount).toBeGreaterThanOrEqual(1);
    });

    test('a failed cloud delete goes once its book is uploaded again', async () => {
      const book = makeBook({ hash: 'h1' });
      const appService = makeAppService();
      (appService['deleteBook'] as Mock).mockRejectedValue(new Error('network error'));
      const updateBook = vi.fn().mockResolvedValue(undefined);
      await transferManager.initialize(
        appService as never,
        () => [book],
        updateBook,
        translationFn,
      );

      const deleteId = transferManager.queueDelete(book)!;
      await vi.advanceTimersByTimeAsync(20000);
      expect(useTransferStore.getState().transfers[deleteId]!.status).toBe('failed');
      (appService['deleteBook'] as Mock).mockClear();

      transferManager.queueUpload(book);
      transferManager.retryAllFailed();
      await vi.advanceTimersByTimeAsync(500);

      expect(appService['uploadBook']).toHaveBeenCalledTimes(1);
      expect(appService['deleteBook']).not.toHaveBeenCalled();
    });

    test('paused queue does not process transfers', async () => {
      const book = makeBook({ hash: 'h1', title: 'Paused Book' });
      const appService = makeAppService();

      await transferManager.initialize(
        appService as never,
        () => [book],
        vi.fn().mockResolvedValue(undefined),
        translationFn,
      );

      transferManager.pauseQueue();
      transferManager.queueUpload(book);

      await vi.advanceTimersByTimeAsync(500);

      // The upload should not have been called because queue is paused
      expect(appService['uploadBook']).not.toHaveBeenCalled();
    });

    test('book not found in library dispatches error', async () => {
      const book = makeBook({ hash: 'not-in-lib', title: 'Missing' });
      const appService = makeAppService();

      await transferManager.initialize(
        appService as never,
        () => [], // empty library
        vi.fn().mockResolvedValue(undefined),
        translationFn,
      );

      transferManager.queueUpload(book);
      await vi.advanceTimersByTimeAsync(20000);

      // After all retries exhausted, error toast should be dispatched
      expect(eventDispatcher.dispatch).toHaveBeenCalledWith(
        'toast',
        expect.objectContaining({ type: 'error' }),
      );
    });
  });

  // ── persistQueue / loadPersistedQueue ────────────────────────────
  describe('persistence', () => {
    test('persistQueue stores transfers to localStorage', async () => {
      const appService = makeAppService();
      await transferManager.initialize(
        appService as never,
        () => [makeBook()],
        vi.fn(),
        translationFn,
      );

      transferManager.queueUpload(makeBook());

      const stored = localStorage.getItem('readest_transfer_queue');
      expect(stored).toBeTruthy();
      const data = JSON.parse(stored!);
      expect(Object.keys(data.transfers).length).toBeGreaterThan(0);
    });

    test('handles missing localStorage gracefully', async () => {
      // Simulate localStorage being undefined
      const originalGetItem = localStorage.getItem;
      localStorage.getItem = () => null;

      const appService = makeAppService();
      // Should not throw
      await expect(
        transferManager.initialize(appService as never, () => [], vi.fn(), translationFn),
      ).resolves.not.toThrow();

      localStorage.getItem = originalGetItem;
    });

    test('handles corrupted localStorage data gracefully', async () => {
      localStorage.setItem('readest_transfer_queue', 'invalid-json{{{');

      const appService = makeAppService();
      // Should not throw
      await expect(
        transferManager.initialize(appService as never, () => [], vi.fn(), translationFn),
      ).resolves.not.toThrow();
    });
  });

  // ── queueReplicaUpload / queueReplicaDownload / queueReplicaDelete ──
  describe('replica transfer queueing', () => {
    const dictFiles = [
      { logical: 'webster.mdx', lfp: 'd1/webster.mdx', byteSize: 1000 },
      { logical: 'webster.mdd', lfp: 'd1/webster.mdd', byteSize: 4000 },
    ];

    test('queueReplicaUpload returns null when not initialized', () => {
      const id = transferManager.queueReplicaUpload(
        'dictionary',
        'd1',
        'Webster',
        dictFiles,
        'Dictionaries',
      );
      expect(id).toBeNull();
    });

    test('queueReplicaUpload creates a kind="replica" transfer with files + base', async () => {
      const appService = makeAppService();
      appService['uploadReplicaFile'] = vi.fn().mockResolvedValue(undefined);
      await transferManager.initialize(appService as never, () => [], vi.fn(), translationFn);

      const id = transferManager.queueReplicaUpload(
        'dictionary',
        'd1',
        'Webster',
        dictFiles,
        'Dictionaries',
        { reincarnation: 'epoch-1' },
      );
      expect(id).toBeTruthy();
      const t = useTransferStore.getState().transfers[id!]!;
      expect(t.kind).toBe('replica');
      expect(t.replicaKind).toBe('dictionary');
      expect(t.replicaId).toBe('d1');
      expect(t.replicaFiles).toEqual(dictFiles);
      expect(t.replicaBase).toBe('Dictionaries');
      expect(t.replicaReincarnation).toBe('epoch-1');
      expect(t.totalBytes).toBe(5000);
    });

    test('queueReplicaUpload returns existing id if same (kind, id) is already queued', async () => {
      const appService = makeAppService();
      appService['uploadReplicaFile'] = vi.fn().mockResolvedValue(undefined);
      await transferManager.initialize(appService as never, () => [], vi.fn(), translationFn);

      const id1 = transferManager.queueReplicaUpload(
        'dictionary',
        'd1',
        'Webster',
        dictFiles,
        'Dictionaries',
      );
      const id2 = transferManager.queueReplicaUpload(
        'dictionary',
        'd1',
        'Webster',
        dictFiles,
        'Dictionaries',
      );
      expect(id1).toBe(id2);
    });

    test('different replicaKinds with same id are distinct queue entries', async () => {
      const appService = makeAppService();
      appService['uploadReplicaFile'] = vi.fn().mockResolvedValue(undefined);
      await transferManager.initialize(appService as never, () => [], vi.fn(), translationFn);

      const dictId = transferManager.queueReplicaUpload(
        'dictionary',
        'shared-hash',
        'D',
        dictFiles,
        'Dictionaries',
      );
      const fontId = transferManager.queueReplicaUpload(
        'font',
        'shared-hash',
        'F',
        [{ logical: 'roboto.ttf', lfp: 'f/roboto.ttf', byteSize: 200000 }],
        'Fonts',
      );
      expect(dictId).not.toBe(fontId);
    });

    test('queueReplicaDownload creates a download-typed transfer', async () => {
      const appService = makeAppService();
      appService['downloadReplicaFile'] = vi.fn().mockResolvedValue(undefined);
      await transferManager.initialize(appService as never, () => [], vi.fn(), translationFn);

      const id = transferManager.queueReplicaDownload(
        'dictionary',
        'd1',
        'Webster',
        dictFiles,
        'Dictionaries',
      );
      const t = useTransferStore.getState().transfers[id!]!;
      expect(t.type).toBe('download');
      expect(t.replicaFiles).toEqual(dictFiles);
    });

    test('executing a replica download passes the transfer base to downloadReplicaFile', async () => {
      const appService = makeAppService();
      const downloadSpy = vi.fn().mockResolvedValue(undefined);
      appService['downloadReplicaFile'] = downloadSpy;
      await transferManager.initialize(appService as never, () => [], vi.fn(), translationFn);

      transferManager.queueReplicaDownload(
        'dictionary',
        'content-hash-abc',
        'Webster',
        [{ logical: 'webster.mdx', lfp: 'bundle-1/webster.mdx', byteSize: 1000 }],
        'Dictionaries',
      );

      // Drain the queue.
      await vi.runAllTimersAsync();
      await Promise.resolve();
      await Promise.resolve();

      expect(downloadSpy).toHaveBeenCalledOnce();
      // Args: (kind, replicaId, filename, lfp, base, onProgress)
      const call = downloadSpy.mock.calls[0]!;
      expect(call[0]).toBe('dictionary');
      expect(call[1]).toBe('content-hash-abc');
      expect(call[2]).toBe('webster.mdx');
      expect(call[3]).toBe('bundle-1/webster.mdx');
      expect(call[4]).toBe('Dictionaries');
    });

    test('queueReplicaDelete creates a delete-typed transfer with filename list', async () => {
      const appService = makeAppService();
      appService['deleteReplicaBundle'] = vi.fn().mockResolvedValue(undefined);
      await transferManager.initialize(appService as never, () => [], vi.fn(), translationFn);

      const id = transferManager.queueReplicaDelete('dictionary', 'd1', 'Webster', [
        'webster.mdx',
        'webster.mdd',
      ]);
      const t = useTransferStore.getState().transfers[id!]!;
      expect(t.type).toBe('delete');
      expect(t.replicaFiles?.map((f) => f.logical)).toEqual(['webster.mdx', 'webster.mdd']);
    });

    // A delete that is still waiting would take the new upload with it.
    test('an upload and a delete of the same files never wait side by side', async () => {
      await transferManager.initialize(makeAppService() as never, () => [], vi.fn(), translationFn);
      useTransferStore.setState({ isQueuePaused: true });
      const waiting = () =>
        Object.values(useTransferStore.getState().transfers).map((t) => `${t.replicaId} ${t.type}`);
      const upload = () =>
        transferManager.queueReplicaUpload('texture', 'a', 'Paper', dictFiles, 'Images');

      upload();
      transferManager.queueReplicaDelete('texture', 'b', 'Linen', ['linen.png']);
      transferManager.queueReplicaDelete('texture', 'a', 'Paper', ['paper.png']);
      expect(waiting()).toEqual(['b delete', 'a delete']);

      upload();
      expect(waiting()).toEqual(['b delete', 'a upload']);
    });

    // Retry All and a reload both bring unfinished transfers back.
    test('a cancelled or running transfer is dropped once the opposite is asked for', async () => {
      await transferManager.initialize(makeAppService() as never, () => [], vi.fn(), translationFn);
      useTransferStore.setState({ isQueuePaused: true });
      const types = () => Object.values(useTransferStore.getState().transfers).map((t) => t.type);
      const upload = () =>
        transferManager.queueReplicaUpload('texture', 'a', 'Paper', dictFiles, 'Images')!;
      const remove = () =>
        transferManager.queueReplicaDelete('texture', 'a', 'Paper', ['paper.png'])!;

      transferManager.cancelTransfer(remove());
      const running = upload();
      expect(types()).toEqual(['upload']);

      useTransferStore.getState().setTransferStatus(running, 'in_progress');
      remove();
      expect(types()).toEqual(['delete']);
      const saved = JSON.parse(localStorage.getItem('readest_transfer_queue')!);
      expect(Object.values<TransferItem>(saved.transfers).map((t) => t.type)).toEqual(['delete']);
    });

    test('an upload waits for a running delete of the same files to end', async () => {
      const calls: string[] = [];
      let finish = () => {};
      const appService = makeAppService();
      appService['deleteReplicaBundle'] = vi.fn(() => {
        calls.push('delete');
        return new Promise<void>((resolve) => (finish = resolve));
      });
      appService['uploadReplicaFile'] = vi.fn(async () => {
        calls.push('upload');
      });
      await transferManager.initialize(appService as never, () => [], vi.fn(), translationFn);
      transferManager.queueReplicaDelete('texture', 'a', 'Paper', ['paper.png']);
      await vi.advanceTimersByTimeAsync(200);

      transferManager.queueReplicaUpload('texture', 'a', 'Paper', [dictFiles[0]!], 'Images');
      await vi.advanceTimersByTimeAsync(500);
      expect(calls).toEqual(['delete']);

      finish();
      await vi.advanceTimersByTimeAsync(500);
      expect(calls).toEqual(['delete', 'upload']);
      expect(
        Object.values(useTransferStore.getState().transfers).map((t) => `${t.type} ${t.status}`),
      ).toEqual(['upload completed']);
    });
  });

  // Replica transfers are background sync (fonts / textures / dictionaries /
  // OPDS catalogs pull and push on their own). They must never toast — a
  // library with a dozen synced fonts otherwise fires a dozen success toasts
  // on a fresh device, and a dozen "Failed to download file" toasts when the
  // download breaks (issue #5675).
  describe('replica transfers are silent background work', () => {
    const makeReplicaAppService = () =>
      ({
        uploadBook: vi.fn().mockResolvedValue(undefined),
        downloadBook: vi.fn().mockResolvedValue(undefined),
        deleteBook: vi.fn().mockResolvedValue(undefined),
        uploadReplicaFile: vi.fn().mockResolvedValue(undefined),
        downloadReplicaFile: vi.fn().mockResolvedValue(undefined),
        isMacOSApp: false,
      }) as Record<string, unknown>;

    const replicaFiles = [{ logical: 'Georgia.ttf', lfp: 'b1/Georgia.ttf', byteSize: 10 }];

    const toastsOfType = (type: string) =>
      (eventDispatcher.dispatch as Mock).mock.calls.filter(
        (c) => c[0] === 'toast' && (c[1] as Record<string, unknown>)?.['type'] === type,
      );

    test('queueReplicaDownload marks the transfer as background', async () => {
      const appService = makeReplicaAppService();
      await transferManager.initialize(appService as never, () => [], vi.fn(), translationFn);

      const id = transferManager.queueReplicaDownload(
        'font',
        'c1',
        'Georgia Regular',
        replicaFiles,
        'Fonts',
      );
      expect(useTransferStore.getState().transfers[id!]!.isBackground).toBe(true);
    });

    test('queueReplicaUpload marks the transfer as background', async () => {
      const appService = makeReplicaAppService();
      await transferManager.initialize(appService as never, () => [], vi.fn(), translationFn);

      const id = transferManager.queueReplicaUpload(
        'font',
        'c1',
        'Georgia Regular',
        replicaFiles,
        'Fonts',
      );
      expect(useTransferStore.getState().transfers[id!]!.isBackground).toBe(true);
    });

    test('a successful replica download dispatches no toast', async () => {
      const appService = makeReplicaAppService();
      await transferManager.initialize(appService as never, () => [], vi.fn(), translationFn);

      transferManager.queueReplicaDownload('font', 'c1', 'Georgia Regular', replicaFiles, 'Fonts');
      await vi.advanceTimersByTimeAsync(500);

      expect(toastsOfType('info')).toHaveLength(0);
    });

    test('a failing replica download dispatches no error toast once retries are exhausted', async () => {
      const appService = makeReplicaAppService();
      // Native Tauri rejections arrive as plain strings, which is what the
      // real os-error-2 failure looks like.
      appService['downloadReplicaFile'] = vi
        .fn()
        .mockRejectedValue('No such file or directory (os error 2)');
      await transferManager.initialize(appService as never, () => [], vi.fn(), translationFn);

      const id = transferManager.queueReplicaDownload(
        'font',
        'c1',
        'Georgia Regular',
        replicaFiles,
        'Fonts',
      );
      await vi.advanceTimersByTimeAsync(60000);

      expect(useTransferStore.getState().transfers[id!]!.status).toBe('failed');
      expect(toastsOfType('error')).toHaveLength(0);
    });

    test('a failing foreground book upload still toasts', async () => {
      const book = makeBook({ hash: 'h1', title: 'Loud Book' });
      const appService = makeReplicaAppService();
      (appService['uploadBook'] as Mock).mockRejectedValue(new Error('Network fail'));
      await transferManager.initialize(appService as never, () => [book], vi.fn(), translationFn);

      transferManager.queueUpload(book);
      await vi.advanceTimersByTimeAsync(60000);

      expect(toastsOfType('error').length).toBeGreaterThan(0);
    });
  });
});
