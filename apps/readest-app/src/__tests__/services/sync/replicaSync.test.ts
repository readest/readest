// @vitest-environment node
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  __resetReplicaSyncForTests,
  getReplicaSync,
  initReplicaSync,
  isReplicaSyncReady,
} from '@/services/sync/replicaSync';
import { __resetSettledEventsForTests, eventDispatcher } from '@/utils/event';
import { hlcCompare, hlcPack, removeReplica } from '@/libs/crdt';
import { SyncError } from '@/libs/errors';
import { InMemoryHlcStore } from '@/libs/hlcStore';
import { isReplicaRowAlive } from '@/libs/replicaInterpret';
import { validatePushBatch } from '@/libs/replicaSyncServer';
import type { ReplicaRow, Hlc } from '@/types/replica';
import type { CursorStore } from '@/services/sync/replicaSyncManager';

const makeMemoryCursorStore = (): CursorStore => {
  const map = new Map<string, Hlc>();
  return {
    get: (k) => map.get(k) ?? null,
    set: (k, v) => {
      map.set(k, v);
    },
  };
};

const makeFakeClient = () => ({
  push: vi.fn(async (rows: ReplicaRow[]) => rows),
  pull: vi.fn(async (_kind: string, _since: Hlc | null) => [] as ReplicaRow[]),
});

afterEach(() => {
  __resetReplicaSyncForTests();
  __resetSettledEventsForTests();
});

describe('replicaSync singleton', () => {
  test('getReplicaSync returns null before init', () => {
    expect(getReplicaSync()).toBe(null);
    expect(isReplicaSyncReady()).toBe(false);
  });

  test('initReplicaSync produces a manager + hlc context', () => {
    const ctx = initReplicaSync({
      deviceId: 'dev-a',
      cursorStore: makeMemoryCursorStore(),
      hlcStore: new InMemoryHlcStore(),
      client: makeFakeClient() as never,
    });
    expect(ctx.manager).toBeDefined();
    expect(ctx.hlc).toBeDefined();
    expect(ctx.deviceId).toBe('dev-a');
    expect(isReplicaSyncReady()).toBe(true);
  });

  test('subsequent initReplicaSync calls are idempotent (return same instance)', () => {
    const a = initReplicaSync({
      deviceId: 'dev-a',
      cursorStore: makeMemoryCursorStore(),
      hlcStore: new InMemoryHlcStore(),
      client: makeFakeClient() as never,
    });
    const b = initReplicaSync({
      deviceId: 'dev-different',
      cursorStore: makeMemoryCursorStore(),
      hlcStore: new InMemoryHlcStore(),
      client: makeFakeClient() as never,
    });
    expect(b).toBe(a);
    expect(b.deviceId).toBe('dev-a');
  });

  // #6881: a device clock a few minutes off made the server refuse every
  // bookshelf, font, dictionary and settings change, and nothing said so.
  test('tells the user when the server refuses changes for the device clock', async () => {
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    const client = {
      ...makeFakeClient(),
      push: vi.fn(async () => {
        throw new SyncError('CLOCK_SKEW', 'row timestamp too far from server time', {
          status: 409,
        });
      }),
    };
    const ctx = initReplicaSync({
      deviceId: 'dev-a',
      cursorStore: makeMemoryCursorStore(),
      hlcStore: new InMemoryHlcStore(),
      client: client as never,
    });
    const t = ctx.hlc.next();
    ctx.manager.markDirty({
      user_id: 'u1',
      kind: 'dictionary',
      replica_id: 'd1',
      fields_jsonb: { name: { v: 'd1', t, s: 'dev-a' } },
      manifest_jsonb: null,
      deleted_at_ts: null,
      reincarnation: null,
      updated_at_ts: t,
      schema_version: 1,
    });
    await ctx.manager.flush();

    expect(dispatch).toHaveBeenCalledWith('toast', {
      type: 'error',
      message: expect.stringContaining('clock'),
    });
    dispatch.mockRestore();
  });

  test('hlc.next() persists snapshot to the injected store', () => {
    const hlcStore = new InMemoryHlcStore();
    const ctx = initReplicaSync({
      deviceId: 'dev-a',
      cursorStore: makeMemoryCursorStore(),
      hlcStore,
      client: makeFakeClient() as never,
    });
    expect(hlcStore.load()).toBe(null);
    ctx.hlc.next();
    const snap = hlcStore.load();
    expect(snap).not.toBe(null);
    expect(snap!.counter).toBeGreaterThanOrEqual(0);
  });

  test('hlc.observe() persists snapshot to the injected store', () => {
    const hlcStore = new InMemoryHlcStore();
    const ctx = initReplicaSync({
      deviceId: 'dev-a',
      cursorStore: makeMemoryCursorStore(),
      hlcStore,
      client: makeFakeClient() as never,
    });
    ctx.hlc.observe('fffffffffffff-00000000-dev-other' as Hlc);
    expect(hlcStore.load()).not.toBe(null);
  });

  test('init restores from existing snapshot (counter survives reload)', () => {
    const hlcStore = new InMemoryHlcStore();
    // Choose a future ms so the wall clock won't advance past it during the
    // test — that way next() bumps the counter rather than the ms.
    const futureMs = Date.now() + 30_000;
    hlcStore.save({ physicalMs: futureMs, counter: 42 });
    const ctx = initReplicaSync({
      deviceId: 'dev-a',
      cursorStore: makeMemoryCursorStore(),
      hlcStore,
      client: makeFakeClient() as never,
    });
    const serialized = ctx.hlc.serialize();
    expect(serialized.physicalMs).toBe(futureMs);
    expect(serialized.counter).toBe(42);
    ctx.hlc.next();
    expect(ctx.hlc.serialize().counter).toBe(43);
  });

  test('__resetReplicaSyncForTests clears the singleton', () => {
    initReplicaSync({
      deviceId: 'dev-a',
      cursorStore: makeMemoryCursorStore(),
      hlcStore: new InMemoryHlcStore(),
      client: makeFakeClient() as never,
    });
    expect(isReplicaSyncReady()).toBe(true);
    __resetReplicaSyncForTests();
    expect(isReplicaSyncReady()).toBe(false);
    expect(getReplicaSync()).toBe(null);
  });
});

