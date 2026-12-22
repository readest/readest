import { MAX_PUSH_BATCH } from '@/types/replica';
import { HlcGenerator, hlcCompare, hlcMax, hlcParse, mergeFields } from '@/libs/crdt';
import { isSyncError } from '@/libs/errors';
import type { FieldsObject, Hlc, ReplicaRow } from '@/types/replica';
import type { ReplicaSyncClient } from '@/libs/replicaSyncClient';

/** "This backend's kind allowlist predates the client" — never a row/data problem. */
const isUnknownKindError = (err: unknown): boolean =>
  isSyncError(err) && err.code === 'UNKNOWN_KIND';

/** The server refused specific rows, so the other rows may still land. */
const isRowRejection = (err: unknown): boolean =>
  isSyncError(err) && (err.code === 'VALIDATION' || err.code === 'CLOCK_SKEW');

/**
 * Worth retrying in smaller pieces: a row-scoped refusal, or a 5xx that may
 * have been provoked by one row. A transport failure (no HTTP status) is not —
 * nothing reached the server, so splitting the batch only multiplies the wait.
 */
const isIsolatableError = (err: unknown): boolean =>
  isUnknownKindError(err) ||
  isRowRejection(err) ||
  (isSyncError(err) && err.code === 'SERVER' && err.context.status !== undefined);

// Half the minute the server allows, so a slow request still arrives in time.
const RESTAMP_AFTER_MS = 30_000;

/** The row waited so long that the server may refuse its stamps as too old. */
export const isStaleRow = (row: ReplicaRow): boolean =>
  [row.updated_at_ts, row.deleted_at_ts].some(
    (stamp) => stamp !== null && Date.now() - hlcParse(stamp).physicalMs > RESTAMP_AFTER_MS,
  );

export interface CursorStore {
  get(kind: string): Hlc | null;
  set(kind: string, hlc: Hlc): void;
}

export interface ReplicaSyncManagerOpts {
  hlc: HlcGenerator;
  client: Pick<ReplicaSyncClient, 'push' | 'pull' | 'pullBatch'>;
  cursorStore: CursorStore;
  debounceMs?: number;
  /** Called at push time: returns the row to actually send, or null to skip it. */
  prepareRow?: (row: ReplicaRow) => Promise<ReplicaRow | null>;
  onAcknowledged?: (row: ReplicaRow) => void;
  /** Called once per push batch in which the server refused rows for the device clock. */
  onClockSkew?: () => void;
}

interface DirtyKey {
  kind: string;
  replicaId: string;
}

// Durable bookshelf edits retain their account across sign-out/sign-in.
const dirtyKeyOf = (row: ReplicaRow): string =>
  row.kind === 'bookshelf'
    ? JSON.stringify([row.user_id, row.kind, row.replica_id])
    : `${row.kind}::${row.replica_id}`;

const mergeDirtyRows = (a: ReplicaRow, b: ReplicaRow): ReplicaRow => {
  if (a.user_id !== b.user_id || a.kind !== b.kind || a.replica_id !== b.replica_id) {
    throw new Error('mergeDirtyRows: identity mismatch');
  }

  const fields_jsonb = mergeFields(a.fields_jsonb, b.fields_jsonb);
  const deleted_at_ts = hlcMax(a.deleted_at_ts, b.deleted_at_ts);

  const reincarnationCandidates = [
    a.reincarnation ? { token: a.reincarnation, t: a.updated_at_ts } : null,
    b.reincarnation ? { token: b.reincarnation, t: b.updated_at_ts } : null,
  ].filter((c): c is { token: string; t: Hlc } => c !== null);
  const winningReincarnation =
    reincarnationCandidates.length === 0
      ? null
      : reincarnationCandidates.reduce((x, y) => (hlcCompare(x.t, y.t) >= 0 ? x : y));
  const reincarnation =
    winningReincarnation &&
    (!deleted_at_ts || hlcCompare(winningReincarnation.t, deleted_at_ts) > 0)
      ? winningReincarnation.token
      : null;

  const manifest_jsonb =
    b.manifest_jsonb === null
      ? a.manifest_jsonb
      : a.manifest_jsonb === null
        ? b.manifest_jsonb
        : hlcCompare(b.updated_at_ts, a.updated_at_ts) > 0
          ? b.manifest_jsonb
          : a.manifest_jsonb;

  return {
    user_id: a.user_id,
    kind: a.kind,
    replica_id: a.replica_id,
    fields_jsonb,
    manifest_jsonb,
    deleted_at_ts,
    reincarnation,
    updated_at_ts: hlcMax(a.updated_at_ts, b.updated_at_ts) ?? a.updated_at_ts,
    schema_version: Math.max(a.schema_version, b.schema_version),
  };
};

