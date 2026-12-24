import { mergeTTSPacks, type TTSPacks } from '@/utils/ttsPacks';
import type { NextApiRequest, NextApiResponse } from 'next';
import { NextRequest, NextResponse } from 'next/server';
import { PostgrestError } from '@supabase/supabase-js';
import { createSupabaseClient } from '@/utils/supabase';
import { BookConfig, BookDataRecord } from '@/types/book';
import { transformBookConfigToDB } from '@/utils/transform';
import { transformBookNoteFromDB, transformBookNoteToDB } from '@/utils/transform';
import { mergeInkNotes, sameData } from '@/services/handwriting/inkMerge';
import { sanitizeString, transformBookToDB } from '@/utils/transform';
import { runMiddleware, corsAllMethods } from '@/utils/cors';
import {
  SyncData,
  SyncRecord,
  SyncResult,
  SyncType,
  StatBookRecord,
  StatPageRecord,
} from '@/libs/sync';
import { validateUserAndToken } from '@/utils/access';
import { chargeSyncPull, throttleSync } from '@/libs/syncThrottle';
import { DBBook, DBBookConfig, DBBookNote } from '@/types/records';
import {
  getStatsArchiveEnv,
  readSegment,
  takePage,
  toWireStatPage,
  SegmentUnavailableError,
  type StatArchiveManifestRow,
} from '@/libs/statsArchive';

const ms = (s?: string | number | null) => (s ? new Date(s).getTime() : 0);

/**
 * Field-level last-writer-wins for a books row's reading_status: return the
 * status fields with the newer reading_status_updated_at (ties → client). NULL
 * timestamp = epoch 0. Lets reading_status survive even when the whole row is
 * decided the other way by updated_at (which page-turn progress dominates) —
 * issue #4634.
 */
/**
 * `undefined` (the client omitted reading_status entirely — e.g. a locally
 * imported book that never had a status set) and `null` (the DB default) both
 * mean "no reading status". Collapse them so a statusless book never registers
 * as a status change. Without this, the `statusChanged` branch below rewrites
 * `updated_at = now()` on every push for such books, and since the 1-day
 * re-sync window re-pushes recently-touched books each cycle, they get a fresh
 * timestamp every sync and pin themselves to the top of the date-sorted
 * library.
 */
export const readingStatusChanged = (client?: string | null, server?: string | null): boolean =>
  (client ?? null) !== (server ?? null);

export function resolveReadingStatusMerge(
  client: Pick<DBBook, 'reading_status' | 'reading_status_updated_at'>,
  server: Pick<DBBook, 'reading_status' | 'reading_status_updated_at'>,
): Pick<DBBook, 'reading_status' | 'reading_status_updated_at'> {
  return ms(client.reading_status_updated_at) >= ms(server.reading_status_updated_at)
    ? {
        reading_status: client.reading_status,
        reading_status_updated_at: client.reading_status_updated_at,
      }
    : {
        reading_status: server.reading_status,
        reading_status_updated_at: server.reading_status_updated_at,
      };
}

/**
 * Build the row written when the server wins a books row by `updated_at` but
 * the client's reading_status is the fresher one: graft the status onto the
 * server row and leave everything else — crucially `updated_at` — untouched.
 *
 * The `books_set_synced_at` trigger stamps `synced_at = now()` on this write,
 * so peers re-pull the status change via the synced_at cursor without the
 * date-read library (sorted by updated_at) jumping to sync-processing time.
 * Previously this rewrote `updated_at = now()` to force propagation, which was
 * the #4677 reorder symptom. See issue #4678.
 */
export function buildStatusPropagationRow(
  serverBook: DBBook,
  status: Pick<DBBook, 'reading_status' | 'reading_status_updated_at'>,
): DBBook {
  return {
    ...serverBook,
    reading_status: status.reading_status,
    reading_status_updated_at: status.reading_status_updated_at,
  };
}

/**
 * Field-level last-writer-wins for a books row's cover: return the
 * {cover_hash, cover_updated_at} with the newer cover_updated_at (ties →
 * client). An omitted cover is not a removal, even if the server cover has
 * no timestamp either. NULL timestamp = epoch 0. A cover edit shares the row with
 * page-turn progress, so this lets the cover survive even when the whole row
 * is decided the other way by updated_at — the same #4634 hazard the
 * reading_status merge addresses (issue #4544).
 */
export function resolveCoverMerge(
  client: Pick<DBBook, 'cover_hash' | 'cover_updated_at'>,
  server: Pick<DBBook, 'cover_hash' | 'cover_updated_at'>,
): Pick<DBBook, 'cover_hash' | 'cover_updated_at'> {
  return (client.cover_hash || client.cover_updated_at) &&
    ms(client.cover_updated_at) >= ms(server.cover_updated_at)
    ? { cover_hash: client.cover_hash, cover_updated_at: client.cover_updated_at }
    : { cover_hash: server.cover_hash, cover_updated_at: server.cover_updated_at };
}

/**
 * A books row's page count, counted from the file at import (#6662): the row
 * winner's value, else the other side's. Old clients, the KOReader and Calibre
 * plugins, and devices that never counted the book push no page_count, so a
 * row without one must never erase it.
 */
export function resolvePageCountMerge(
  client: Pick<DBBook, 'page_count'>,
  server: Pick<DBBook, 'page_count'>,
  clientIsNewer: boolean,
): number | null {
  const [winner, loser] = clientIsNewer ? [client, server] : [server, client];
  return winner.page_count ?? loser.page_count ?? null;
}

/**
 * Keep what is stored for the book_notes columns a push leaves out. They came
 * after clients shipped: older apps and the KOReader plugin never send them,
 * and a bulk upsert writes every column any row in the batch names, as NULL
 * for a row without it. An explicit null still clears one. New text means the
 * range moved, so the anchor of the old range goes with it. KOReader sends a
 * PDF note with neither cfi nor xpointer, only its page and text; with an
 * xpointer, the apps find the cfi again from that.
 */
export function keepOmittedNoteColumns(client: DBBookNote, server: DBBookNote): DBBookNote {
  const sameText = client.text === server.text;
  const keptAnchor = sameText ? server.crosspoint : null;
  const keptCfi = sameText && !client.xpointer0 ? server.cfi : undefined;
  return {
    ...client,
    cfi: client.cfi === undefined ? keptCfi : client.cfi,
    global: client.global === undefined ? server.global : client.global,
    ink: client.ink === undefined ? server.ink : client.ink,
    ink_meta: client.ink_meta === undefined ? server.ink_meta : client.ink_meta,
    crosspoint: client.crosspoint === undefined ? keptAnchor : client.crosspoint,
  };
}

/**
 * The same for book_configs, whose position columns stay out of it. A pull takes
 * the further of location and xpointer, so a location kept beside KOReader's
 * newer xpointer would pull the reader to it.
 */