describe('changes the server used to refuse on a device with the right time', () => {
  const NOW = 1_700_000_000_000;
  let offline = false;

  // The real server check, against a server whose time matches the device's.
  const setup = (hlcStore = new InMemoryHlcStore()) => {
    vi.useFakeTimers({ now: NOW });
    offline = false;
    const landed: ReplicaRow[] = [];
    const push = vi.fn(async (rows: ReplicaRow[]) => {
      if (offline) throw new SyncError('SERVER', 'Network failure during push');
      const result = validatePushBatch({ rows }, 'u1', Date.now());
      if (!result.ok) throw new SyncError(result.code, result.message, { status: result.status });
      landed.push(...rows);
      return rows;
    });
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    const ctx = initReplicaSync({
      deviceId: 'dev-a',
      cursorStore: makeMemoryCursorStore(),
      hlcStore,
      client: { ...makeFakeClient(), push } as never,
    });
    const makeRow = (overrides: Partial<ReplicaRow> = {}): ReplicaRow => {
      const t = ctx.hlc.next();
      return {
        user_id: 'u1',
        kind: 'dictionary',
        replica_id: 'd1',
        fields_jsonb: { name: { v: 'd1', t, s: 'dev-a' } },
        manifest_jsonb: null,
        deleted_at_ts: null,
        reincarnation: null,
        updated_at_ts: t,
        schema_version: 1,
        ...overrides,
      };
    };
    return { ctx, landed, dispatch, makeRow };
  };

  // The app goes to the background or offline before the push gets out.
  const waitUnsent = async (ctx: ReturnType<typeof initReplicaSync>, ms: number) => {
    offline = true;
    await expect(ctx.manager.flush()).rejects.toMatchObject({ code: 'SERVER' });
    vi.setSystemTime(Date.now() + ms);
    offline = false;
  };

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test('a change that waited minutes to be sent still syncs, with its own edit time', async () => {
    const { ctx, landed, dispatch, makeRow } = setup();
    const row = makeRow();
    ctx.manager.markDirty(row);
    await waitUnsent(ctx, 5 * 60_000);

    await ctx.manager.flush();

    expect(dispatch).not.toHaveBeenCalledWith('toast', expect.anything());
    expect(landed.map((r) => r.replica_id)).toEqual(['d1']);
    expect(landed[0]!.fields_jsonb).toEqual(row.fields_jsonb);
    expect(ctx.manager.pendingCount()).toBe(0);
  });

  test('a change sent right away keeps its stamp', async () => {
    const { ctx, landed, makeRow } = setup();
    const row = makeRow();
    ctx.manager.markDirty(row);
    vi.setSystemTime(NOW + 5000);

    await ctx.manager.flush();

    expect(landed).toEqual([row]);
  });

  test('a delete that waited stays a delete, and a re-import after it stays alive', async () => {
    const { ctx, landed, makeRow } = setup();
    const deleted = makeRow({ replica_id: 'deleted', fields_jsonb: {} });
    ctx.manager.markDirty(removeReplica(deleted, deleted.updated_at_ts));
    const readded = makeRow({ replica_id: 'readded', fields_jsonb: {} });
    ctx.manager.markDirty(removeReplica(readded, readded.updated_at_ts));
    ctx.manager.markDirty(makeRow({ replica_id: 'readded', reincarnation: 'token' }));
    await waitUnsent(ctx, 5 * 60_000);

    await ctx.manager.flush();

    expect(landed.map((r) => r.replica_id)).toEqual(['deleted', 'readded']);
    const byId = new Map(landed.map((r) => [r.replica_id, r]));
    expect(isReplicaRowAlive(byId.get('deleted')!)).toBe(false);
    const alive = byId.get('readded')!;
    // The server keeps the token only when it is strictly newer than the delete.
    expect(alive.reincarnation).toBe('token');
    expect(hlcCompare(alive.updated_at_ts, alive.deleted_at_ts!)).toBe(1);
  });

  test('a clock that once ran ahead no longer blocks sync after it is corrected', async () => {
    const hlcStore = new InMemoryHlcStore();
    hlcStore.save({ physicalMs: NOW + 24 * 60 * 60_000, counter: 3 });
    const { ctx, landed, dispatch, makeRow } = setup(hlcStore);
    ctx.manager.markDirty(makeRow());

    await ctx.manager.flush();

    expect(dispatch).not.toHaveBeenCalledWith('toast', expect.anything());
    expect(landed.map((r) => r.replica_id)).toEqual(['d1']);
  });

  test('a change stamped in the future is still refused', async () => {
    const { ctx, landed, dispatch, makeRow } = setup();
    const future = hlcPack(NOW + 24 * 60 * 60_000, 0, 'dev-a');
    ctx.manager.markDirty(
      makeRow({
        fields_jsonb: { name: { v: 'd1', t: future, s: 'dev-a' } },
        updated_at_ts: future,
      }),
    );

    await ctx.manager.flush();

    expect(landed).toEqual([]);
    expect(dispatch).toHaveBeenCalledWith('toast', expect.objectContaining({ type: 'error' }));
  });
});
