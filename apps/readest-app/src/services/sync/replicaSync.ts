import { acknowledgeBookshelfOperation } from '@/services/bookshelves/journal';
import { HlcGenerator, hlcCompare, hlcMax } from '@/libs/crdt';
import { LocalStorageHlcStore, type HlcSnapshotStore } from '@/libs/hlcStore';
import { ReplicaSyncClient } from '@/libs/replicaSyncClient';
import { eventDispatcher, markSettled, onSettled } from '@/utils/event';
import i18n from '@/i18n/i18n';
import { isStaleRow, ReplicaSyncManager, type CursorStore } from './replicaSyncManager';
import type { ReplicaRow } from '@/types/replica';

const REPLICA_SYNC_READY_EVENT = 'replica-sync-ready';

const _ = (key: string) => i18n.t(key, { defaultValue: key });

/**
 * The server settles a delete against a re-import by the row stamps. A new
 * stamp would outrank what another device did while this change waited, so drop
 * the delete or the revival that the original stamp would have lost.
 */
const settleAgainstServer = async (
  row: ReplicaRow,
  client: Pick<ReplicaSyncClient, 'pull'>,
): Promise<ReplicaRow> => {
  if (!row.deleted_at_ts && !row.reincarnation) return row;
  const newer = (await client.pull(row.kind, row.deleted_at_ts ?? row.updated_at_ts)).find(
    (r) => r.replica_id === row.replica_id,
  );
  if (newer?.reincarnation) return { ...row, deleted_at_ts: null, reincarnation: null };
  if (newer?.deleted_at_ts && hlcCompare(newer.deleted_at_ts, row.updated_at_ts) > 0)
    return { ...row, reincarnation: null };
  return row;
};

export interface ReplicaSyncInitOpts {
  deviceId: string;
  cursorStore: CursorStore;
  hlcStore?: HlcSnapshotStore;
  client?: Pick<ReplicaSyncClient, 'push' | 'pull' | 'pullBatch'>;
}

export interface ReplicaSyncContext {
  manager: ReplicaSyncManager;
  hlc: HlcGenerator;
  deviceId: string;
}

let instance: ReplicaSyncContext | null = null;

/**
 * Subscribe to be notified when `initReplicaSync` completes. Used by
 * useReplicaPull to recover from the boot race where appService
 * resolves first and triggers the hook's effect, but
 * `await service.loadSettings()` hasn't yet returned, so
 * `initReplicaSync` is still pending. The hook reads the singleton
 * synchronously and would early-return with no recovery path; the
 * subscription gives it a way to retry once the singleton lands.
 *
 * Listener fires once the singleton is created. If the singleton
 * already exists when subscribe is called, the listener is invoked
 * synchronously (replay) so callers don't need to deal with the race.
 *
 * Returns an unsubscribe function. Idempotent; safe to call from
 * effect cleanups. Backed by `onSettled('replica-sync-ready')`.
 */
export const subscribeReplicaSyncReady = (listener: () => void): (() => void) =>
  onSettled(REPLICA_SYNC_READY_EVENT, () => listener());

const wrapHlcWithPersistence = (hlc: HlcGenerator, hlcStore: HlcSnapshotStore): HlcGenerator => {
  const originalNext = hlc.next.bind(hlc);
  const originalObserve = hlc.observe.bind(hlc);
  hlc.next = () => {
    const v = originalNext();
    hlcStore.save(hlc.serialize());
    return v;
  };
  hlc.observe = (remote) => {
    originalObserve(remote);
    hlcStore.save(hlc.serialize());
  };
  return hlc;
};

export const initReplicaSync = (opts: ReplicaSyncInitOpts): ReplicaSyncContext => {
  if (instance) return instance;

  const hlcStore = opts.hlcStore ?? new LocalStorageHlcStore();
  const snapshot = hlcStore.load();
  const baseHlc = snapshot
    ? HlcGenerator.restore(snapshot, opts.deviceId)
    : new HlcGenerator(opts.deviceId);
  const hlc = wrapHlcWithPersistence(baseHlc, hlcStore);

  const client = opts.client ?? new ReplicaSyncClient();

  const manager = new ReplicaSyncManager({
    hlc,
    client,
    cursorStore: opts.cursorStore,
    prepareRow: async (queued) => {
      let row = queued;
      if (row.kind === 'bookshelf') {
        const { getUserID } = await import('@/utils/access');
        const { isSyncCategoryEnabled } = await import('./syncCategories');
        if (!isSyncCategoryEnabled('bookshelf') || row.user_id !== (await getUserID())) return null;
      } else {
        if (!isStaleRow(row)) return row;
        try {
          row = await settleAgainstServer(row, client);
        } catch {
          return null; // Stays queued for the next flush; the other rows still go.
        }
      }
      // Fields keep their original stamps so LWW still orders by edit time, but
      // the server rejects a row whose row-level stamp is more than a minute
      // off its clock. An edit that waited that long (offline, or the app in
      // the background) would be refused on a device whose clock is right.
      // Restamp the row envelope only.
      const deleted_at_ts = row.deleted_at_ts && hlc.next();
      // A re-import revives a deleted row only while its stamp is the newer one.
      const restamped = deleted_at_ts && !row.reincarnation ? deleted_at_ts : hlc.next();
      // Never below the row's own stamp: the server doesn't check the fields',
      // so it would store future ones and pass them on to other devices.
      return {
        ...row,
        updated_at_ts: hlcMax(restamped, row.updated_at_ts) ?? restamped,
        deleted_at_ts,
      };
    },
    onAcknowledged: (row) => {
      if (row.kind === 'bookshelf') acknowledgeBookshelfOperation(row);
    },
    // The server refuses changes stamped more than a minute from its own time.
    onClockSkew: () => {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: _(
          "Some changes didn't sync because this device's clock is off. Set the date and time automatically, then try again.",
        ),
      });
    },
  });

  instance = { manager, hlc, deviceId: opts.deviceId };
  void markSettled(REPLICA_SYNC_READY_EVENT);
  return instance;
};

export const getReplicaSync = (): ReplicaSyncContext | null => instance;

export const isReplicaSyncReady = (): boolean => instance !== null;

export const __resetReplicaSyncForTests = (): void => {
  if (instance) {
    instance.manager.stopAutoSync();
  }
  instance = null;
};