// The apply path decrypts envelopes in place (decryptRowFields): a queued
// envelope handed to it must be a copy, or the plaintext lands in the queue
// and the next push sends it.
const copyEnvelopes = (fields: FieldsObject): FieldsObject =>
  Object.fromEntries(Object.entries(fields).map(([key, envelope]) => [key, { ...envelope }]));

export class ReplicaSyncManager {
  private readonly dirty = new Map<string, ReplicaRow>();
  /**
   * Kinds this backend rejected with UNKNOWN_KIND — its allowlist predates
   * this client (a new replica kind ships in the app before the deployed
   * server learns it). One such kind fails the WHOLE batch, push or pull, so
   * we route around it instead of letting it take every other kind's sync
   * down. Session-scoped on purpose: a backend deploy heals it on the next
   * app start, with no persisted state to invalidate.
   */
  private readonly unsupportedKinds = new Set<string>();
  /**
   * Queued rows the server refused on their own merits (VALIDATION /
   * CLOCK_SKEW). Retrying them is a request storm that never succeeds, so they
   * sit out every later flush. Keyed by object identity: `markDirty` always
   * stores a fresh object, so the next edit is tried again.
   */
  private readonly rejectedRows = new WeakSet<ReplicaRow>();
  /**
   * Rows pushed while a pull was in flight. That pull's answer can predate
   * the push, and the push already took them out of `dirty` (#7670).
   */
  private readonly pushedDuringPull = new Map<string, ReplicaRow>();
  private pullsInFlight = 0;
  private readonly debounceMs: number;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private autoSyncInstalled = false;
  private readonly visibilityHandler = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      void this.flush().catch((e) => console.warn('replica sync flush on hide failed', e));
    }
  };
  private readonly onlineHandler = () => {
    void this.flush().catch((e) => console.warn('replica sync flush on online failed', e));
  };

  constructor(private readonly opts: ReplicaSyncManagerOpts) {
    this.debounceMs = opts.debounceMs ?? 5000;
  }

  markDirty(row: ReplicaRow): void {
    const key = dirtyKeyOf(row);
    const existing = this.dirty.get(key);
    this.dirty.set(key, existing ? mergeDirtyRows(existing, row) : row);
    this.scheduleDebouncedFlush();
  }

  private scheduleDebouncedFlush(): void {
    if (this.debounceTimer !== null) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.flush().catch((e) => console.warn('replica sync debounced flush failed', e));
    }, this.debounceMs);
  }

  async flush(): Promise<void> {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.dirty.size === 0) return;
    const entries = Array.from(this.dirty.entries()).filter(
      ([, row]) => !this.unsupportedKinds.has(row.kind) && !this.rejectedRows.has(row),
    );
    if (entries.length === 0) return;
    for (let offset = 0; offset < entries.length; offset += MAX_PUSH_BATCH) {
      await this.flushBatch(entries.slice(offset, offset + MAX_PUSH_BATCH));
    }
  }

  private async flushBatch(entries: [string, ReplicaRow][]): Promise<void> {
    const queued: ReplicaRow[] = [];
    const snapshot: ReplicaRow[] = [];
    const snapshotKeys: string[] = [];
    for (const [key, row] of entries) {
      if (this.unsupportedKinds.has(row.kind) || this.rejectedRows.has(row)) continue;
      const prepared = this.opts.prepareRow ? await this.opts.prepareRow(row) : row;
      if (!prepared) continue;
      queued.push(row);
      snapshot.push(prepared);
      snapshotKeys.push(key);
    }
    if (!snapshot.length) return;

    const pushed: number[] = [];
    let deferred: unknown = null;
    let clockSkewed = false;
    const reject = (err: unknown, i: number) => {
      const skewed = isSyncError(err) && err.code === 'CLOCK_SKEW';
      // Stamped in time, then held up on the way (the app was suspended): the
      // device clock isn't to blame, and the next flush stamps the row again.
      if (skewed && this.opts.prepareRow && isStaleRow(snapshot[i]!)) {
        this.scheduleDebouncedFlush();
        return;
      }
      this.rejectedRows.add(queued[i]!);
      if (skewed) clockSkewed = true;
    };
    try {
      await this.opts.client.push(snapshot);
      snapshot.forEach((_, i) => pushed.push(i));
    } catch (err) {
      if (!isIsolatableError(err)) throw err;
      // One bad row fails the ENTIRE push, and the queue is only cleared on
      // success — so without this fallback that row wedges every other kind's
      // writes for the rest of the session (a kind the backend's allowlist
      // predates 422s, a stale timestamp 409s, a 5xx one row provoked). Retry
      // per kind, then row by row, so everything healthy lands.
      const indexesByKind = new Map<string, number[]>();
      snapshot.forEach((row, i) => {
        const list = indexesByKind.get(row.kind);
        if (list) list.push(i);
        else indexesByKind.set(row.kind, [i]);
      });
      for (const [kind, indexes] of indexesByKind) {
        try {
          await this.opts.client.push(indexes.map((i) => snapshot[i]!));
          pushed.push(...indexes);
          continue;
        } catch (kindErr) {
          if (isUnknownKindError(kindErr)) {
            // Remembered and skipped from here on so it can never poison
            // another push. Its rows stay queued (harmless, bounded).
            this.unsupportedKinds.add(kind);
            continue;
          }
          if (!isIsolatableError(kindErr)) {
            deferred ??= kindErr;
            continue;
          }
          if (indexes.length === 1) {
            if (isRowRejection(kindErr)) reject(kindErr, indexes[0]!);
            else deferred ??= kindErr;
            continue;
          }
        }
        for (const i of indexes) {
          try {
            await this.opts.client.push([snapshot[i]!]);
            pushed.push(i);
          } catch (rowErr) {
            if (isUnknownKindError(rowErr)) this.unsupportedKinds.add(kind);
            else if (isRowRejection(rowErr)) reject(rowErr, i);
            else deferred ??= rowErr;
          }
        }
      }
    }
    for (const i of pushed) {
      this.opts.onAcknowledged?.(snapshot[i]!);
      if (this.pullsInFlight > 0) {
        const earlier = this.pushedDuringPull.get(snapshotKeys[i]!);
        this.pushedDuringPull.set(
          snapshotKeys[i]!,
          earlier ? mergeDirtyRows(earlier, snapshot[i]!) : snapshot[i]!,
        );
      }
      // Only the exact object we snapshotted may be dropped: a concurrent
      // `markDirty` replaces it with a merge that hasn't been pushed yet.
      if (this.dirty.get(snapshotKeys[i]!) === queued[i]) {
        this.dirty.delete(snapshotKeys[i]!);
      }
    }
    if (clockSkewed) this.opts.onClockSkew?.();
    if (deferred) throw deferred;
  }

  async pull(kind: string, opts?: { since?: Hlc | null }): Promise<ReplicaRow[]> {
    // The boot orchestrator passes `{ since: null }` to do a full pull
    // that ignores the persisted cursor — this lets us recover when a
    // previous boot advanced the cursor past rows that never made it
    // into the local store (e.g., apply-without-persist bug). Periodic
    // sync (visibility / online) keeps using the cursor.
    const since = opts && 'since' in opts ? (opts.since ?? null) : this.opts.cursorStore.get(kind);
    return this.whilePulling(async () => {
      const rows = await this.opts.client.pull(kind, since);
      this.observeAndAdvanceCursor(kind, rows);
      return this.withQueuedFields(rows);
    });
  }

  /**
   * Batched pull for the incremental auto-sync path AND the boot full
   * re-fetch. Default behaviour (no opts): each kind uses its
   * persisted cursor — the cheap delta path used by focus / online /
   * periodic. Boot path passes `{ since: null }` so the same single
   * round-trip refreshes every kind from scratch, mirroring the
   * recovery semantics of the per-kind `pull(kind, { since: null })`
   * boot call.
   *
   * Returns a `Map<kind, rows>` covering every kind the backend answered
   * for, including those with no rows past the cursor (empty array). A kind
   * the backend REFUSED to answer for (UNKNOWN_KIND) is absent from the map
   * instead: that is "no information", and callers must not read it as "the
   * server has no rows" — applying an empty result would look identical to
   * the server having dropped every row of that kind.
   */
  async pullMany(
    kinds: string[],
    opts?: { since?: Hlc | null },
  ): Promise<Map<string, ReplicaRow[]>> {
    const out = new Map<string, ReplicaRow[]>();
    const wanted = kinds.filter((kind) => !this.unsupportedKinds.has(kind));
    if (wanted.length === 0) return out;
    const overrideSince = opts && 'since' in opts;
    const cursors = wanted.map((kind) => ({
      kind,
      since: overrideSince ? (opts.since ?? null) : this.opts.cursorStore.get(kind),
    }));
    return this.whilePulling(() => this.pullCursors(wanted, cursors, out));
  }

  private async pullCursors(
    wanted: string[],
    cursors: { kind: string; since: Hlc | null }[],
    out: Map<string, ReplicaRow[]>,
  ): Promise<Map<string, ReplicaRow[]>> {
    let results: { kind: string; rows: ReplicaRow[] }[];
    try {
      results = await this.opts.client.pullBatch(cursors);
      for (const kind of wanted) out.set(kind, []);
    } catch (err) {
      if (!isUnknownKindError(err)) throw err;
      // One unknown kind 422s the whole batch. Re-issue the cursors one at a
      // time so the kinds this backend DOES know still sync, and remember
      // the offender so it never poisons another batch this session.
      results = [];
      const settled = await Promise.allSettled(
        cursors.map(async (cursor) => ({
          kind: cursor.kind,
          rows: await this.opts.client.pull(cursor.kind, cursor.since),
        })),
      );
      settled.forEach((result, i) => {
        const kind = cursors[i]!.kind;
        if (result.status === 'fulfilled') {
          out.set(kind, []);
          results.push(result.value);
          return;
        }
        if (isUnknownKindError(result.reason)) this.unsupportedKinds.add(kind);
        // Any other per-kind failure stays absent from the map too — no
        // information, retried on the next trigger.
      });
    }
    for (const { kind, rows } of results) {
      this.observeAndAdvanceCursor(kind, rows);
      out.set(kind, this.withQueuedFields(rows));
    }
    return out;
  }

  private async whilePulling<T>(run: () => Promise<T>): Promise<T> {
    this.pullsInFlight++;
    try {
      return await run();
    } finally {
      if (--this.pullsInFlight === 0) this.pushedDuringPull.clear();
    }
  }

  // A push doesn't move the pull cursor, so a pull brings this device's own
  // last push back. A change queued since then, or pushed while the pull was
  // in flight, must not lose to that older copy (#7670): lay those fields over
  // the pulled ones, the per-field merge the server makes once the push lands.
  private withQueuedFields(rows: ReplicaRow[]): ReplicaRow[] {
    return rows.map((row) => {
      const key = dirtyKeyOf(row);
      let fields = row.fields_jsonb;
      for (const local of [this.pushedDuringPull.get(key), this.dirty.get(key)]) {
        if (local) fields = mergeFields(fields, copyEnvelopes(local.fields_jsonb));
      }
      return fields === row.fields_jsonb ? row : { ...row, fields_jsonb: fields };
    });
  }

  private observeAndAdvanceCursor(kind: string, rows: ReplicaRow[]): void {
    if (rows.length === 0) return;
    let maxHlc: Hlc = rows[0]!.updated_at_ts;
    for (const row of rows) {
      if (hlcCompare(row.updated_at_ts, maxHlc) > 0) maxHlc = row.updated_at_ts;
      this.opts.hlc.observe(row.updated_at_ts);
    }
    this.opts.cursorStore.set(kind, maxHlc);
  }

  startAutoSync(): void {
    if (this.autoSyncInstalled) return;
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.visibilityHandler);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.onlineHandler);
    }
    this.autoSyncInstalled = true;
  }

  stopAutoSync(): void {
    if (!this.autoSyncInstalled) return;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.onlineHandler);
    }
    this.autoSyncInstalled = false;
  }

  pendingCount(): number {
    return this.dirty.size;
  }

  pendingKeys(): DirtyKey[] {
    return Array.from(this.dirty.values(), (row) => ({
      kind: row.kind,
      replicaId: row.replica_id,
    }));
  }
}