export function keepOmittedConfigColumns(client: DBBookConfig, server: DBBookConfig): DBBookConfig {
  return {
    ...client,
    rsvp_position: client.rsvp_position === undefined ? server.rsvp_position : client.rsvp_position,
    search_config: client.search_config === undefined ? server.search_config : client.search_config,
    view_settings: client.view_settings === undefined ? server.view_settings : client.view_settings,
  };
}

/**
 * A pushed drawing merged into the stored one stroke by stroke, whichever is
 * newer; null when the stored one already has all of it. Notes are pulled by
 * updated_at, so what the merge adds is stamped with the time it is stored: a
 * device that pulled since it was drawn would never get it. Two drawings from
 * apps that save them whole stay last-writer-wins, as undefined says.
 */
export function mergeInkRows(client: DBBookNote, server: DBBookNote) {
  if (client.type !== 'ink' || !(client.ink_meta || server.ink_meta)) return undefined;
  const stored = transformBookNoteFromDB(server);
  const merged = mergeInkNotes(stored, transformBookNoteFromDB(client));
  if (sameData({ ...stored, ...merged }, stored)) return null;
  merged.updatedAt = Math.max(Date.now(), merged.updatedAt, latestChangeMs(server) + 1);
  return keepOmittedNoteColumns(transformBookNoteToDB(merged, server.user_id), server);
}

/**
 * Whether a note that lost the row can still give it a CrossPoint anchor. An
 * anchor says where a reader finds a highlight, not that it changed, so it goes
 * on a row with none and updated_at stays: a client stamping its copy to get one
 * in would overwrite whatever other devices did to the note. The same text means
 * the same range, for a row with no cfi as well: KOReader's highlights have none.
 */
export function takesNoteAnchor(client: DBBookNote, server: DBBookNote): boolean {
  return (
    !!client.crosspoint &&
    !server.crosspoint &&
    !server.deleted_at &&
    client.text === server.text &&
    (!server.cfi || client.cfi === server.cfi)
  );
}

const parseTTSPacks = (value: unknown): TTSPacks | undefined => {
  if (!value) return undefined;
  try {
    return (typeof value === 'string' ? JSON.parse(value) : value) as TTSPacks;
  } catch {
    return undefined;
  }
};

/**
 * A book config's read-aloud packs (BookConfig.ttsPacks): the union of both
 * rows, whichever wins on updated_at. Recording audio never bumps updated_at
 * (it must not move reading progress), so the older row can hold packs the
 * newer lacks. `changed` when the client adds a pack the server row lacks.
 */
export function resolveTTSPacksMerge(
  client: Pick<DBBookConfig, 'tts_packs'>,
  server: Pick<DBBookConfig, 'tts_packs'>,
): { value: string | null; changed: boolean } {
  const serverPacks = parseTTSPacks(server.tts_packs);
  const merged = mergeTTSPacks(serverPacks, parseTTSPacks(client.tts_packs));
  const value = merged ? JSON.stringify(merged) : null;
  return { value, changed: value !== (serverPacks ? JSON.stringify(serverPacks) : null) };
}

type BookMetadataFields = Pick<
  DBBook,
  'title' | 'author' | 'tags' | 'metadata' | 'metadata_updated_at'
>;

const pickMetadataFields = (b: BookMetadataFields): BookMetadataFields => ({
  title: b.title,
  author: b.author,
  tags: b.tags,
  metadata: b.metadata,
  metadata_updated_at: b.metadata_updated_at,
});

/**
 * Field-level last-writer-wins for a books row's metadata group (title,
 * author, tags, metadata): return the side with the newer
 * metadata_updated_at. A metadata edit shares the row with page-turn progress
 * (which dominates updated_at), so the group must resolve on its own clock or
 * a device that read the book after the edit clobbers it — the same #4634 /
 * #4544 hazard, issue #5438. Unlike status/cover, a tie — notably the
 * unstamped legacy 0/0 case — follows the ROW winner: legacy rows keep their
 * historical whole-row behavior instead of letting any stale push graft its
 * metadata onto a newer server row.
 */
export function resolveMetadataMerge(
  client: BookMetadataFields,
  server: BookMetadataFields,
  clientRowWins: boolean,
): BookMetadataFields {
  const clientMs = ms(client.metadata_updated_at);
  const serverMs = ms(server.metadata_updated_at);
  const clientWins = clientMs === serverMs ? clientRowWins : clientMs > serverMs;
  const winner = clientWins ? client : server;
  const loser = clientWins ? server : client;
  const fields = pickMetadataFields(winner);
  // An absent `metadata` blob means "this device never had one" — a cloud-shelf
  // row, a file-sync discovery row, an old client — never "the user cleared
  // it": nothing in the app empties book.metadata, the editor only edits fields
  // inside it. So it must never overwrite a copy that has one, on any clock.
  // Without this a metadata-less peer erased every book's description for the
  // whole fleet (#5912). title/author are NOT NULL columns and need no such
  // guard.
  fields.metadata = fields.metadata ?? loser.metadata;
  return fields;
}

/**
 * Value-level change check for the propagation no-op guard: a timestamp-only
 * difference on identical values must not rewrite the server row (mirrors
 * readingStatusChanged / the cover_hash comparison).
 */
export const bookMetadataChanged = (
  a: Omit<BookMetadataFields, 'metadata_updated_at'>,
  b: Omit<BookMetadataFields, 'metadata_updated_at'>,
): boolean =>
  a.title !== b.title ||
  a.author !== b.author ||
  (a.metadata ?? null) !== (b.metadata ?? null) ||
  JSON.stringify(a.tags ?? null) !== JSON.stringify(b.tags ?? null);

type BookGroupFields = Pick<DBBook, 'group_id' | 'group_name' | 'group_updated_at'>;

const pickGroupFields = (b: BookGroupFields): BookGroupFields => ({
  group_id: b.group_id,
  group_name: b.group_name,
  group_updated_at: b.group_updated_at,
});

const hasGroup = (b: BookGroupFields): boolean => !!b.group_id || !!b.group_name;

/**
 * Field-level last-writer-wins for a books row's group membership (group_id +
 * group_name). Grouping shares the row with page-turn progress AND with
 * uploads — `cloudService.uploadBook` bumps updated_at so the fresh
 * uploaded_at reaches peers — so the group must resolve on its own clock or a
 * device holding a never-grouped copy clobbers it. Issue #5911, the same
 * hazard as #4634 / #4544 / #5438.
 *
 * A tie does NOT follow the row winner, unlike the three merges above. On
 * equal stamps the side that HAS a group wins, because an absent group is
 * ambiguous — "never grouped" and "ungrouped by a client too old to stamp"
 * look identical, and every legacy row is unstamped (0 === 0). Only when both
 * sides agree about having a group does the row winner decide. A real removal
 * still propagates: it carries a newer group_updated_at and wins on step one.
 */
