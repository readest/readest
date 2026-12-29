// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  selectActiveBookDownloadProgress,
  useTransferStore,
  TransferItem,
  TransferStatus,
} from '@/store/transferStore';
import { INDETERMINATE_PROGRESS } from '@/utils/transfer';

const initialState = {
  transfers: {} as Record<string, TransferItem>,
  isQueuePaused: false,
  isTransferQueueOpen: false,
  maxConcurrent: 2,
  activeCount: 0,
};

beforeEach(() => {
  useTransferStore.setState(initialState);
});

describe('provider file history', () => {
  test('file log entries cannot be retried or consume queue slots', () => {
    const store = useTransferStore.getState();
    const id = store.addFileTransfer('s3', '/Readest/library.json', 'download');
    expect(store.getPendingTransfers()).toEqual([]);
    expect(store.getActiveTransfers()).toEqual([]);
    store.setTransferStatus(id, 'failed', 'Offline');
    store.retryTransfer(id);
    expect(useTransferStore.getState().transfers[id]?.status).toBe('failed');
    expect(store.getFailedTransfers()).toHaveLength(1);
  });

  test('bounds completed file history while retaining active files and queued jobs', () => {
    const store = useTransferStore.getState();
    const queued = store.addTransfer('hash', 'Book', 'download');
    const active = store.addFileTransfer('s3', '/Readest/active.json', 'download');
    for (let i = 0; i < 510; i++) {
      const id = store.addFileTransfer('s3', `/Readest/${i}.json`, 'upload');
      store.setTransferStatus(id, 'completed');
    }
    store.addFileTransfer('s3', '/Readest/latest.json', 'download');
    const transfers = useTransferStore.getState().transfers;
    expect(Object.values(transfers).filter((row) => row.status === 'completed')).toHaveLength(500);
    expect(transfers[queued]?.status).toBe('pending');
    expect(transfers[active]?.status).toBe('in_progress');
  });

  test('restores interrupted file activity as cancelled history, never pending work', () => {
    const store = useTransferStore.getState();
    const id = store.addFileTransfer('s3', '/Readest/library.json', 'upload');
    store.restoreTransfers(useTransferStore.getState().transfers, false);
    expect(useTransferStore.getState().transfers[id]).toMatchObject({ status: 'cancelled' });
    expect(store.getPendingTransfers()).toEqual([]);
  });
});

describe('transferStore', () => {
  // ── addTransfer ──────────────────────────────────────────────────
  describe('addTransfer', () => {
    test('adds a transfer with correct defaults', () => {
      const id = useTransferStore.getState().addTransfer('hash1', 'Book One', 'upload');
      const transfer = useTransferStore.getState().transfers[id];
      expect(transfer).toBeDefined();
      expect(transfer!.bookHash).toBe('hash1');
      expect(transfer!.bookTitle).toBe('Book One');
      expect(transfer!.type).toBe('upload');
      expect(transfer!.status).toBe('pending');
      expect(transfer!.progress).toBe(0);
      expect(transfer!.retryCount).toBe(0);
      expect(transfer!.maxRetries).toBe(3);
      expect(transfer!.priority).toBe(10);
      expect(transfer!.isBackground).toBe(false);
    });

    test('accepts custom priority and isBackground', () => {
      const id = useTransferStore.getState().addTransfer('hash2', 'Book Two', 'download', 1, true);
      const transfer = useTransferStore.getState().transfers[id]!;
      expect(transfer.priority).toBe(1);
      expect(transfer.isBackground).toBe(true);
    });

    test('returns a unique id', () => {
      const id1 = useTransferStore.getState().addTransfer('h1', 'B1', 'upload');
      const id2 = useTransferStore.getState().addTransfer('h2', 'B2', 'download');
      expect(id1).not.toBe(id2);
    });
  });

  // ── removeTransfer ───────────────────────────────────────────────
  describe('removeTransfer', () => {
    test('removes an existing transfer', () => {
      const id = useTransferStore.getState().addTransfer('h', 'B', 'upload');
      expect(useTransferStore.getState().transfers[id]).toBeDefined();
      useTransferStore.getState().removeTransfer(id);
      expect(useTransferStore.getState().transfers[id]).toBeUndefined();
    });

    test('does not throw when removing a non-existent transfer', () => {
      expect(() => useTransferStore.getState().removeTransfer('nonexistent')).not.toThrow();
    });
  });

  // ── updateTransferProgress ───────────────────────────────────────
  describe('updateTransferProgress', () => {
    test('updates progress, transferred bytes, total bytes, and speed', () => {
      const id = useTransferStore.getState().addTransfer('h', 'B', 'upload');
      useTransferStore.getState().updateTransferProgress(id, 50, 500, 1000, 100);
      const t = useTransferStore.getState().transfers[id]!;
      expect(t.progress).toBe(50);
      expect(t.transferredBytes).toBe(500);
      expect(t.totalBytes).toBe(1000);
      expect(t.transferSpeed).toBe(100);
    });

    test('is a no-op for a non-existent transfer', () => {
      const before = { ...useTransferStore.getState().transfers };
      useTransferStore.getState().updateTransferProgress('nope', 10, 10, 100, 5);
      expect(useTransferStore.getState().transfers).toEqual(before);
    });

    test('re-applying identical values keeps the same state reference (READEST-2)', () => {
      const id = useTransferStore.getState().addTransfer('h', 'B', 'upload');
      useTransferStore.getState().updateTransferProgress(id, 50, 500, 1000, 100);
      const before = useTransferStore.getState().transfers;
      // A repeated write with unchanged values must not allocate a new state,
      // otherwise subscribers re-render and can drive an update loop.
      useTransferStore.getState().updateTransferProgress(id, 50, 500, 1000, 100);
      expect(useTransferStore.getState().transfers).toBe(before);
    });

    test('a speed-only change is a no-op (transferSpeed is time-derived) (READEST-2)', () => {
      const id = useTransferStore.getState().addTransfer('h', 'B', 'upload');
      useTransferStore.getState().updateTransferProgress(id, 50, 500, 1000, 100);
      const before = useTransferStore.getState().transfers;
      // transferSpeed is recomputed from wall-clock time on every emission, so it
      // almost always differs; a speed-only delta (same progress + bytes) must
      // not allocate a new state, or the no-op guard never fires.
      useTransferStore.getState().updateTransferProgress(id, 50, 500, 1000, 173);
      expect(useTransferStore.getState().transfers).toBe(before);
    });
  });

  // ── setTransferStatus ────────────────────────────────────────────
  describe('setTransferStatus', () => {
    test('sets status to in_progress and records startedAt', () => {
      const id = useTransferStore.getState().addTransfer('h', 'B', 'upload');
      useTransferStore.getState().setTransferStatus(id, 'in_progress');
      const t = useTransferStore.getState().transfers[id]!;
      expect(t.status).toBe('in_progress');
      expect(t.startedAt).toBeDefined();
      expect(t.completedAt).toBeUndefined();
    });

    test('does not overwrite startedAt if already set', () => {
      const id = useTransferStore.getState().addTransfer('h', 'B', 'upload');
      useTransferStore.getState().setTransferStatus(id, 'in_progress');
      const startedAt = useTransferStore.getState().transfers[id]!.startedAt;
      useTransferStore.getState().setTransferStatus(id, 'in_progress');
      expect(useTransferStore.getState().transfers[id]!.startedAt).toBe(startedAt);
    });

    test('sets completedAt for completed status', () => {
      const id = useTransferStore.getState().addTransfer('h', 'B', 'upload');
      useTransferStore.getState().setTransferStatus(id, 'completed');
      const t = useTransferStore.getState().transfers[id]!;
      expect(t.status).toBe('completed');
      expect(t.completedAt).toBeDefined();
    });

    test('sets completedAt for failed status and records error', () => {
      const id = useTransferStore.getState().addTransfer('h', 'B', 'upload');
      useTransferStore.getState().setTransferStatus(id, 'failed', 'Network error');
      const t = useTransferStore.getState().transfers[id]!;
      expect(t.status).toBe('failed');
      expect(t.error).toBe('Network error');
      expect(t.completedAt).toBeDefined();
    });

    test('sets completedAt for cancelled status', () => {
      const id = useTransferStore.getState().addTransfer('h', 'B', 'upload');
      useTransferStore.getState().setTransferStatus(id, 'cancelled');
      const t = useTransferStore.getState().transfers[id]!;
      expect(t.status).toBe('cancelled');
      expect(t.completedAt).toBeDefined();
    });

    const add = {
      book: (item: string) => useTransferStore.getState().addTransfer(item, 'B', 'upload'),
      replica: (item: string) =>
        useTransferStore.getState().addReplicaTransfer('font', item, 'F', 'upload'),
      file: (item: string) => useTransferStore.getState().addFileTransfer('s3', item, 'upload'),
    };
    const run = (id: string, result: TransferStatus) => {
      useTransferStore.getState().setTransferStatus(id, 'in_progress');
      useTransferStore.getState().setTransferStatus(id, result);
    };

    test.each([
      'book',
      'replica',
      'file',
    ] as const)('a completed %s transfer clears the earlier tries that failed', (kind) => {
      run(add[kind]('one'), 'failed');
      useTransferStore.getState().setTransferStatus(add[kind]('one'), 'cancelled');
      const other = add[kind]('two');
      run(other, 'failed');
      const again = add[kind]('one');
      expect(useTransferStore.getState().getQueueStats().failed).toBe(3);
      run(again, 'completed');
      expect(Object.keys(useTransferStore.getState().transfers)).toEqual([other, again]);
    });

    test('a completed transfer keeps a failure of another direction, kind or provider', () => {
      const store = useTransferStore.getState();
      const failed = [
        store.addTransfer('one', 'B', 'download'),
        store.addReplicaTransfer('dictionary', 'one', 'D', 'upload'),
        store.addFileTransfer('webdav', 'one', 'upload'),
      ];
      failed.forEach((id) => run(id, 'failed'));
      Object.values(add).forEach((addOne) => run(addOne('one'), 'completed'));
      expect(store.getFailedTransfers().map((t) => t.id)).toEqual(failed);
    });

    describe('tries that start one second apart', () => {
      beforeEach(() => {
        vi.useFakeTimers();
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      test('a completed transfer keeps the failure of a try that started after it', () => {
        const older = add.file('one');
        vi.advanceTimersByTime(1000);
        const newer = add.file('one');
        run(newer, 'failed');
        run(older, 'completed');
        const failed = useTransferStore.getState().getFailedTransfers();
        expect(failed.map((t) => t.id)).toEqual([newer]);
      });

      test('an older entry that works when retried clears the newer one that failed', () => {
        const older = add.book('one');
        run(older, 'failed');
        vi.advanceTimersByTime(1000);
        run(add.book('one'), 'failed');
        vi.advanceTimersByTime(1000);
        useTransferStore.getState().retryTransfer(older);
        run(older, 'completed');
        expect(Object.keys(useTransferStore.getState().transfers)).toEqual([older]);
      });

      test('an automatic retry that works clears a failure from before the retry', () => {
        const uploading = add.book('one');
        run(uploading, 'pending');
        vi.advanceTimersByTime(1000);
        run(add.book('one'), 'failed');
        vi.advanceTimersByTime(1000);
        run(uploading, 'completed');
        expect(Object.keys(useTransferStore.getState().transfers)).toEqual([uploading]);
      });
    });

    test('is a no-op for a non-existent transfer', () => {
      const before = { ...useTransferStore.getState().transfers };
      useTransferStore.getState().setTransferStatus('nope', 'completed');
      expect(useTransferStore.getState().transfers).toEqual(before);
    });
  });

  // ── retryTransfer ────────────────────────────────────────────────
  describe('retryTransfer', () => {
    test('resets a failed transfer to pending', () => {
      const id = useTransferStore.getState().addTransfer('h', 'B', 'upload');
      useTransferStore.getState().setTransferStatus(id, 'in_progress');
      useTransferStore.getState().updateTransferProgress(id, 50, 500, 1000, 100);
      useTransferStore.getState().setTransferStatus(id, 'failed', 'timeout');

      useTransferStore.getState().retryTransfer(id);
      const t = useTransferStore.getState().transfers[id]!;
      expect(t.status).toBe('pending');
      expect(t.progress).toBe(0);
      expect(t.transferredBytes).toBe(0);
      expect(t.transferSpeed).toBe(0);
      expect(t.error).toBeUndefined();
      expect(t.startedAt).toBeUndefined();
      expect(t.completedAt).toBeUndefined();
    });

    test('is a no-op for a non-existent transfer', () => {
      const before = { ...useTransferStore.getState().transfers };
      useTransferStore.getState().retryTransfer('nope');
      expect(useTransferStore.getState().transfers).toEqual(before);
    });
  });

  // ── incrementRetryCount ──────────────────────────────────────────
  describe('incrementRetryCount', () => {
    test('increments retry count by 1', () => {
      const id = useTransferStore.getState().addTransfer('h', 'B', 'upload');
      expect(useTransferStore.getState().transfers[id]!.retryCount).toBe(0);
      useTransferStore.getState().incrementRetryCount(id);
      expect(useTransferStore.getState().transfers[id]!.retryCount).toBe(1);
      useTransferStore.getState().incrementRetryCount(id);
      expect(useTransferStore.getState().transfers[id]!.retryCount).toBe(2);
    });

    test('is a no-op for a non-existent transfer', () => {
      const before = { ...useTransferStore.getState().transfers };
      useTransferStore.getState().incrementRetryCount('nope');
      expect(useTransferStore.getState().transfers).toEqual(before);
    });
  });

  // ── pauseQueue / resumeQueue ─────────────────────────────────────
  describe('pauseQueue / resumeQueue', () => {
    test('pauseQueue sets isQueuePaused to true', () => {
      useTransferStore.getState().pauseQueue();
      expect(useTransferStore.getState().isQueuePaused).toBe(true);
    });

    test('resumeQueue sets isQueuePaused to false', () => {
      useTransferStore.getState().pauseQueue();
      useTransferStore.getState().resumeQueue();
      expect(useTransferStore.getState().isQueuePaused).toBe(false);
    });
  });

  // ── clearCompleted ───────────────────────────────────────────────
  describe('clearCompleted', () => {
    test('removes only completed transfers', () => {
      const id1 = useTransferStore.getState().addTransfer('h1', 'B1', 'upload');
      const id2 = useTransferStore.getState().addTransfer('h2', 'B2', 'download');
      const id3 = useTransferStore.getState().addTransfer('h3', 'B3', 'upload');
      useTransferStore.getState().setTransferStatus(id1, 'completed');
      useTransferStore.getState().setTransferStatus(id2, 'failed', 'err');
      // id3 remains pending

      useTransferStore.getState().clearCompleted();
      const transfers = useTransferStore.getState().transfers;
      expect(transfers[id1]).toBeUndefined();
      expect(transfers[id2]).toBeDefined();
      expect(transfers[id3]).toBeDefined();
    });
  });

  // ── clearFailed ──────────────────────────────────────────────────
  describe('clearFailed', () => {
    test('removes failed and cancelled transfers', () => {
      const id1 = useTransferStore.getState().addTransfer('h1', 'B1', 'upload');
      const id2 = useTransferStore.getState().addTransfer('h2', 'B2', 'download');
      const id3 = useTransferStore.getState().addTransfer('h3', 'B3', 'upload');
      const id4 = useTransferStore.getState().addTransfer('h4', 'B4', 'delete');
      useTransferStore.getState().setTransferStatus(id1, 'failed', 'err');
      useTransferStore.getState().setTransferStatus(id2, 'cancelled');
      useTransferStore.getState().setTransferStatus(id3, 'completed');
      // id4 remains pending

      useTransferStore.getState().clearFailed();
      const transfers = useTransferStore.getState().transfers;
      expect(transfers[id1]).toBeUndefined();
      expect(transfers[id2]).toBeUndefined();
      expect(transfers[id3]).toBeDefined();
      expect(transfers[id4]).toBeDefined();
    });
  });

  // ── clearPending ─────────────────────────────────────────────────
  describe('clearPending', () => {
    test('removes only pending transfers', () => {
      const id1 = useTransferStore.getState().addTransfer('h1', 'B1', 'upload');
      const id2 = useTransferStore.getState().addTransfer('h2', 'B2', 'download');
      const id3 = useTransferStore.getState().addTransfer('h3', 'B3', 'upload');
      const id4 = useTransferStore.getState().addTransfer('h4', 'B4', 'delete');
      const id5 = useTransferStore.getState().addTransfer('h5', 'B5', 'upload');
      useTransferStore.getState().setTransferStatus(id1, 'in_progress');
      useTransferStore.getState().setTransferStatus(id2, 'completed');
      useTransferStore.getState().setTransferStatus(id3, 'failed', 'err');
      useTransferStore.getState().setTransferStatus(id4, 'cancelled');
      // id5 remains pending

      useTransferStore.getState().clearPending();
      const transfers = useTransferStore.getState().transfers;
      expect(transfers[id1]).toBeDefined(); // in_progress kept
      expect(transfers[id2]).toBeDefined(); // completed kept
      expect(transfers[id3]).toBeDefined(); // failed kept
      expect(transfers[id4]).toBeDefined(); // cancelled kept
      expect(transfers[id5]).toBeUndefined(); // pending removed
    });

    test('removes retry-pending transfers (status pending with an error message)', () => {
      const id = useTransferStore.getState().addTransfer('h', 'B', 'upload');
      // mimic the retry path: failed -> back to pending with a "Retry x/y" note
      useTransferStore.getState().setTransferStatus(id, 'pending', 'Retry 1/3');
      expect(useTransferStore.getState().transfers[id]!.status).toBe('pending');

      useTransferStore.getState().clearPending();
      expect(useTransferStore.getState().transfers[id]).toBeUndefined();
    });
  });

  // ── clearAll ─────────────────────────────────────────────────────
  describe('clearAll', () => {
    test('removes all transfers', () => {
      useTransferStore.getState().addTransfer('h1', 'B1', 'upload');
      useTransferStore.getState().addTransfer('h2', 'B2', 'download');
      useTransferStore.getState().clearAll();
      expect(Object.keys(useTransferStore.getState().transfers)).toHaveLength(0);
    });
  });

  // ── getter helpers ───────────────────────────────────────────────
  describe('getPendingTransfers', () => {
    test('returns only pending transfers', () => {
      const id1 = useTransferStore.getState().addTransfer('h1', 'B1', 'upload');
      useTransferStore.getState().addTransfer('h2', 'B2', 'download');
      useTransferStore.getState().setTransferStatus(id1, 'in_progress');
      const pending = useTransferStore.getState().getPendingTransfers();
      expect(pending).toHaveLength(1);
      expect(pending[0]!.status).toBe('pending');
    });
  });

  describe('getActiveTransfers', () => {
    test('returns only in_progress transfers', () => {
      const id1 = useTransferStore.getState().addTransfer('h1', 'B1', 'upload');
      useTransferStore.getState().addTransfer('h2', 'B2', 'download');
      useTransferStore.getState().setTransferStatus(id1, 'in_progress');
      const active = useTransferStore.getState().getActiveTransfers();
      expect(active).toHaveLength(1);
      expect(active[0]!.status).toBe('in_progress');
    });
  });

  describe('getFailedTransfers', () => {
    test('returns failed and cancelled transfers', () => {
      const id1 = useTransferStore.getState().addTransfer('h1', 'B1', 'upload');
      const id2 = useTransferStore.getState().addTransfer('h2', 'B2', 'download');
      useTransferStore.getState().addTransfer('h3', 'B3', 'upload');
      useTransferStore.getState().setTransferStatus(id1, 'failed', 'err');
      useTransferStore.getState().setTransferStatus(id2, 'cancelled');
      const failed = useTransferStore.getState().getFailedTransfers();
      expect(failed).toHaveLength(2);
      const statuses = failed.map((f) => f.status);
      expect(statuses).toContain('failed');
      expect(statuses).toContain('cancelled');
    });
  });

  describe('getCompletedTransfers', () => {
    test('returns only completed transfers', () => {
      const id1 = useTransferStore.getState().addTransfer('h1', 'B1', 'upload');
      useTransferStore.getState().addTransfer('h2', 'B2', 'download');
      useTransferStore.getState().setTransferStatus(id1, 'completed');
      const completed = useTransferStore.getState().getCompletedTransfers();
      expect(completed).toHaveLength(1);
      expect(completed[0]!.status).toBe('completed');
    });
  });

  describe('getTransferByBookHash', () => {
    test('finds pending transfer by bookHash and type', () => {
      useTransferStore.getState().addTransfer('hash1', 'B1', 'upload');
      const match = useTransferStore.getState().getTransferByBookHash('hash1', 'upload');
      expect(match).toBeDefined();
      expect(match!.bookHash).toBe('hash1');
    });

    test('finds in_progress transfer by bookHash and type', () => {
      const id = useTransferStore.getState().addTransfer('hash1', 'B1', 'download');
      useTransferStore.getState().setTransferStatus(id, 'in_progress');
      const match = useTransferStore.getState().getTransferByBookHash('hash1', 'download');
      expect(match).toBeDefined();
      expect(match!.status).toBe('in_progress');
    });

    test('returns undefined for completed transfer', () => {
      const id = useTransferStore.getState().addTransfer('hash1', 'B1', 'upload');
      useTransferStore.getState().setTransferStatus(id, 'completed');
      const match = useTransferStore.getState().getTransferByBookHash('hash1', 'upload');
      expect(match).toBeUndefined();
    });

    test('returns undefined when type does not match', () => {
      useTransferStore.getState().addTransfer('hash1', 'B1', 'upload');
      const match = useTransferStore.getState().getTransferByBookHash('hash1', 'download');
      expect(match).toBeUndefined();
    });
  });

  describe('getQueueStats', () => {
    test('returns correct counts for all statuses', () => {
      const id1 = useTransferStore.getState().addTransfer('h1', 'B1', 'upload');
      const id2 = useTransferStore.getState().addTransfer('h2', 'B2', 'download');
      const id3 = useTransferStore.getState().addTransfer('h3', 'B3', 'upload');
      const id4 = useTransferStore.getState().addTransfer('h4', 'B4', 'delete');
      useTransferStore.getState().addTransfer('h5', 'B5', 'upload'); // pending

      useTransferStore.getState().setTransferStatus(id1, 'in_progress');
      useTransferStore.getState().setTransferStatus(id2, 'completed');
      useTransferStore.getState().setTransferStatus(id3, 'failed', 'err');
      useTransferStore.getState().setTransferStatus(id4, 'cancelled');

      const stats = useTransferStore.getState().getQueueStats();
      expect(stats.pending).toBe(1);
      expect(stats.active).toBe(1);
      expect(stats.completed).toBe(1);
      expect(stats.failed).toBe(2); // failed + cancelled
      expect(stats.total).toBe(5);
    });

    test('returns all zeros for empty queue', () => {
      const stats = useTransferStore.getState().getQueueStats();
      expect(stats).toEqual({ pending: 0, active: 0, completed: 0, failed: 0, total: 0 });
    });
  });

  // ── restoreTransfers ─────────────────────────────────────────────
  describe('restoreTransfers', () => {
    test('restores transfers and resets in_progress to pending', () => {
      const now = Date.now();
      const transfers: Record<string, TransferItem> = {
        t1: {
          id: 't1',
          kind: 'book',
          bookHash: 'h1',
          bookTitle: 'B1',
          type: 'upload',
          status: 'in_progress' as TransferStatus,
          progress: 50,
          totalBytes: 1000,
          transferredBytes: 500,
          transferSpeed: 100,
          retryCount: 0,
          maxRetries: 3,
          createdAt: now,
          startedAt: now,
          priority: 10,
          isBackground: false,
        },
        t2: {
          id: 't2',
          kind: 'book',
          bookHash: 'h2',
          bookTitle: 'B2',
          type: 'download',
          status: 'completed' as TransferStatus,
          progress: 100,
          totalBytes: 2000,
          transferredBytes: 2000,
          transferSpeed: 0,
          retryCount: 0,
          maxRetries: 3,
          createdAt: now,
          completedAt: now,
          priority: 10,
          isBackground: false,
        },
      };

      useTransferStore.getState().restoreTransfers(transfers, true);
      const state = useTransferStore.getState();

      // in_progress transfer should be reset to pending
      const t1 = state.transfers['t1']!;
      expect(t1.status).toBe('pending');
      expect(t1.progress).toBe(0);
      expect(t1.transferredBytes).toBe(0);
      expect(t1.transferSpeed).toBe(0);

      // completed transfer should be unchanged
      const t2 = state.transfers['t2']!;
      expect(t2.status).toBe('completed');
      expect(t2.progress).toBe(100);

      // isQueuePaused should be restored
      expect(state.isQueuePaused).toBe(true);
    });

    test('restores with isQueuePaused false', () => {
      useTransferStore.getState().restoreTransfers({}, false);
      expect(useTransferStore.getState().isQueuePaused).toBe(false);
    });
  });

  // ── setIsTransferQueueOpen ───────────────────────────────────────
  describe('setIsTransferQueueOpen', () => {
    test('sets isTransferQueueOpen to true', () => {
      useTransferStore.getState().setIsTransferQueueOpen(true);
      expect(useTransferStore.getState().isTransferQueueOpen).toBe(true);
    });

    test('sets isTransferQueueOpen to false', () => {
      useTransferStore.getState().setIsTransferQueueOpen(true);
      useTransferStore.getState().setIsTransferQueueOpen(false);
      expect(useTransferStore.getState().isTransferQueueOpen).toBe(false);
    });
  });

  // ── setActiveCount ───────────────────────────────────────────────
  describe('setActiveCount', () => {
    test('sets activeCount', () => {
      useTransferStore.getState().setActiveCount(5);
      expect(useTransferStore.getState().activeCount).toBe(5);
    });
  });

  // ── kind discriminator ───────────────────────────────────────────
  describe('replica transfers', () => {
    test('addTransfer defaults kind to "book"', () => {
      const id = useTransferStore.getState().addTransfer('h1', 'B1', 'upload');
      expect(useTransferStore.getState().transfers[id]!.kind).toBe('book');
    });

    test('addReplicaTransfer creates a kind="replica" item with replicaKind/replicaId', () => {
      const id = useTransferStore
        .getState()
        .addReplicaTransfer('dictionary', 'dict-content-hash', 'Webster', 'upload');
      const t = useTransferStore.getState().transfers[id]!;
      expect(t.kind).toBe('replica');
      expect(t.replicaKind).toBe('dictionary');
      expect(t.replicaId).toBe('dict-content-hash');
      expect(t.bookTitle).toBe('Webster');
      expect(t.bookHash).toBe('');
      expect(t.type).toBe('upload');
      expect(t.status).toBe('pending');
    });

    test('addReplicaTransfer accepts custom priority and isBackground', () => {
      const id = useTransferStore
        .getState()
        .addReplicaTransfer('dictionary', 'd1', 'D1', 'download', {
          priority: 1,
          isBackground: true,
        });
      const t = useTransferStore.getState().transfers[id]!;
      expect(t.priority).toBe(1);
      expect(t.isBackground).toBe(true);
    });

    test('addReplicaTransfer stores replicaFiles + replicaBase + computes totalBytes', () => {
      const id = useTransferStore
        .getState()
        .addReplicaTransfer('dictionary', 'd1', 'Webster', 'upload', {
          files: [
            { logical: 'webster.mdx', lfp: 'd1/webster.mdx', byteSize: 1000 },
            { logical: 'webster.mdd', lfp: 'd1/webster.mdd', byteSize: 2500 },
          ],
          base: 'Dictionaries',
        });
      const t = useTransferStore.getState().transfers[id]!;
      expect(t.replicaFiles).toHaveLength(2);
      expect(t.replicaBase).toBe('Dictionaries');
      expect(t.totalBytes).toBe(3500);
    });

    test('getReplicaTransfer finds replica items by (replicaKind, replicaId, type)', () => {
      const id = useTransferStore.getState().addReplicaTransfer('dictionary', 'd1', 'D1', 'upload');
      const found = useTransferStore.getState().getReplicaTransfer('dictionary', 'd1', 'upload');
      expect(found?.id).toBe(id);
    });

    test('getReplicaTransfer returns undefined for completed/failed transfers', () => {
      const id = useTransferStore.getState().addReplicaTransfer('dictionary', 'd1', 'D1', 'upload');
      useTransferStore.getState().setTransferStatus(id, 'completed');
      expect(
        useTransferStore.getState().getReplicaTransfer('dictionary', 'd1', 'upload'),
      ).toBeUndefined();
    });

    test('getReplicaTransfer ignores book transfers', () => {
      useTransferStore.getState().addTransfer('book-hash', 'Book', 'upload');
      expect(
        useTransferStore.getState().getReplicaTransfer('dictionary', 'book-hash', 'upload'),
      ).toBeUndefined();
    });

    test('getTransferByBookHash ignores replica transfers (defensive against bookHash="" collisions)', () => {
      useTransferStore.getState().addReplicaTransfer('dictionary', 'd1', 'D1', 'upload');
      expect(useTransferStore.getState().getTransferByBookHash('', 'upload')).toBeUndefined();
    });

    test('different replicaKinds with same replicaId are distinct', () => {
      const idA = useTransferStore
        .getState()
        .addReplicaTransfer('dictionary', 'shared-hash', 'Dict', 'upload');
      const idB = useTransferStore
        .getState()
        .addReplicaTransfer('font', 'shared-hash', 'Font', 'upload');
      expect(idA).not.toBe(idB);
      expect(
        useTransferStore.getState().getReplicaTransfer('dictionary', 'shared-hash', 'upload')!.id,
      ).toBe(idA);
      expect(
        useTransferStore.getState().getReplicaTransfer('font', 'shared-hash', 'upload')!.id,
      ).toBe(idB);
    });

    test('clearAll removes book and replica transfers alike', () => {
      useTransferStore.getState().addTransfer('h1', 'B1', 'upload');
      useTransferStore.getState().addReplicaTransfer('dictionary', 'd1', 'D1', 'upload');
      useTransferStore.getState().clearAll();
      expect(Object.keys(useTransferStore.getState().transfers)).toHaveLength(0);
    });

    test('getQueueStats counts both book and replica transfers', () => {
      useTransferStore.getState().addTransfer('h1', 'B1', 'upload');
      useTransferStore.getState().addReplicaTransfer('dictionary', 'd1', 'D1', 'upload');
      expect(useTransferStore.getState().getQueueStats().total).toBe(2);
      expect(useTransferStore.getState().getQueueStats().pending).toBe(2);
    });

    test('restoreTransfers fills kind="book" for legacy persisted rows missing the field', () => {
      const legacy = {
        legacy1: {
          id: 'legacy1',
          bookHash: 'h',
          bookTitle: 'Old',
          type: 'upload',
          status: 'pending',
          progress: 0,
          totalBytes: 0,
          transferredBytes: 0,
          transferSpeed: 0,
          retryCount: 0,
          maxRetries: 3,
          createdAt: 1,
          priority: 10,
          isBackground: false,
        } as unknown as TransferItem,
      };
      useTransferStore.getState().restoreTransfers(legacy, false);
      expect(useTransferStore.getState().transfers['legacy1']!.kind).toBe('book');
    });
  });

  // ── selectActiveBookDownloadProgress ─────────────────────────────
  //
  // The cover transfer overlay derives its queue progress from this selector
  // instead of mirroring rows into a second React state. A mirror needs both
  // writers to agree on who owns an entry, and got it wrong three ways: stale
  // completed rows (which persist as history and survive restarts) deleted
  // live progress, rows cleared out of the queue orphaned their entry, and a
  // restored `pending` row painted a frozen 0%.
  describe('selectActiveBookDownloadProgress', () => {
    const row = (over: Partial<TransferItem>): TransferItem =>
      ({
        id: over.id ?? 't1',
        kind: 'book',
        bookHash: 'h1',
        bookTitle: 'Book',
        type: 'download',
        status: 'in_progress',
        progress: 0,
        totalBytes: 0,
        transferredBytes: 0,
        transferSpeed: 0,
        retryCount: 0,
        maxRetries: 3,
        createdAt: 1,
        priority: 10,
        isBackground: false,
        ...over,
      }) as TransferItem;

    const select = (...rows: TransferItem[]) =>
      selectActiveBookDownloadProgress(Object.fromEntries(rows.map((r) => [r.id, r])));

    test('returns an empty map for an empty queue', () => {
      expect(selectActiveBookDownloadProgress({})).toEqual({});
    });

    test('reports an in_progress download as its percentage', () => {
      expect(select(row({ status: 'in_progress', progress: 42 }))).toEqual({ h1: 42 });
    });

    test('reports a pending download as indeterminate, not a frozen 0%', () => {
      // A queued-but-not-started row has no bytes yet. Reporting its literal
      // `progress: 0` renders a stuck "0%" on the cover — which is what a
      // restored row (restoreTransfers resets in_progress -> pending/0) shows
      // on every launch, permanently when the queue is paused.
      expect(select(row({ status: 'pending', progress: 0 }))).toEqual({
        h1: INDETERMINATE_PROGRESS,
      });
    });

    test('ignores completed, failed and cancelled rows', () => {
      expect(
        select(
          row({ id: 'a', bookHash: 'done', status: 'completed', progress: 100 }),
          row({ id: 'b', bookHash: 'bad', status: 'failed', progress: 30 }),
          row({ id: 'c', bookHash: 'gone', status: 'cancelled', progress: 30 }),
        ),
      ).toEqual({});
    });

    test('a stale completed row never masks a live download of the same book', () => {
      // queueDownload only dedups against pending/in_progress rows, so a
      // completed row and a fresh active row for one book coexist. The result
      // must not depend on which is visited first.
      const stale = row({ id: 'old', status: 'completed', progress: 100 });
      const live = row({ id: 'new', status: 'in_progress', progress: 12 });
      expect(select(stale, live)).toEqual({ h1: 12 });
      expect(select(live, stale)).toEqual({ h1: 12 });
    });

    test('ignores uploads, deletes and replica transfers', () => {
      expect(
        select(
          row({ id: 'a', bookHash: 'up', type: 'upload' }),
          row({ id: 'b', bookHash: 'del', type: 'delete' }),
          row({ id: 'c', bookHash: 'rep', kind: 'replica' }),
        ),
      ).toEqual({});
    });
  });
});