export function resolveGroupMerge(
  client: BookGroupFields,
  server: BookGroupFields,
  clientRowWins: boolean,
): BookGroupFields {
  const clientMs = ms(client.group_updated_at);
  const serverMs = ms(server.group_updated_at);
  if (clientMs !== serverMs) return pickGroupFields(clientMs > serverMs ? client : server);
  if (hasGroup(client) !== hasGroup(server)) {
    return pickGroupFields(hasGroup(client) ? client : server);
  }
  return pickGroupFields(clientRowWins ? client : server);
}

/**
 * Value-level change check for the propagation no-op guard: a timestamp-only
 * difference on the same group must not rewrite the server row (mirrors
 * readingStatusChanged / bookMetadataChanged).
 */
export const bookGroupChanged = (
  a: Omit<BookGroupFields, 'group_updated_at'>,
  b: Omit<BookGroupFields, 'group_updated_at'>,
): boolean =>
  (a.group_id ?? null) !== (b.group_id ?? null) ||
  (a.group_name ?? null) !== (b.group_name ?? null);

// Epoch ms of a row's latest change. A delete counts: KOReader's tombstones
// keep the highlight's original updated_at (the plugin never bumps it on
// delete), so ranking rows on updated_at alone puts a tombstone below a live
// duplicate of the same note (issue #5818).
type ChangeStamps = {
  updated_at?: string | number | null;
  deleted_at?: string | number | null;
};
const latestChangeMs = (rec: ChangeStamps) => Math.max(ms(rec.updated_at), ms(rec.deleted_at));

/**
 * Collapse rows sharing `keys` down to the one changed most recently, keeping
 * the input order. The same note can exist under two book_hash values when the
 * two devices hold different copies of a book (meta_hash bridges them); a
 * deletion on either side must win over the stale live duplicate or it never
 * reaches the peer. A tie goes to the tombstone: a delete and an edit in the
 * same millisecond must not resurrect the note.
 */
export function dedupeLatest<T extends ChangeStamps>(records: T[], keys: (keyof T)[]): T[] {
  const keyOf = (rec: T) =>
    keys
      .map((k) => rec[k])
      .filter(Boolean)
      .join('|');
  const latest = new Map<string, { rec: T; at: number }>();
  for (const rec of records) {
    const key = keyOf(rec);
    if (!key) continue;
    const at = latestChangeMs(rec);
    const best = latest.get(key);
    if (!best || at > best.at || (at === best.at && !!rec.deleted_at && !best.rec.deleted_at)) {
      latest.set(key, { rec, at });
    }
  }
  return records.filter((rec) => {
    const key = keyOf(rec);
    return !key || latest.get(key)?.rec === rec;
  });
}

/**
 * Whether a note outranks the row another copy of the book holds for it, by
 * dedupeLatest's rule: an insert is stamped now, so one that doesn't would put
 * a stale copy ahead of that row, or bring back a note deleted since.
 */
export function outranksCopy(client: ChangeStamps, copy: ChangeStamps): boolean {
  const at = latestChangeMs(client);
  const copyAt = latestChangeMs(copy);
  return at > copyAt || (at === copyAt && !!client.deleted_at && !copy.deleted_at);
}

const transformsToDB = {
  books: transformBookToDB,
  book_notes: transformBookNoteToDB,
  book_configs: transformBookConfigToDB,
};

const DBSyncTypeMap = {
  books: 'books',
  book_notes: 'notes',
  book_configs: 'configs',
};

type TableName = keyof typeof transformsToDB;

type DBError = { table: TableName; error: PostgrestError };

export async function GET(req: NextRequest) {
  const { user, token } = await validateUserAndToken(req.headers.get('authorization'));
  if (!user || !token) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 403 });
  }
  const throttled = await throttleSync(user.id, 'pull');
  if (throttled) return throttled;
  const supabase = createSupabaseClient(token);

  const { searchParams } = new URL(req.url);
  const sinceParam = searchParams.get('since');
  const typeParam = searchParams.get('type') as SyncType | undefined;
  const bookParam = searchParams.get('book');
  const metaHashParam = searchParams.get('meta_hash');
  // Optional page size for `type=stats` and `type=books` (client-driven paged
  // pull). Absent for old clients, which keep the full-delta response.
  const limitParam = searchParams.get('limit');
  const limit = limitParam ? Math.max(1, Math.floor(Number(limitParam))) : 0;

  if (!sinceParam) {
    return NextResponse.json({ error: '"since" query parameter is required' }, { status: 400 });
  }

  const since = new Date(Number(sinceParam));
  if (isNaN(since.getTime())) {
    return NextResponse.json({ error: 'Invalid "since" timestamp' }, { status: 400 });
  }

  const sinceIso = since.toISOString();

  try {
    const results: SyncResult = { books: [], configs: [], notes: [], statBooks: [], statPages: [] };
    const errors: Record<TableName, DBError | null> = {
      books: null,
      book_notes: null,
      book_configs: null,
    };

    const queryTables = async (table: TableName, dedupeKeys?: (keyof BookDataRecord)[]) => {
      const PAGE_SIZE = 1000;
      let allRecords: SyncRecord[] = [];
      let offset = 0;
      let hasMore = true;

      // books keys the pull on the server-assigned `synced_at` cursor, which a
      // trigger bumps on every write — including deletes — so a server-resolved
      // merge propagates without touching updated_at (the date-read sort key).
      // configs/notes have no server-side merge, so they stay on updated_at and
      // still need the explicit deleted_at clause. See issue #4678.
      const cursorColumn = table === 'books' ? 'synced_at' : 'updated_at';

      while (hasMore) {
        let query = supabase
          .from(table)
          .select('*')
          .eq('user_id', user.id)
          .range(offset, offset + PAGE_SIZE - 1);

        if (bookParam && metaHashParam) {
          query = query.or(`book_hash.eq.${bookParam},meta_hash.eq.${metaHashParam}`);
        } else if (bookParam) {
          query = query.eq('book_hash', bookParam);
        } else if (metaHashParam) {
          query = query.eq('meta_hash', metaHashParam);
        }

        if (cursorColumn === 'synced_at') {
          query = query.gt('synced_at', sinceIso);
        } else {
          query = query.or(`updated_at.gt.${sinceIso},deleted_at.gt.${sinceIso}`);
        }
        query = query.order(cursorColumn, { ascending: false });

        console.log('Querying table:', table, 'since:', sinceIso, 'offset:', offset);

        const { data, error } = await query;
        if (error) throw { table, error } as DBError;

        if (data && data.length > 0) {
          allRecords = allRecords.concat(data);
          offset += PAGE_SIZE;
          hasMore = data.length === PAGE_SIZE;
        } else {
          hasMore = false;
        }
      }

      const records =
        dedupeKeys && dedupeKeys.length > 0 ? dedupeLatest(allRecords, dedupeKeys) : allRecords;
      (results as unknown as Record<string, SyncRecord[]>)[DBSyncTypeMap[table]] = records;
    };

    // One bounded page of books for the app's and the calibre plugin's
    // client-driven paged pull: a 10k-book delta accumulated into a single
    // response exceeds the Worker's resource limits (CF error 1102). Rows come
    // back ordered by synced_at ASCENDING, completed to the trailing synced_at
    // millisecond — batch upserts stamp one now() per statement, so rows share
    // boundary timestamps and a strict `> cursor` re-pull would otherwise skip
    // the rest of a batch split by the page boundary. A page shorter than
    // `limit` tells the client the delta is exhausted.
    const fetchPagedBooks = async () => {
      const bookFilters = <T extends { or: (f: string) => T; eq: (c: string, v: string) => T }>(
        q: T,
      ): T => {
        if (bookParam && metaHashParam) {
          return q.or(`book_hash.eq.${bookParam},meta_hash.eq.${metaHashParam}`);
        } else if (bookParam) {
          return q.eq('book_hash', bookParam);
        } else if (metaHashParam) {
          return q.eq('meta_hash', metaHashParam);
        }
        return q;
      };
      const { data, error } = await bookFilters(
        supabase
          .from('books')
          .select('*')
          .eq('user_id', user.id)
          .gt('synced_at', sinceIso)
          .order('synced_at', { ascending: true })
          .range(0, limit - 1),
      );
      if (error) throw { table: 'books', error } as DBError;
      const rows = (data ?? []) as SyncRecord[];
      if (rows.length === limit) {
        const lastSynced = (rows[rows.length - 1] as unknown as { synced_at: string }).synced_at;
        const { data: extra, error: extraError } = await bookFilters(
          supabase.from('books').select('*').eq('user_id', user.id).eq('synced_at', lastSynced),
        );
        if (extraError) throw { table: 'books', error: extraError } as DBError;
        const seen = new Set(rows.map((r) => r.book_hash));
        for (const r of (extra ?? []) as SyncRecord[]) {
          if (!seen.has(r.book_hash)) {
            seen.add(r.book_hash);
            rows.push(r);
          }
        }
      }
      results.books = rows;
    };

    if (!typeParam || typeParam === 'books') {
      const booksQuery =
        limit > 0 && typeParam === 'books' ? fetchPagedBooks : () => queryTables('books');
      await booksQuery().catch((err) => (errors['books'] = err));
      // TODO: Remove this hotfix for the initial race condition for books sync
      if (results.books?.length === 0 && since.getTime() < 1000) {
        const dummyHash = '00000000000000000000000000000000';
        const now = Date.now();
        results.books.push({
          user_id: user.id,
          id: dummyHash,
          book_hash: dummyHash,
          deleted_at: now,
          updated_at: now,

          hash: dummyHash,
          title: 'Dummy Book',
          format: 'EPUB',
          author: '',
          createdAt: now,
          updatedAt: now,
          deletedAt: now,
        });
      }
    }
    if (!typeParam || typeParam === 'configs') {
      await queryTables('book_configs').catch((err) => (errors['book_configs'] = err));
    }
    if (!typeParam || typeParam === 'notes') {
      await queryTables('book_notes', ['id']).catch((err) => (errors['book_notes'] = err));
    }
    if (!typeParam || typeParam === 'stats') {
      // PostgREST caps responses at ~1000 rows; stat_pages grows one row per page
      // event, so page through both tables (ordered by updated_at ascending for a
      // stable cursor) and accumulate every row — otherwise a device pulling >1000
      // events only gets the first page and then advances its cursor past the rest.
      //
      // Cursor is `updated_at > since` ONLY (no `OR deleted_at > since`). Every
      // stat push server-stamps `updated_at = now()` including deletes (see the
      // upserts below), so a delete always lands with updated_at greater than any
      // peer's max(updated_at) pull cursor — `updated_at > since` already returns
      // it. The redundant OR was the #1 query by total DB time: it defeats the
      // (user_id, updated_at) index range scan and forces a walk of the user's
      // entire page-event history on every incremental sync. Same rationale as the
      // books `synced_at` cursor (#4678); here updated_at is itself server-stamped.
      const PAGE = 1000;
      const fetchAll = async (table: 'stat_books' | 'stat_pages', filterBook: boolean) => {
        const all: Record<string, unknown>[] = [];
        let offset = 0;
        for (;;) {
          let q = supabase
            .from(table)
            .select('*')
            .eq('user_id', user.id)
            .gt('updated_at', sinceIso)
            .order('updated_at', { ascending: true })
            .range(offset, offset + PAGE - 1);
          if (filterBook && bookParam) q = q.eq('book_hash', bookParam);
          const { data, error } = await q;
          if (error) return { error };
          const rows = (data ?? []) as Record<string, unknown>[];
          all.push(...rows);
          if (rows.length < PAGE) break;
          offset += PAGE;
        }
        return { data: all };
      };
      // A single bounded page of stat_pages for the app's client-driven paged
      // pull, completed to the trailing updated_at millisecond so the client can
      // advance its cursor with a strict `> cursor` without skipping ties.
      const fetchPagedPages = async () => {
        let q = supabase
          .from('stat_pages')
          .select('*')
          .eq('user_id', user.id)
          .gt('updated_at', sinceIso)
          .order('updated_at', { ascending: true })
          .range(0, limit - 1);
        if (bookParam) q = q.eq('book_hash', bookParam);
        const { data, error } = await q;
        if (error) return { error };
        const rows = (data ?? []) as Record<string, unknown>[];
        if (rows.length === limit) {
          const lastUpdated = rows[rows.length - 1]!['updated_at'] as string;
          let eq = supabase
            .from('stat_pages')
            .select('*')
            .eq('user_id', user.id)
            .eq('updated_at', lastUpdated);
          if (bookParam) eq = eq.eq('book_hash', bookParam);
          const { data: extra, error: extraErr } = await eq;
          if (extraErr) return { error: extraErr };
          const keyOf = (r: Record<string, unknown>) =>
            `${r['book_hash']}|${r['page']}|${r['start_time']}`;
          const seen = new Set(rows.map(keyOf));
          for (const r of (extra ?? []) as Record<string, unknown>[]) {
            const k = keyOf(r);
            if (!seen.has(k)) {
              seen.add(k);
              rows.push(r);
            }
          }
        }
        return { data: rows };
      };
      // stat_books is always returned in full (one row per book, small); only
      // stat_pages pages when the client asks (the koplugin omits `limit`).
      const sb = await fetchAll('stat_books', false);
      const sp = limit > 0 ? await fetchPagedPages() : await fetchAll('stat_pages', true);
      if (sb.error)
        return NextResponse.json(
          { error: `stat_books: ${sb.error.message || 'Unknown error'}` },
          { status: 500 },
        );
      if (sp.error)
        return NextResponse.json(
          { error: `stat_pages: ${sp.error.message || 'Unknown error'}` },
          { status: 500 },
        );
      // Archive tier (migration 020): page events older than the hot window live
      // in immutable per-user segments listed in stat_archives; every hot row is
      // newer than every segment, so "segments in updated_to order, then hot
      // rows" is global updated_at order and the paging contract above holds
      // across tiers. The manifest is read AFTER the hot rows on purpose: a
      // compaction committing in between moves rows from hot to a segment, so
      // reading hot first can only return such rows twice (clients union-merge),
      // never zero times.
      // Attach updated_at_ms (epoch ms) so non-JS clients (the Lua koplugin) can
      // compute their pull cursor without parsing ISO-8601 timestamps.
      const withMs = <T extends { updated_at?: string }>(rows: T[]) =>
        rows.map((r) => ({
          ...r,
          updated_at_ms: r.updated_at ? new Date(r.updated_at).getTime() : 0,
        }));
      const hotRows = withMs((sp.data ?? []) as unknown as StatPageRecord[]);
      let pageRows: StatPageRecord[] = hotRows;
      // PostgREST caps a response at MANIFEST_PAGE rows (Supabase's db-max-rows),
      // so the manifest is read page by page: hot rows may only be appended once
      // the FINAL manifest page (a short one) proves no archived rows remain
      // past the cursor — otherwise a short response could advance a client's
      // cursor over segments the first page did not show.
      const MANIFEST_PAGE = 1000;
      const archived: StatPageRecord[] = [];
      let segmentsRead = 0;
      let anySegments = false;
      const archiveEnv = getStatsArchiveEnv();
      const sinceMs = since.getTime();
      for (let manifestOffset = 0; ; manifestOffset += MANIFEST_PAGE) {
        const { data: manifest, error: manErr } = await supabase
          .from('stat_archives')
          .select('*')
          .eq('user_id', user.id)
          .gt('updated_to', sinceIso)
          .order('updated_to', { ascending: true })
          .range(manifestOffset, manifestOffset + MANIFEST_PAGE - 1);
        if (manErr)
          return NextResponse.json(
            { error: `stat_archives: ${manErr.message || 'Unknown error'}` },
            { status: 500 },
          );
        const segments = (manifest ?? []) as StatArchiveManifestRow[];
        if (segments.length === 0) break;
        anySegments = true;
        const bucket = archiveEnv.STATS_ARCHIVE_R2;
        try {
          if (!bucket) {
            throw new SegmentUnavailableError(segments[0]!.id, 'archive storage not configured');
          }
          // Segments are read lazily, oldest first, until they fill the page;
          // a paged pull whose segments run short is topped up with hot rows
          // (which are newer than every segment), so a page is only ever short
          // when the whole history is exhausted. Clients that stop on a short
          // page (the koplugin) therefore never stall on a tier boundary.
          for (const m of segments) {
            const segment = await readSegment(bucket, m);
            segmentsRead++;
            const kept = takePage(segment.rows, sinceMs, 0, bookParam);
            archived.push(...(kept.map((r) => toWireStatPage(r, user.id)) as StatPageRecord[]));
            if (limit > 0 && archived.length >= limit) break;
          }
        } catch (e) {
          if (e instanceof SegmentUnavailableError) {
            console.error('stats pull:', e.message);
            return NextResponse.json({ error: `stat_pages: ${e.message}` }, { status: 500 });
          }
          throw e;
        }
        if (limit > 0 && archived.length >= limit) break;
        if (segments.length < MANIFEST_PAGE) break;
      }
      if (anySegments) {
        const combined =
          limit > 0 && archived.length >= limit ? archived : [...archived, ...hotRows];
        if (limit > 0 && combined.length > limit) {
          // Cut at `limit`, extended with every row sharing the last
          // updated_at_ms (segments never split a millisecond and the hot page
          // was already completed by fetchPagedPages, so the ties are present).
          const edge = combined[limit - 1]!.updated_at_ms;
          let end = limit;
          while (end < combined.length && combined[end]!.updated_at_ms === edge) end++;
          pageRows = combined.slice(0, end);
        } else {
          pageRows = combined;
        }
        // One data point per R2-backed pull (hot-only pulls write nothing), so
        // the share and size of archive reads can inform the hot-window knob.
        archiveEnv.STATS_COMPACT_AE?.writeDataPoint({
          indexes: ['pull'],
          blobs: [limit > 0 ? 'paged' : 'full'],
          doubles: [segmentsRead, Math.min(archived.length, pageRows.length), limit],
        });
      }
      // A book's reading statistics are deleted (#7494) by setting deleted_at on
      // its stat_books row: every event of that book read before then is gone.
      // Its events are still returned, so pages and cursors stay as they were,
      // but flagged with deleted_at (and deleted_at_ms for the koplugin, whose
      // JSON decoder turns null into a truthy function) for clients to skip.
      // This covers archived rows and rows a device pushed after the deletion.
      const statBooks = new Map(
        ((sb.data ?? []) as unknown as StatBookRecord[]).map((b) => [b.book_hash, b]),
      );
      if (pageRows.length > 0) {
        // Only two kinds of deletion matter here: those of the books on this
        // page (to flag their events), and those changed after the cursor (to
        // return). The book list is split so each request line stays well
        // under the 8 KB a proxy accepts (Kong in the self-hosted stack): a
        // quoted 32-character hash is about 41 bytes once URL-encoded. Only the
        // first request also asks for the changed ones.
        const quote = (h: string) => `"${h.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
        const pageHashes = [...new Set(pageRows.map((r) => r.book_hash))];
        const HASH_CHUNK = 100;
        const filters: string[] = [];
        for (let i = 0; i < pageHashes.length; i += HASH_CHUNK) {
          const chunk = pageHashes.slice(i, i + HASH_CHUNK).map(quote);
          filters.push(`book_hash.in.(${chunk.join(',')})`);
        }
        filters[0] = `${filters[0]},updated_at.gt.${sinceIso}`;
        const deletions: StatBookRecord[] = [];
        for (const filter of filters) {
          for (let offset = 0; ; offset += PAGE) {
            const { data, error: delErr } = await supabase
              .from('stat_books')
              .select('*')
              .eq('user_id', user.id)
              .not('deleted_at', 'is', null)
              .or(filter)
              .order('book_hash', { ascending: true })
              .range(offset, offset + PAGE - 1);
            if (delErr)
              return NextResponse.json(
                { error: `stat_books: ${delErr.message || 'Unknown error'}` },
                { status: 500 },
              );
            const rows = (data ?? []) as StatBookRecord[];
            deletions.push(...rows);
            if (rows.length < PAGE) break;
          }
        }
        const deletedAt = new Map<string, number>();
        for (const d of deletions) {
          if (d.deleted_at) deletedAt.set(d.book_hash, ms(d.deleted_at));
          // A deletion committed after stat_books was read above is returned
          // too: the cursor moves on the pages alone and can pass it.
          if (ms(d.updated_at) > since.getTime()) statBooks.set(d.book_hash, d);
        }
        if (deletedAt.size > 0) {
          pageRows = pageRows.map((r) => {
            const at = deletedAt.get(r.book_hash);
            return at && r.start_time * 1000 < at
              ? { ...r, deleted_at: new Date(at).toISOString(), deleted_at_ms: at }
              : r;
          });
        }
      }
      (
        results as unknown as { statBooks: StatBookRecord[]; statPages: StatPageRecord[] }
      ).statBooks = withMs([...statBooks.values()]).map((b) =>
        b.deleted_at ? { ...b, deleted_at_ms: ms(b.deleted_at) } : b,
      );
      (
        results as unknown as { statBooks: StatBookRecord[]; statPages: StatPageRecord[] }
      ).statPages = withMs(pageRows as unknown as StatPageRecord[]);
    }

    const dbErrors = Object.values(errors).filter((err) => err !== null);
    if (dbErrors.length > 0) {
      console.error('Errors occurred:', dbErrors);
      const errorMsg = dbErrors
        .map((err) => `${err.table}: ${err.error.message || 'Unknown error'}`)
        .join('; ');
      return NextResponse.json({ error: errorMsg }, { status: 500 });
    }

    // Encoded once: the budget counts the bytes sent, not UTF-16 code units.
    const body = new TextEncoder().encode(JSON.stringify(results));
    await chargeSyncPull(user.id, body.byteLength);
    const response = new NextResponse(body, {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
    response.headers.set('Cache-Control', 'no-store');
    response.headers.set('Pragma', 'no-cache');
    response.headers.delete('ETag');
    return response;
  } catch (error: unknown) {
    console.error(error);
    const errorMessage = (error as PostgrestError).message || 'Unknown error';
    return NextResponse.json({ error: errorMessage }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const { user, token } = await validateUserAndToken(req.headers.get('authorization'));
  if (!user || !token) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 403 });
  }
  const throttled = await throttleSync(user.id, 'other');
  if (throttled) return throttled;
  const supabase = createSupabaseClient(token);
  const body = await req.json();
  const { books = [], configs = [], notes = [], statBooks = [], statPages = [] } = body as SyncData;

  const BATCH_SIZE = 100;
  const upsertRecords = async (
    table: TableName,
    primaryKeys: (keyof BookDataRecord)[],
    records: BookDataRecord[],
  ) => {
    if (records.length === 0) return { data: [] };

    const allAuthoritativeRecords: BookDataRecord[] = [];

    // Process in batches
    for (let i = 0; i < records.length; i += BATCH_SIZE) {
      const batch = records.slice(i, i + BATCH_SIZE);

      // Transform all records to DB format
      const dbRecords = batch.map((rec) => {
        const dbRec = transformsToDB[table](rec, user.id);
        rec.user_id = user.id;
        rec.book_hash = dbRec.book_hash;
        return { original: rec, db: dbRec };
      });

      // Build match conditions for batch
      const matchConditions = dbRecords.map(({ original }) => {
        const conditions: Record<string, string | number> = { user_id: user.id };
        for (const pk of primaryKeys) {
          conditions[pk] = original[pk]!;
        }
        return conditions;
      });

      // Fetch existing records for this batch
      const orConditions = matchConditions
        .map((cond) => {
          const parts = Object.entries(cond).map(([key, val]) => `${key}.eq.${val}`);
          return `and(${parts.join(',')})`;
        })
        .join(',');

      const { data: serverRecords, error: fetchError } = await supabase
        .from(table)
        .select()
        .or(orConditions);

      if (fetchError) {
        return { error: fetchError.message };
      }

      // Create lookup map
      const serverRecordsMap = new Map<string, BookDataRecord>();
      (serverRecords || []).forEach((record) => {
        const key = primaryKeys.map((pk) => record[pk]).join('|');
        serverRecordsMap.set(key, record);
      });

      // A note with no row here may have one under another copy of the book, an
      // OPDS re-download say. The insert below would stamp it now and outrank
      // that row in dedupeLatest, so a copy no newer than it stays out.
      const otherCopies = new Map<string, BookDataRecord>();
      if (table === 'book_notes') {
        const ids = dbRecords
          .filter(
            ({ original }) =>
              !serverRecordsMap.has(primaryKeys.map((pk) => original[pk]).join('|')),
          )
          .map(({ original }) => original.id as string);
        if (ids.length > 0) {
          const { data, error } = await supabase
            .from(table)
            .select()
            .eq('user_id', user.id)
            .in('id', ids);
          if (error) return { error: error.message };
          const rows = (data ?? []).filter((row) => row.meta_hash) as (BookDataRecord &
            DBBookNote)[];
          for (const row of dedupeLatest(rows, ['id', 'meta_hash'])) {
            otherCopies.set(`${row.id}|${row.meta_hash}`, row);
          }
        }
      }

      // Separate into inserts and updates
      const toInsert: (DBBook | DBBookConfig | DBBookNote)[] = [];
      const toUpdate: (DBBook | DBBookConfig | DBBookNote)[] = [];
      const batchAuthoritativeRecords: BookDataRecord[] = [];

      for (const { original, db: dbRec } of dbRecords) {
        const key = primaryKeys.map((pk) => original[pk]).join('|');
        const serverData = serverRecordsMap.get(key);

        if (!serverData) {
          const otherCopy = otherCopies.get(`${original.id}|${dbRec.meta_hash}`);
          if (otherCopy && !outranksCopy(dbRec, otherCopy)) {
            batchAuthoritativeRecords.push(otherCopy);
            continue;
          }
          const packOnly =
            table === 'book_configs' &&
            (original as unknown as BookConfig).updatedAt === 0 &&
            (dbRec as DBBookConfig).tts_packs;
          // A pack-only seed must not outrank the reader's saved position.
          // Keep it just above epoch so the initial since=0 pull includes it.
          // A book row keeps the device's stamp (never later than now): the
          // device merges this reply over its copy by updated_at, and a
          // server stamp outranked an upload that finished during the push.
          // Book pulls key on synced_at, so peers still get the row.
          const now = Date.now();
          const stamp = table === 'books' ? Math.min(ms(dbRec.updated_at) || now, now) : now;
          dbRec.updated_at = new Date(packOnly ? 1 : stamp).toISOString();
          toInsert.push(dbRec);
        } else {
          const clientUpdatedAt = dbRec.updated_at ? new Date(dbRec.updated_at).getTime() : 0;
          const serverUpdatedAt = serverData.updated_at
            ? new Date(serverData.updated_at).getTime()
            : 0;
          const clientDeletedAt = dbRec.deleted_at ? new Date(dbRec.deleted_at).getTime() : 0;
          const serverDeletedAt = serverData.deleted_at
            ? new Date(serverData.deleted_at).getTime()
            : 0;
          const clientIsNewer =
            clientDeletedAt > serverDeletedAt || clientUpdatedAt > serverUpdatedAt;

          if (table === 'books') {
            // `dbRec` is DBBook | DBBookConfig; in the 'books' branch it is always DBBook.
            const clientBook = dbRec as DBBook;
            // `serverData` is BookDataRecord but the DB row carries the status +
            // cover columns at runtime — widen the type without going through `unknown`.
            const serverBook = serverData as BookDataRecord &
              Partial<
                Pick<
                  DBBook,
                  | 'reading_status'
                  | 'reading_status_updated_at'
                  | 'cover_hash'
                  | 'cover_updated_at'
                  | 'metadata'
                  | 'metadata_updated_at'
                  | 'group_id'
                  | 'group_name'
                  | 'group_updated_at'
                  | 'page_count'
                  | 'original_filename'
                >
              > &
              Pick<DBBook, 'title' | 'author' | 'tags'>;
            const status = resolveReadingStatusMerge(clientBook, serverBook);
            // Cover has its own field-level LWW so a page-turn can't clobber a
            // cover edit (issue #4544; mirrors reading_status / #4634).
            const cover = resolveCoverMerge(clientBook, serverBook);
            // The metadata group likewise merges on its own clock (issue #5438).
            const meta = resolveMetadataMerge(clientBook, serverBook, clientIsNewer);
            // Group membership likewise merges on its own clock (issue #5911).
            const group = resolveGroupMerge(clientBook, serverBook, clientIsNewer);
            const pageCount = resolvePageCountMerge(clientBook, serverBook, clientIsNewer);
            // Import provenance only fills a blank; page-turn clocks and peers
            // without the filename must not replace one already recorded.
            const originalFilename = serverBook.original_filename || clientBook.original_filename;
            if (clientIsNewer) {
              // Client wins the row; graft the fresher status + cover +
              // metadata onto it (server's may be the newer one even though
              // the row is older).
              clientBook.reading_status = status.reading_status;
              clientBook.reading_status_updated_at = status.reading_status_updated_at;
              clientBook.cover_hash = cover.cover_hash;
              clientBook.cover_updated_at = cover.cover_updated_at;
              clientBook.title = meta.title;
              clientBook.author = meta.author;
              clientBook.tags = meta.tags;
              clientBook.metadata = meta.metadata;
              clientBook.metadata_updated_at = meta.metadata_updated_at;
              clientBook.group_id = group.group_id;
              clientBook.group_name = group.group_name;
              clientBook.group_updated_at = group.group_updated_at;
              clientBook.page_count = pageCount;
              clientBook.original_filename = originalFilename;
              toUpdate.push(clientBook);
            } else {
              // Only rewrite when a resolved field VALUE differs from the
              // server's — a timestamp-only difference on the same value is a
              // no-op, and rewriting it would churn updated_at + re-propagate.
              const statusChanged = readingStatusChanged(
                status.reading_status,
                serverBook.reading_status,
              );
              const coverChanged = (cover.cover_hash ?? null) !== (serverBook.cover_hash ?? null);
              const metadataChanged = bookMetadataChanged(meta, serverBook);
              const groupChanged = bookGroupChanged(group, serverBook);
              const pageCountChanged = pageCount !== (serverBook.page_count ?? null);
              const originalFilenameChanged =
                (originalFilename ?? null) !== (serverBook.original_filename ?? null);
              if (
                statusChanged ||
                coverChanged ||
                metadataChanged ||
                groupChanged ||
                pageCountChanged ||
                originalFilenameChanged
              ) {
                // Server wins the row, but the client's status, cover and/or
                // metadata is the fresher one. Graft the fresher fields onto
                // the server row and leave updated_at untouched; the
                // books_set_synced_at trigger advances synced_at so peers
                // re-pull via the synced_at cursor without reordering the
                // date-read library (#4678, #4544, #5438).
                // The runtime DB row carries all DBBook columns; the static type
                // of `serverBook` is a narrower intersection so `unknown` is
                // required to bridge the gap at this one construction site.
                const propagated = buildStatusPropagationRow(
                  serverBook as unknown as DBBook,
                  status,
                );
                propagated.cover_hash = cover.cover_hash;
                propagated.cover_updated_at = cover.cover_updated_at;
                propagated.title = meta.title;
                propagated.author = meta.author;
                propagated.tags = meta.tags;
                propagated.metadata = meta.metadata;
                propagated.metadata_updated_at = meta.metadata_updated_at;
                propagated.group_id = group.group_id;
                propagated.group_name = group.group_name;
                propagated.group_updated_at = group.group_updated_at;
                propagated.page_count = pageCount;
                propagated.original_filename = originalFilename;
                toUpdate.push(propagated);
              } else {
                batchAuthoritativeRecords.push(serverData);
              }
            }
          } else if (table === 'book_configs') {
            // The row is LWW, but its read-aloud packs merge as a union.
            const ttsPacks = resolveTTSPacksMerge(
              dbRec as DBBookConfig,
              serverData as Pick<DBBookConfig, 'tts_packs'>,
            );
            // An open reader sends the rows it knows: the last one it saw and
            // its own pushes since. Any other row came from another device, so
            // it stays even when this page turn is newer; the reader follows it
            // or pushes again (#8129).
            const known = (original as unknown as { baseUpdatedAts?: number[] }).baseUpdatedAts;
            const staleBase = Array.isArray(known) && !known.includes(serverUpdatedAt);
            if (clientIsNewer && !staleBase) {
              if (ttsPacks.value) (dbRec as DBBookConfig).tts_packs = ttsPacks.value;
              toUpdate.push(
                keepOmittedConfigColumns(
                  dbRec as DBBookConfig,
                  serverData as unknown as DBBookConfig,
                ),
              );
            } else if (ttsPacks.changed) {
              // Server wins the row; graft the packs without touching
              // updated_at, so no device's progress is overridden. Readers
              // re-fetch a book's config on open (since=0) and see them.
              // The runtime row carries every DBBookConfig column; the static
              // BookDataRecord type is narrower, as in the books branch above.
              toUpdate.push({
                ...(serverData as unknown as DBBookConfig),
                tts_packs: ttsPacks.value ?? undefined,
              });
            } else {
              batchAuthoritativeRecords.push(serverData);
            }
          } else if (table === 'book_notes') {
            const clientNote = dbRec as DBBookNote;
            const serverNote = serverData as unknown as DBBookNote;
            const drawing = mergeInkRows(clientNote, serverNote);
            if (drawing) {
              toUpdate.push(drawing);
            } else if (drawing === null) {
              batchAuthoritativeRecords.push(serverData);
            } else if (clientIsNewer) {
              toUpdate.push(keepOmittedNoteColumns(clientNote, serverNote));
            } else if (takesNoteAnchor(clientNote, serverNote)) {
              toUpdate.push({ ...serverNote, crosspoint: clientNote.crosspoint });
            } else {
              batchAuthoritativeRecords.push(serverData);
            }
          } else if (clientIsNewer) {
            toUpdate.push(dbRec);
          } else {
            batchAuthoritativeRecords.push(serverData);
          }
        }
      }

      // Batch insert
      if (toInsert.length > 0) {
        const { data: inserted, error: insertError } = await supabase
          .from(table)
          .insert(toInsert)
          .select();

        if (insertError) {
          console.log(`Failed to insert ${table} records:`, JSON.stringify(toInsert));
          return { error: insertError.message };
        }
        batchAuthoritativeRecords.push(...(inserted || []));
      }

      // Batch upsert
      if (toUpdate.length > 0) {
        const { data: updated, error: updateError } = await supabase
          .from(table)
          .upsert(toUpdate, {
            onConflict: ['user_id', ...primaryKeys].join(','),
          })
          .select();

        if (updateError) {
          console.log(`Failed to update ${table} records:`, JSON.stringify(toUpdate));
          return { error: updateError.message };
        }
        batchAuthoritativeRecords.push(...(updated || []));
      }

      allAuthoritativeRecords.push(...batchAuthoritativeRecords);
    }

    return { data: allAuthoritativeRecords };
  };

  try {
    const [booksResult, configsResult, notesResult] = await Promise.all([
      upsertRecords('books', ['book_hash'], books as BookDataRecord[]),
      upsertRecords('book_configs', ['book_hash'], configs as BookDataRecord[]),
      upsertRecords('book_notes', ['book_hash', 'id'], notes as BookDataRecord[]),
    ]);

    if (booksResult?.error) throw new Error(booksResult.error);
    if (configsResult?.error) throw new Error(configsResult.error);
    if (notesResult?.error) throw new Error(notesResult.error);

    // Piggyback the per-book reading progress from the configs push onto the
    // matching `books` row. Other devices' library pull-to-refresh reads
    // books.progress + books.updated_at, so without this the row would stay
    // stale until the user navigates back to the library and useBooksSync
    // re-pushes. The .lt('updated_at') predicate keeps last-writer-wins —
    // a concurrent newer books push is never downgraded — and a missing
    // row is a silent no-op (useBooksSync will insert it later).
    type BookProgressUpdate = {
      book_hash: string;
      progress: [number, number];
      updated_at: string;
    };
    const bookProgressUpdates: BookProgressUpdate[] = [];
    for (const rec of (configsResult.data ?? []) as unknown as DBBookConfig[]) {
      if (!rec.book_hash || !rec.updated_at || rec.progress == null) continue;
      let parsed: unknown;
      try {
        parsed = typeof rec.progress === 'string' ? JSON.parse(rec.progress) : rec.progress;
      } catch {
        continue;
      }
      if (
        !Array.isArray(parsed) ||
        parsed.length !== 2 ||
        typeof parsed[0] !== 'number' ||
        typeof parsed[1] !== 'number'
      ) {
        continue;
      }
      bookProgressUpdates.push({
        book_hash: rec.book_hash,
        progress: [parsed[0], parsed[1]],
        updated_at: rec.updated_at,
      });
    }

    if (bookProgressUpdates.length > 0) {
      await Promise.all(
        bookProgressUpdates.map(async (u) => {
          const { error } = await supabase
            .from('books')
            .update({ progress: u.progress, updated_at: u.updated_at })
            .eq('user_id', user.id)
            .eq('book_hash', u.book_hash)
            .lt('updated_at', u.updated_at);
          if (error) {
            // Best-effort: never fail the configs push because of this side
            // effect — useBooksSync will reconcile the row later.
            console.warn('books.progress piggyback failed for', u.book_hash, error.message);
          }
        }),
      );
    }

    if (statBooks.length > 0) {
      // A row carrying deleted_at deletes the book's statistics (#7494), stamped
      // with the server's time. Every other row leaves deleted_at out of the
      // upsert, so a device that hasn't pulled the deletion can't undo it.
      const now = new Date().toISOString();
      const toRow = (b: StatBookRecord) => ({
        user_id: user.id,
        book_hash: b.book_hash,
        // KOReader's statistics database can hold a NUL in a title (#8095).
        title: sanitizeString(b.title),
        authors: sanitizeString(b.authors),
        updated_at: now,
      });
      const live = statBooks.filter((b) => !b.deleted_at).map(toRow);
      const deleted = statBooks
        .filter((b) => b.deleted_at)
        .map((b) => ({ ...toRow(b), deleted_at: now }));
      for (const rows of [live, deleted]) {
        if (rows.length === 0) continue;
        const { error } = await supabase
          .from('stat_books')
          .upsert(rows, { onConflict: 'user_id,book_hash' });
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      }
    }

    if (statPages.length > 0) {
      // The "longer-duration-wins" merge (new keys insert, existing keys update
      // only when the incoming duration is strictly longer, or brings an ext
      // they lack) runs inside the upsert_stat_pages RPC (migrations 019 and
      // 039) as one INSERT ... ON CONFLICT.
      // The RPC stamps user_id (auth.uid()) and updated_at (now()) itself.
      // Batches only bound the statement size; clients already chunk at 500.
      const BATCH = 500;
      for (let off = 0; off < statPages.length; off += BATCH) {
        const rows = statPages.slice(off, off + BATCH).map((p) => ({
          book_hash: p.book_hash,
          page: p.page,
          start_time: p.start_time,
          duration: p.duration,
          total_pages: p.total_pages,
          ext: p.ext ?? null,
          deleted_at: p.deleted_at ?? null,
        }));
        const { error } = await supabase.rpc('upsert_stat_pages', { p_rows: rows });
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      }
    }

    return NextResponse.json(
      {
        books: booksResult?.data || [],
        configs: configsResult?.data || [],
        notes: notesResult?.data || [],
      },
      { status: 200 },
    );
  } catch (error: unknown) {
    console.error(error);
    const errorMessage = (error as PostgrestError).message || 'Unknown error';
    return NextResponse.json({ error: errorMessage }, { status: 500 });
  }
}

// Next's default body limit (1mb) rejected the single-request books push of
// clients before #7814 for a library of ~800+ changed books. The body is parsed
// before auth at about 4x its size in heap, so the limit stays bounded: 8mb
// takes ~7000 books in one push.
export const config = {
  api: { bodyParser: { sizeLimit: '8mb' } },
};

const handler = async (req: NextApiRequest, res: NextApiResponse) => {
  if (!req.url) {
    return res.status(400).json({ error: 'Invalid request URL' });
  }

  const protocol = process.env['PROTOCOL'] || 'http';
  const host = process.env['HOST'] || 'localhost:3000';
  const url = new URL(req.url, `${protocol}://${host}`);

  await runMiddleware(req, res, corsAllMethods);

  try {
    let response: Response;

    if (req.method === 'GET') {
      const nextReq = new NextRequest(url.toString(), {
        headers: new Headers(req.headers as Record<string, string>),
        method: 'GET',
      });
      response = await GET(nextReq);
    } else if (req.method === 'POST') {
      const nextReq = new NextRequest(url.toString(), {
        headers: new Headers(req.headers as Record<string, string>),
        method: 'POST',
        body: JSON.stringify(req.body), // Ensure the body is a string
      });
      response = await POST(nextReq);
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    res.status(response.status);

    response.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    res.send(buffer);
  } catch (error) {
    console.error('Error processing request:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

export default handler;
