// SQLite-backed TTSCacheStore: the per-book audio cache of the design in
// .agents/plans/2026-07-13-tts-cache-sqlite-packs.md. One database per book
// (Cache/tts-cache/<book_hash>/cache.db) so deleting a book's audio cache is
// a directory delete and cache traffic never contends with another database
// behind the turso per-db mutex.
//
// Two tiers:
// - loose rows: one BLOB per sentence, content-addressed, written by
//   CachingProvider as sentences are synthesized;
// - section packs: once a section's manifest is fully cached, its sentence
//   MP3s are concatenated into one pack file in reading order. Each Edge
//   sentence is a self-contained MP3 stream, so bytes[offset..offset+length]
//   of a pack is exactly the original sentence (range reads decode
//   independently) while the pack as a whole stays a playable MP3.
//
// Manifests carry ordered MARK NAMES from the section timeline enumeration;
// the client records the ACTUAL synthesis key per mark as it speaks (and, for
// a sentence a tag splits into several utterances, the keys of the parts
// before its last, in manifest_lead_keys). That
// keeps the cache purely content-addressed with zero text/lang re-derivation:
// if enumeration and synthesis ever disagree, the section simply never packs
// (a missed optimization, never wrong audio).
//
// The store does not own the DatabaseService lifecycle: the caller opens the
// per-book database and closes it when the TTS session shuts down.

import { md5 } from 'js-md5';
import type { DatabaseService, DatabaseRow } from '@/types/database';
import type { TTSWordBoundary } from '@/libs/edgeTTS';
import type { SectionMark, TTSCacheEntry, TTSCacheStore } from './cache';

// Pack file IO, rooted at the book's packs directory. Injected because the
// backends differ (tauri plugin-fs natively, OPFS on the web later) and so
// tests can run against an in-memory map. When absent (web today),
// compaction is disabled and packed rows read as misses.
export interface TTSPackFs {
  write(name: string, data: Uint8Array): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  readRange(name: string, offset: number, length: number): Promise<ArrayBuffer>;
  // Read and parse a pack's sidecar JSON, or null when the file is missing.
  // Used by the transfer-on-removal path to repoint shared entries at a
  // surviving pack with the correct (offset, length).
  readSidecar(name: string): Promise<TTSPackSidecar | null>;
  remove(name: string): Promise<void>;
  list(): Promise<string[]>;
  // Native only: write a pack from loose entries' audio and ranges of other
  // packs without moving the bytes through JS, and resolve to each part's
  // length. Without it the store concatenates the audio in JS and calls write().
  writeParts?(name: string, parts: TTSPackPart[]): Promise<number[]>;
}

export type TTSPackPart =
  | { kind: 'entry'; key: string }
  | { kind: 'range'; pack: string; offset: number; length: number };

// Portable description of a pack file: everything a fresh device needs to
// adopt the pack into its own database (sync) or to label an export. Written
// beside the pack as <name>.json AFTER the mp3 exists, so a sidecar's
// presence always implies a complete pack.
export interface TTSPackSidecarEntry {
  key: string;
  offset: number;
  length: number;
  boundaries: TTSWordBoundary[];
  durationMs?: number;
}

export interface TTSPackSidecar {
  version: 1;
  section: number;
  keysFingerprint: string;
  totalSize: number;
  entries: TTSPackSidecarEntry[];
}

export const packSidecarName = (packName: string): string => packName.replace(/\.mp3$/, '.json');

export interface SqliteTTSCacheStoreOptions {
  // Intra-book budget for loose rows + packs; the cross-book budget is
  // enforced by the global sweep at book granularity.
  budgetBytes: number;
  // Injectable clock for deterministic eviction tests; values must be
  // monotonic per store instance.
  now?: () => number;
  packFs?: TTSPackFs;
}

interface EntryRow extends DatabaseRow {
  audio: unknown;
  boundaries: string;
  duration_ms: number | null;
  pack_id: number | null;
  pack_offset: number | null;
  pack_length: number | null;
}

// Blob round-trip shapes differ per backend (node Buffer, wasm Uint8Array,
// tauri IPC number[]); normalize to a fresh ArrayBuffer the caller owns.
// instanceof is useless here — node Buffers fail cross-realm Uint8Array
// checks under vitest — so use realm-safe ArrayBuffer.isView plus a
// duck-type fallback. Slice by byteOffset/byteLength: Buffers share pooled
// ArrayBuffers, so copying the whole .buffer would leak neighbors.
const toArrayBuffer = (value: unknown): ArrayBuffer | null => {
  if (!value) return null;
  if (ArrayBuffer.isView(value)) {
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer;
  }
  if (value instanceof ArrayBuffer) {
    return value.slice(0);
  }
  if (Array.isArray(value)) {
    return new Uint8Array(value).buffer as ArrayBuffer;
  }
  const duck = value as { buffer?: ArrayBufferLike; byteOffset?: number; byteLength?: number };
  if (duck.buffer && typeof duck.byteOffset === 'number' && typeof duck.byteLength === 'number') {
    return new Uint8Array(duck.buffer, duck.byteOffset, duck.byteLength).slice()
      .buffer as ArrayBuffer;
  }
  return null;
};

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS entries (
    key         TEXT PRIMARY KEY,
    provider    TEXT NOT NULL DEFAULT '',
    voice       TEXT NOT NULL DEFAULT '',
    audio       BLOB,
    pack_id     INTEGER,
    pack_offset INTEGER,
    pack_length INTEGER,
    boundaries  TEXT NOT NULL,
    duration_ms INTEGER,
    size        INTEGER NOT NULL,
    created_at  INTEGER NOT NULL,
    accessed_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_entries_accessed ON entries(accessed_at)`,
  `CREATE INDEX IF NOT EXISTS idx_entries_pack ON entries(pack_id)`,
  `CREATE TABLE IF NOT EXISTS manifests (
    section     INTEGER PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    updated_at  INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS manifest_marks (
    section INTEGER NOT NULL,
    ordinal INTEGER NOT NULL,
    mark    TEXT NOT NULL,
    key     TEXT,
    PRIMARY KEY (section, ordinal)
  )`,
  `CREATE TABLE IF NOT EXISTS packs (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    section          INTEGER NOT NULL,
    fingerprint      TEXT NOT NULL,
    keys_fingerprint TEXT,
    outdated         INTEGER NOT NULL DEFAULT 0,
    path             TEXT NOT NULL,
    size             INTEGER NOT NULL,
    created_at       INTEGER NOT NULL,
    accessed_at      INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS pinned_sections (
    section INTEGER PRIMARY KEY,
    active  INTEGER NOT NULL DEFAULT 0,
    pinned  INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_manifest_marks_key ON manifest_marks(key)`,
  // The keys of a split sentence's parts before its last, recorded with the
  // last part's key in manifest_marks: the section's download holds them too.
  `CREATE TABLE IF NOT EXISTS manifest_lead_keys (
    section INTEGER NOT NULL,
    ordinal INTEGER NOT NULL,
    part    INTEGER NOT NULL,
    key     TEXT NOT NULL,
    PRIMARY KEY (section, ordinal, part)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_manifest_lead_keys_key ON manifest_lead_keys(key)`,
  `CREATE INDEX IF NOT EXISTS idx_packs_section ON packs(section)`,
];

// Batch accessed_at updates: reads must not each cost a synchronous write.
const TOUCH_FLUSH_LIMIT = 64;
// Rows per multi-row statement, under SQLite's oldest 999-parameter limit.
const BATCH_ROWS = 300;

// importPack stores synced packs under a fingerprint prefixed with this, so a
// pack adopted from another device never equals the local manifest
// fingerprint yet still counts as "current" for its section.
const IMPORTED_FINGERPRINT_PREFIX = 'imported-';

// A pack is current for its section when its fingerprint matches the
// section's current manifest or was imported. Shared by status reporting and
// eviction protection so the convention cannot drift between queries.
const CURRENT_PACK_PREDICATE = `(p.fingerprint = m.fingerprint OR p.fingerprint LIKE '${IMPORTED_FINGERPRINT_PREFIX}%')`;

// A pack built before a sentence's earlier parts were recorded is marked
// outdated: still its section's, so it stays protected and counts as packed,
// but compaction builds one that holds them. Once that exists, the old pack
// takes this fingerprint, which no manifest has, so eviction removes it.
const REPLACED_PACK_FINGERPRINT = 'replaced';

// The manifest m's sentences, and the parts before their last, all have audio.
const SECTION_COMPLETE = `NOT EXISTS (
    SELECT 1 FROM manifest_marks mm WHERE mm.section = m.section AND mm.key IS NULL)
  AND NOT EXISTS (
    SELECT 1 FROM manifest_marks mm
      LEFT JOIN entries e ON e.key = mm.key
     WHERE mm.section = m.section
       AND (e.key IS NULL OR (e.audio IS NULL AND e.pack_id IS NULL)))
  AND NOT EXISTS (
    SELECT 1 FROM manifest_lead_keys lk
      LEFT JOIN entries e ON e.key = lk.key
     WHERE lk.section = m.section
       AND (e.key IS NULL OR (e.audio IS NULL AND e.pack_id IS NULL)))`;

// Every key a section's manifest records: each sentence's, and the parts
// before the last of a sentence a tag splits.
const SECTION_KEYS = `(SELECT section, key FROM manifest_marks
                       UNION ALL SELECT section, key FROM manifest_lead_keys)`;

type PackRow = DatabaseRow & {
  ordinal: number;
  key: string;
  boundaries: string;
  duration_ms: number | null;
  pack_id: number | null;
  pack_offset: number | null;
  pack_length: number | null;
  pack_path: string | null;
};

export class SqliteTTSCacheStore implements TTSCacheStore {
  #db: DatabaseService;
  #budgetBytes: number;
  readonly #importListeners = new Set<(keys: string[]) => void>();
  #now: () => number;
  #packFs: TTSPackFs | null;
  #ready: Promise<void> | null = null;
  #compaction: Promise<number> = Promise.resolve(0);
  #manifestWrites: Promise<void> = Promise.resolve();
  #pendingTouches = new Map<string, number>();
  #pendingPackTouches = new Map<number, number>();

  constructor(db: DatabaseService, options: SqliteTTSCacheStoreOptions) {
    this.#db = db;
    this.#budgetBytes = options.budgetBytes;
    this.#now = options.now ?? Date.now;
    this.#packFs = options.packFs ?? null;
  }

  #ensureSchema(): Promise<void> {
    if (!this.#ready) {
      this.#ready = (async () => {
        for (const statement of SCHEMA) {
          await this.#db.execute(statement);
        }
        // Additive migration for databases created before pack portability.
        await this.#db
          .execute('ALTER TABLE packs ADD COLUMN keys_fingerprint TEXT')
          .catch(() => {});
        await this.#db
          .execute('ALTER TABLE packs ADD COLUMN outdated INTEGER NOT NULL DEFAULT 0')
          .catch(() => {});
        // PR-build compatibility: the first queue draft represented completed
        // pins as active=0 and had no independent completed flag.
        let migratedLegacyPins = false;
        try {
          await this.#db.execute(
            'ALTER TABLE pinned_sections ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0',
          );
          migratedLegacyPins = true;
        } catch {
          // Fresh/current schema already has the column.
        }
        if (migratedLegacyPins) {
          await this.#db.execute('UPDATE pinned_sections SET pinned = 1 WHERE active = 0');
        }
      })();
    }
    return this.#ready;
  }

  async get(key: string): Promise<TTSCacheEntry | null> {
    await this.#ensureSchema();
    const rows = await this.#db.select<EntryRow>(
      `SELECT audio, boundaries, duration_ms, pack_id, pack_offset, pack_length
         FROM entries WHERE key = ?`,
      [key],
    );
    const row = rows[0];
    if (!row) return null;
    const audio = toArrayBuffer(row.audio) ?? (await this.#readPackedAudio(key, row));
    if (!audio) return null;
    this.#pendingTouches.set(key, this.#now());
    if (row.pack_id != null) this.#pendingPackTouches.set(row.pack_id, this.#now());
    if (this.#pendingTouches.size + this.#pendingPackTouches.size >= TOUCH_FLUSH_LIMIT) {
      await this.#flushTouches();
    }
    return {
      audio,
      boundaries: JSON.parse(row.boundaries) as TTSWordBoundary[],
      durationMs: row.duration_ms ?? undefined,
    };
  }

  async #readPackedAudio(key: string, row: EntryRow): Promise<ArrayBuffer | null> {
    if (
      !this.#packFs ||
      row.pack_id == null ||
      row.pack_offset == null ||
      row.pack_length == null
    ) {
      return null;
    }
    const packs = await this.#db.select<DatabaseRow & { path: string }>(
      'SELECT path FROM packs WHERE id = ?',
      [row.pack_id],
    );
    const path = packs[0]?.path;
    if (!path) {
      // Dangling pack reference (crash artifact or interleaved eviction):
      // detach to a loose miss so the next synthesis repopulates the row
      // instead of leaving a permanent miss no eviction branch can reclaim.
      await this.#db.execute(
        `UPDATE entries
            SET pack_id = NULL, audio = NULL, size = 0,
                pack_offset = NULL, pack_length = NULL
          WHERE key = ?`,
        [key],
      );
      return null;
    }
    try {
      return await this.#packFs.readRange(path, row.pack_offset, row.pack_length);
    } catch (err) {
      // Self-heal: the pack file is gone or truncated. Transfer any shared
      // keys to a surviving pack (or detach them to NULL/NULL when no
      // candidate exists), then drop the pack so a pinned section becomes
      // visibly incomplete and can be downloaded again.
      console.warn(
        `[TTS] pack range read failed (key=${key} pack=${row.pack_id}); healing entry to a miss`,
        err,
      );
      await this.#transferSharedEntriesOnPackDeletion([row.pack_id]);
      // The heal may have repointed this entry to a surviving pack: retry so
      // the reader gets the audio instead of a false miss. Each retry removes
      // a pack row, so this terminates.
      const healed = await this.#db.select<EntryRow>(
        `SELECT audio, boundaries, duration_ms, pack_id, pack_offset, pack_length
           FROM entries WHERE key = ?`,
        [key],
      );
      const healedRow = healed[0];
      if (!healedRow) return null;
      const healedAudio = toArrayBuffer(healedRow.audio);
      if (healedAudio) return healedAudio;
      if (healedRow.pack_id == null || healedRow.pack_id === row.pack_id) return null;
      return this.#readPackedAudio(key, healedRow);
    }
  }

  // Which of these keys have audio cached, in a few queries (a download
  // checks a whole section at once).
  async cachedKeys(keys: string[]): Promise<Set<string>> {
    await this.#ensureSchema();
    const cached = new Set<string>();
    // Packed rows count only while their pack file is there (one listing);
    // a missing file is a miss, as get() would find.
    let packFiles: Set<string> | null = null;
    for (let start = 0; start < keys.length; start += BATCH_ROWS * 3) {
      const batch = keys.slice(start, start + BATCH_ROWS * 3);
      // A row a deleted pack left without audio (and without a pack) is a miss.
      const rows = await this.#db.select<
        DatabaseRow & { key: string; loose: number; path: string | null }
      >(
        `SELECT e.key, e.audio IS NOT NULL AS loose, p.path
           FROM entries e LEFT JOIN packs p ON p.id = e.pack_id
          WHERE e.key IN (${batch.map(() => '?').join(', ')})
            AND (e.audio IS NOT NULL OR e.pack_id IS NOT NULL)`,
        batch,
      );
      for (const row of rows) {
        if (!row.loose) {
          if (!row.path || !this.#packFs) continue;
          packFiles ??= new Set(await this.#packFs.list().catch(() => []));
          if (!packFiles.has(row.path)) continue;
        }
        cached.add(row.key);
      }
    }
    return cached;
  }

  async put(
    key: string,
    entry: TTSCacheEntry,
    meta?: { provider?: string; voice?: string },
  ): Promise<void> {
    await this.#ensureSchema();
    const size = entry.audio.byteLength;
    const activeDownload = await this.#hasActiveDownload();
    if (size > this.#budgetBytes && !activeDownload) return;
    const fits = await this.#evictUntilFits(size, key);
    if (!fits && !activeDownload) return;
    const timestamp = this.#now();
    await this.#db.execute(
      `INSERT OR REPLACE INTO entries
         (key, provider, voice, audio, boundaries, duration_ms, size, created_at, accessed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        key,
        meta?.provider ?? '',
        meta?.voice ?? '',
        new Uint8Array(entry.audio),
        JSON.stringify(entry.boundaries),
        entry.durationMs ?? null,
        size,
        timestamp,
        timestamp,
      ],
    );
  }

  // Ordered marks for a section, from the timeline enumeration. An identical
  // list of labels keeps the recorded keys; a changed list (voice or text
  // changes reshape marks rarely; section edits and a new way of splitting
  // sentences do) keeps the keys of the marks it still has, text unchanged.
  registerSectionMarks(section: number, marks: SectionMark[]): Promise<void> {
    return this.#writeManifest(() => this.#registerSectionMarks(section, marks));
  }

  // Manifest writes run one at a time: a sentence's key and the keys of the
  // parts before its last take several statements, which must not interleave.
  #writeManifest(write: () => Promise<void>): Promise<void> {
    const run = this.#afterWrites(write);
    this.#manifestWrites = run;
    return run;
  }

  #afterWrites<T>(run: () => Promise<T>): Promise<T> {
    return this.#manifestWrites.catch(() => {}).then(run);
  }

  async #registerSectionMarks(section: number, marks: SectionMark[]): Promise<void> {
    await this.#ensureSchema();
    const fingerprint = md5(JSON.stringify(marks.map((mark) => mark.label)));
    const existing = await this.#db.select<DatabaseRow & { fingerprint: string }>(
      'SELECT fingerprint FROM manifests WHERE section = ?',
      [section],
    );
    if (existing[0]?.fingerprint === fingerprint) return;
    await this.#db.execute('INSERT OR REPLACE INTO manifests VALUES (?, ?, ?)', [
      section,
      fingerprint,
      this.#now(),
    ]);
    // A recorded key belongs to its mark, not its ordinal: when marks move (a
    // list that dropped a "****" separator), each keeps its own key. But only
    // while the label still names the same text: when sentences split
    // differently, a label can name other text, and then it starts without a
    // key. So a row's mark is its label with a hash of its text, without the
    // whitespace the view and a download's copy differ on. Rows from before
    // held the label alone, which matches none.
    const recorded = await this.#db.select<DatabaseRow & { mark: string; key: string }>(
      'SELECT mark, key FROM manifest_marks WHERE section = ? AND key IS NOT NULL',
      [section],
    );
    const keyOf = new Map(recorded.map((row) => [row.mark, row.key]));
    // A split sentence's earlier parts go where its key goes.
    const leadKeysOf = new Map<string, string[]>();
    const leads = await this.#db.select<DatabaseRow & { mark: string; key: string }>(
      `SELECT mm.mark, lk.key FROM manifest_lead_keys lk
         JOIN manifest_marks mm ON mm.section = lk.section AND mm.ordinal = lk.ordinal
        WHERE lk.section = ? AND mm.key IS NOT NULL
        ORDER BY lk.ordinal ASC, lk.part ASC`,
      [section],
    );
    for (const row of leads) {
      leadKeysOf.set(row.mark, [...(leadKeysOf.get(row.mark) ?? []), row.key]);
    }
    const sentences = marks.map(
      (mark) => `${mark.label} ${md5(mark.text.replace(/\s+/g, ' ').trim())}`,
    );
    // Idempotent per row instead of DELETE-then-INSERT: two concurrent
    // registrations of the same section (live enumeration + a download, or a
    // re-run) would otherwise both delete and then collide on the
    // (section, ordinal) primary key. UPSERT keeps each ordinal unique and
    // keeps the key in place for an unchanged mark (one recorded meanwhile
    // too); a trailing DELETE trims ordinals left over from a shorter new
    // manifest.
    // Many rows per statement: each is a round trip to the database worker.
    await this.#writeLeadKeys(
      section,
      sentences.map((mark, ordinal) => ({ ordinal, leadKeys: leadKeysOf.get(mark) ?? [] })),
      async () => {
        for (let start = 0; start < sentences.length; start += BATCH_ROWS) {
          const batch = sentences.slice(start, start + BATCH_ROWS);
          await this.#db.execute(
            `INSERT INTO manifest_marks (section, ordinal, mark, key)
             VALUES ${batch.map(() => '(?, ?, ?, ?)').join(', ')}
             ON CONFLICT(section, ordinal) DO UPDATE SET
               key = CASE WHEN manifest_marks.mark = excluded.mark
                          THEN manifest_marks.key ELSE excluded.key END,
               mark = excluded.mark`,
            batch.flatMap((mark, i) => [section, start + i, mark, keyOf.get(mark) ?? null]),
          );
        }
      },
    );
    for (const table of ['manifest_marks', 'manifest_lead_keys']) {
      await this.#db.execute(`DELETE FROM ${table} WHERE section = ? AND ordinal >= ?`, [
        section,
        marks.length,
      ]);
    }
  }

  // Write sentences' keys (writeKeys) with the keys of the parts before their
  // last: those parts first and the ones a sentence no longer has after, so
  // compaction, which runs alongside, never finds a key without its parts.
  async #writeLeadKeys(
    section: number,
    sentences: { ordinal: number; leadKeys: string[] }[],
    writeKeys: () => Promise<void>,
  ): Promise<void> {
    const rows = sentences.flatMap(({ ordinal, leadKeys }) =>
      leadKeys.map((key, part) => [section, ordinal, part, key]),
    );
    for (let start = 0; start < rows.length; start += BATCH_ROWS) {
      const batch = rows.slice(start, start + BATCH_ROWS);
      await this.#db.execute(
        `INSERT OR REPLACE INTO manifest_lead_keys (section, ordinal, part, key)
         VALUES ${batch.map(() => '(?, ?, ?, ?)').join(', ')}`,
        batch.flat(),
      );
    }
    await writeKeys();
    // One statement however many sentences: [ordinal, parts before its last]
    // pairs ride in as one JSON array. Ordinals not listed keep their rows.
    await this.#db.execute(
      `DELETE FROM manifest_lead_keys
        WHERE section = ?
          AND part >= (SELECT json_extract(j.value, '$[1]') FROM json_each(?) AS j
                        WHERE json_extract(j.value, '$[0]') = manifest_lead_keys.ordinal)`,
      [
        section,
        JSON.stringify(sentences.map(({ ordinal, leadKeys }) => [ordinal, leadKeys.length])),
      ],
    );
  }

  // The client observed the sentence at this ordinal actually synthesizing
  // under this cache key. Ordinal-keyed: mark names restart per block, but
  // the timeline enumeration ordinal is unique within the section. A
  // sentence a tag splits synthesizes in parts: `key` is its last part's,
  // `leadKeys` those of the parts before it, in order.
  recordMarkKey(section: number, ordinal: number, key: string, leadKeys: string[] = []) {
    return this.recordMarkKeys(section, [{ ordinal, key, leadKeys }]);
  }
  // recordMarkKey for many ordinals of a section, in a few statements.
  recordMarkKeys(
    section: number,
    marks: { ordinal: number; key: string; leadKeys?: string[] }[],
  ): Promise<void> {
    return this.#writeManifest(async () => {
      await this.#ensureSchema();
      // A part with no row in its place is one the section's pack was built
      // without, so checked before the parts are written. A synced pack needs
      // no mark: compaction packs again when its keys differ.
      const parts = marks.flatMap(({ ordinal, leadKeys = [] }) =>
        leadKeys.map((_, part) => [ordinal, part]),
      );
      if (parts.length) {
        await this.#db.execute(
          `UPDATE packs SET outdated = 1
            WHERE section = ?
              AND fingerprint = (SELECT fingerprint FROM manifests WHERE section = ?)
              AND EXISTS (
                SELECT 1 FROM json_each(?) AS j
                 WHERE NOT EXISTS (
                   SELECT 1 FROM manifest_lead_keys lk
                    WHERE lk.section = ?
                      AND lk.ordinal = json_extract(j.value, '$[0]')
                      AND lk.part = json_extract(j.value, '$[1]')))`,
          [section, section, JSON.stringify(parts), section],
        );
      }
      await this.#writeLeadKeys(
        section,
        marks.map(({ ordinal, leadKeys = [] }) => ({ ordinal, leadKeys })),
        async () => {
          for (let start = 0; start < marks.length; start += BATCH_ROWS) {
            const batch = marks.slice(start, start + BATCH_ROWS);
            await this.#db.execute(
              `UPDATE manifest_marks
                  SET key = CASE ordinal ${batch.map(() => 'WHEN ? THEN ?').join(' ')} END
                WHERE section = ? AND ordinal IN (${batch.map(() => '?').join(', ')})`,
              [
                ...batch.flatMap(({ ordinal, key }) => [ordinal, key]),
                section,
                ...batch.map(({ ordinal }) => ordinal),
              ],
            );
          }
        },
      );
    });
  }

  // Explicit downloads are durable user data, not disposable warm-cache
  // entries. Mark the target sections before synthesis so their loose rows
  // are protected while the pack is still being assembled.
  async beginDownloadSections(sections: number[]): Promise<void> {
    await this.#ensureSchema();
    await this.#transaction(async () => {
      for (const section of new Set(sections)) {
        await this.#db.execute(
          `INSERT INTO pinned_sections (section, active, pinned) VALUES (?, 1, 0)
           ON CONFLICT(section) DO UPDATE SET active = pinned_sections.active + 1`,
          [section],
        );
      }
    });
  }

  // A completed explicit download remains pinned only when compaction
  // produced its durable section pack. Incomplete sections fall back to
  // ordinary warm-cache data and can be retried later.
  async completeDownloadSections(sections: number[]): Promise<void> {
    await this.#ensureSchema();
    await this.#transaction(async () => {
      for (const section of new Set(sections)) {
        const pack = await this.#db.select<DatabaseRow & { id: number }>(
          'SELECT id FROM packs WHERE section = ? LIMIT 1',
          [section],
        );
        if (pack.length) {
          await this.#db.execute(
            `UPDATE pinned_sections
                SET active = MAX(active - 1, 0), pinned = 1
              WHERE section = ?`,
            [section],
          );
        } else {
          await this.#releaseDownloadSection(section);
        }
      }
    });
  }

  async cancelDownloadSections(sections: number[]): Promise<void> {
    await this.#ensureSchema();
    await this.#transaction(async () => {
      for (const section of new Set(sections)) {
        await this.#releaseDownloadSection(section);
      }
    });
  }

  async #releaseDownloadSection(section: number): Promise<void> {
    await this.#db.execute(
      'UPDATE pinned_sections SET active = MAX(active - 1, 0) WHERE section = ?',
      [section],
    );
    await this.#db.execute(
      'DELETE FROM pinned_sections WHERE section = ? AND active = 0 AND pinned = 0',
      [section],
    );
  }

  async #transaction(action: () => Promise<void>): Promise<void> {
    await this.#db.execute('BEGIN');
    try {
      await action();
      await this.#db.execute('COMMIT');
    } catch (err) {
      try {
        await this.#db.execute('ROLLBACK');
      } catch {
        // No open transaction to roll back.
      }
      throw err;
    }
  }

  async hasDownloads(): Promise<boolean> {
    await this.#ensureSchema();
    const rows = await this.#db.select<DatabaseRow & { section: number }>(
      'SELECT section FROM pinned_sections WHERE active > 0 OR pinned = 1 LIMIT 1',
    );
    return rows.length > 0;
  }

  // Remove only explicitly downloaded sections. Unpinned loose entries are
  // the ordinary playback cache and deliberately survive Clear downloads.
  async clearDownloads(): Promise<void> {
    await this.#ensureSchema();
    await this.#flushTouches();
    const packs = await this.#db.select<DatabaseRow & { id: number; path: string }>(
      `SELECT p.id, p.path FROM packs p
        JOIN pinned_sections ps ON ps.section = p.section
       WHERE ps.active > 0 OR ps.pinned = 1`,
    );
    // Shared sentences have one entry row per key, adopted by whichever
    // section packed last, so the row may now live in an unpinned section's
    // pack. Capture the cleared sections and their keys before the
    // transaction so their marks can be dropped and entries that only the
    // cleared sections referenced can be garbage-collected.
    const clearedSections = (
      await this.#db.select<DatabaseRow & { section: number }>(
        'SELECT section FROM pinned_sections WHERE active > 0 OR pinned = 1',
      )
    ).map((row) => row.section);
    const clearedKeys = (
      await this.#db.select<DatabaseRow & { key: string }>(
        `SELECT DISTINCT mm.key FROM ${SECTION_KEYS} mm
           JOIN pinned_sections ps ON ps.section = mm.section
          WHERE mm.key IS NOT NULL AND (ps.active > 0 OR ps.pinned = 1)`,
      )
    ).map((row) => row.key);
    const sectionPlaceholders = clearedSections.map(() => '?').join(',');
    try {
      await this.#db.execute('BEGIN');
      await this.#db.execute(
        `DELETE FROM entries WHERE pack_id IN (
           SELECT p.id FROM packs p
             JOIN pinned_sections ps ON ps.section = p.section
            WHERE ps.active > 0 OR ps.pinned = 1
         )`,
      );
      await this.#db.execute(
        `DELETE FROM entries WHERE pack_id IS NULL AND key IN (
           SELECT mm.key FROM ${SECTION_KEYS} mm
             JOIN pinned_sections ps ON ps.section = mm.section
            WHERE mm.key IS NOT NULL AND (ps.active > 0 OR ps.pinned = 1)
         )`,
      );
      await this.#db.execute(
        `DELETE FROM packs WHERE section IN (
           SELECT section FROM pinned_sections WHERE active > 0 OR pinned = 1
         )`,
      );
      // Cleared sections stop claiming sentences: drop their marks and
      // manifest so the podcast sheet offers them as not downloaded even
      // when a shared entry row survives in a warm section's pack.
      if (clearedSections.length) {
        for (const table of ['manifest_marks', 'manifest_lead_keys']) {
          await this.#db.execute(
            `DELETE FROM ${table} WHERE section IN (${sectionPlaceholders})`,
            clearedSections,
          );
        }
        await this.#db.execute(
          `DELETE FROM manifests WHERE section IN (${sectionPlaceholders})`,
          clearedSections,
        );
      }
      // Entries that only the cleared sections referenced are now
      // unreachable (owned by a surviving pack or detached): drop them
      // instead of leaking rows the warm cache will never read. The keys ride
      // in as one JSON array — a fully downloaded book has one key per
      // distinct sentence, easily past SQLite's host-parameter cap.
      if (clearedKeys.length) {
        await this.#db.execute(
          `DELETE FROM entries
            WHERE key IN (SELECT j.value FROM json_each(?) AS j)
              AND NOT EXISTS (
                SELECT 1 FROM manifest_marks mm WHERE mm.key = entries.key
              )
              AND NOT EXISTS (
                SELECT 1 FROM manifest_lead_keys lk WHERE lk.key = entries.key
              )`,
          [JSON.stringify(clearedKeys)],
        );
      }
      await this.#db.execute('DELETE FROM pinned_sections');
      await this.#db.execute('COMMIT');
    } catch (err) {
      try {
        await this.#db.execute('ROLLBACK');
      } catch {
        // No open transaction to roll back.
      }
      throw err;
    }
    for (const pack of packs) {
      await this.#packFs?.remove(pack.path).catch(() => {});
      await this.#packFs?.remove(packSidecarName(pack.path)).catch(() => {});
    }
  }

  // Merge every fully cached section into one pack file. Returns the number
  // of packs created. Idle-time work: callers debounce it.
  compact(): Promise<number> {
    // Downloads, the idle timer, and close() can all request compaction.
    // Serialize their file writes/transactions so close waits for active work
    // and a failed overlapping run cannot remove another run's pack file.
    const pending = this.#compaction.catch(() => 0).then(() => this.#compact());
    this.#compaction = pending;
    return pending;
  }

  async #compact(): Promise<number> {
    if (!this.#packFs) return 0;
    await this.#ensureSchema();
    const completable = await this.#db.select<
      DatabaseRow & { section: number; fingerprint: string }
    >(
      `SELECT m.section, m.fingerprint FROM manifests m
        WHERE NOT EXISTS (
          SELECT 1 FROM packs p
           WHERE p.section = m.section AND p.fingerprint = m.fingerprint AND p.outdated = 0)
          AND ${SECTION_COMPLETE}`,
    );
    let created = 0;
    for (const manifest of completable) {
      if (await this.#packSection(manifest.section, manifest.fingerprint)) {
        await this.#settlePacks(manifest.section);
        created++;
      }
    }
    return created;
  }

  // Bring a section's packs in line with its manifest and keys, read in the
  // manifest queue so no write is half done (a record or a registration may
  // have landed while a pack was written). No pack holds a manifest with a
  // sentence or part that has no audio: its packs are outdated. Otherwise the
  // section's pack that holds its keys is current. Its others of this
  // manifest, and outdated ones, are replaced when such a pack exists, and
  // outdated otherwise.
  async #settlePacks(section: number): Promise<void> {
    await this.#writeManifest(async () => {
      const manifest = await this.#db.select<
        DatabaseRow & { fingerprint: string; complete: number }
      >(
        `SELECT m.fingerprint, (${SECTION_COMPLETE}) AS complete
           FROM manifests m WHERE m.section = ?`,
        [section],
      );
      if (!manifest.length) return;
      const fingerprint = manifest[0]!.fingerprint;
      if (!manifest[0]!.complete) {
        await this.#db.execute(
          'UPDATE packs SET outdated = 1 WHERE section = ? AND fingerprint = ?',
          [section, fingerprint],
        );
        return;
      }
      const rows = await this.#sectionRows(section);
      const keys = md5(JSON.stringify(rows.map((row) => row.key)));
      await this.#db.execute(
        `UPDATE packs SET outdated = 0, fingerprint = CASE
           WHEN fingerprint LIKE '${IMPORTED_FINGERPRINT_PREFIX}%' THEN fingerprint ELSE ? END
          WHERE section = ? AND keys_fingerprint = ?`,
        [fingerprint, section, keys],
      );
      const held = await this.#db.select<DatabaseRow & { id: number }>(
        'SELECT id FROM packs WHERE section = ? AND keys_fingerprint = ? LIMIT 1',
        [section, keys],
      );
      await this.#db.execute(
        held.length
          ? `UPDATE packs SET fingerprint = '${REPLACED_PACK_FINGERPRINT}', outdated = 0
              WHERE section = ? AND (fingerprint = ? OR outdated = 1) AND keys_fingerprint IS NOT ?`
          : `UPDATE packs SET outdated = 1
              WHERE section = ? AND (fingerprint = ? OR outdated = 1) AND keys_fingerprint IS NOT ?`,
        [section, fingerprint, keys],
      );
    });
  }

  // The section's sentences without their audio, in reading order: each
  // sentence's earlier parts, then its last. Audio is never read a section
  // per query: the database bridge returns a BLOB as one JSON number per byte
  // (~30x its size in memory), and a long chapter in one query took the
  // Android app past 5 GB.
  async #sectionRows(section: number): Promise<PackRow[]> {
    const listed = (table: string, order: string) =>
      this.#db.select<PackRow>(
        `SELECT t.ordinal, t.key, e.boundaries, e.duration_ms,
                e.pack_id, e.pack_offset, e.pack_length, p.path AS pack_path
           FROM ${table} t
           JOIN entries e ON e.key = t.key
           LEFT JOIN packs p ON p.id = e.pack_id
          WHERE t.section = ? ORDER BY ${order}`,
        [section],
      );
    const lastParts = await listed('manifest_marks', 't.ordinal ASC');
    const leadParts = await listed('manifest_lead_keys', 't.ordinal ASC, t.part ASC');
    const rows: PackRow[] = [];
    let lead = 0;
    for (const row of lastParts) {
      while (leadParts[lead] && leadParts[lead]!.ordinal < row.ordinal) lead++;
      while (leadParts[lead]?.ordinal === row.ordinal) rows.push(leadParts[lead++]!);
      rows.push(row);
    }
    return rows;
  }

  async #packSection(section: number, fingerprint: string): Promise<boolean> {
    const rows = await this.#sectionRows(section);
    // Pack identity is the hash of the ordered KEYS, not the mark names:
    // keys encode provider/voice/pitch/text, so two devices reading the same
    // section with different voices produce different pack names. That is
    // what makes packs safe to sync: same name always means same bytes.
    const keysFingerprint = md5(JSON.stringify(rows.map((row) => row.key)));
    // A synced pack of these very sentences is already here (stored under an
    // imported fingerprint, so the query above cannot see it): reading the
    // audio back only to find the pack name taken would repeat every run.
    const covered = await this.#db.select<DatabaseRow & { id: number }>(
      'SELECT id FROM packs WHERE keys_fingerprint = ?',
      [keysFingerprint],
    );
    if (covered.length) {
      // Some pack already holds these keys: the section's own may need
      // settling (an outdated one that holds them again, or ones it replaces).
      const unsettled = await this.#db.select<DatabaseRow & { id: number }>(
        'SELECT id FROM packs WHERE section = ? AND (outdated = 1 OR fingerprint = ?) LIMIT 1',
        [section, REPLACED_PACK_FINGERPRINT],
      );
      if (unsettled.length) await this.#settlePacks(section);
      return false;
    }
    // The pack holds every row in reading order, so a repeated sentence
    // appears at each of its positions (the pack doubles as a playable
    // section MP3), while the entry row points at the first occurrence.
    const sidecarFor = (lengths: number[]): TTSPackSidecar => {
      const entries: TTSPackSidecarEntry[] = [];
      const seen = new Set<string>();
      let offset = 0;
      rows.forEach((row, i) => {
        if (!seen.has(row.key)) {
          seen.add(row.key);
          entries.push({
            key: row.key,
            offset,
            length: lengths[i]!,
            boundaries: JSON.parse(row.boundaries) as TTSWordBoundary[],
            durationMs: row.duration_ms ?? undefined,
          });
        }
        offset += lengths[i]!;
      });
      return { version: 1, section, keysFingerprint, totalSize: offset, entries };
    };

    const packFs = this.#packFs!;
    if (packFs.writeParts) {
      // Native code writes the pack from the loose rows and from the packs
      // that already hold a sentence: no audio crosses the bridge.
      const parts: TTSPackPart[] = [];
      for (const row of rows) {
        if (row.pack_id == null) {
          parts.push({ kind: 'entry', key: row.key });
        } else if (row.pack_path != null && row.pack_offset != null && row.pack_length != null) {
          parts.push({
            kind: 'range',
            pack: row.pack_path,
            offset: row.pack_offset,
            length: row.pack_length,
          });
        } else {
          // A dangling pack reference: this detaches the entry to a miss.
          await this.#readPackedAudio(row.key, { ...row, audio: null });
          console.warn(`[TTS] pack audio missing for key=${row.key} section=${section}`);
          return false;
        }
      }
      let nativeFailed = false;
      const adopted = await this.#adoptPack(
        section,
        keysFingerprint,
        async (tmpName) => {
          try {
            return sidecarFor(await packFs.writeParts!(tmpName, parts));
          } catch (err) {
            nativeFailed = true;
            throw err;
          }
        },
        fingerprint,
      );
      // A pack this section borrows from may be missing or short. The JS path
      // below reads it through #readPackedAudio, which moves the sentence to
      // a surviving pack (or drops it to a miss), so the section can pack.
      if (adopted || !nativeFailed || !parts.some((part) => part.kind === 'range')) {
        return adopted;
      }
    }

    // Elsewhere (web), read each sentence's audio on its own and concatenate.
    const looseAudio = new Map<string, ArrayBuffer | null>();
    const readLooseAudio = async (key: string): Promise<ArrayBuffer | null> => {
      // A sentence repeated in the section is read once.
      if (looseAudio.has(key)) return looseAudio.get(key)!;
      const found = await this.#db.select<DatabaseRow & { audio: unknown }>(
        'SELECT audio FROM entries WHERE key = ?',
        [key],
      );
      const audio = toArrayBuffer(found[0]?.audio);
      looseAudio.set(key, audio);
      return audio;
    };
    const chunks: Uint8Array[] = [];
    for (const row of rows) {
      let audio = await readLooseAudio(row.key);
      if (!audio) {
        // This sentence was packed into another section first (identical text
        // under the same voice), so its entry is pack-backed with audio NULL.
        // Resolve the bytes from that pack so THIS section can pack too; the
        // content is identical by key, so embedding a copy is safe. Read the
        // row again: repairing an earlier sentence's pack may have moved this
        // one to a surviving pack.
        const [current] = await this.#db.select<EntryRow>(
          `SELECT audio, boundaries, duration_ms, pack_id, pack_offset, pack_length
             FROM entries WHERE key = ?`,
          [row.key],
        );
        audio = current ? await this.#readPackedAudio(row.key, current) : null;
      }
      if (!audio) {
        console.warn(`[TTS] pack audio missing for key=${row.key} section=${section}`);
        return false;
      }
      chunks.push(new Uint8Array(audio));
    }
    const merged = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    const sidecar = sidecarFor(chunks.map((chunk) => chunk.length));
    return this.#adoptPack(
      section,
      keysFingerprint,
      async (tmpName) => {
        await packFs.write(tmpName, merged);
        return sidecar;
      },
      fingerprint,
    );
  }

  // Write the pack (writeTmp writes it under tmpName and returns its
  // sidecar) and the sidecar file, then flip/insert the entry rows in one
  // transaction. Shared by compaction (flips existing loose rows) and
  // importPack (inserts packed rows a fresh device never had).
  async #adoptPack(
    section: number,
    keysFingerprint: string,
    writeTmp: (tmpName: string) => Promise<TTSPackSidecar>,
    manifestFingerprint: string,
  ): Promise<boolean> {
    const packFs = this.#packFs!;
    const finalName = `${section}-${keysFingerprint.slice(0, 8)}.mp3`;
    const existing = await this.#db.select<DatabaseRow & { id: number }>(
      'SELECT id FROM packs WHERE path = ?',
      [finalName],
    );
    if (existing.length) {
      return false;
    }

    const tmpName = `tmp-${finalName}`;
    let sidecar: TTSPackSidecar;
    try {
      sidecar = await writeTmp(tmpName);
      await packFs.rename(tmpName, finalName);
      await packFs.write(
        packSidecarName(finalName),
        new TextEncoder().encode(JSON.stringify(sidecar)),
      );
    } catch (err) {
      // A failed section must not reject the whole compact(): drop whatever
      // landed (the DB has not changed yet) and report the section unpacked
      // so a later run retries it.
      console.warn(`[TTS] pack write failed section=${section}`, err);
      await packFs.remove(tmpName).catch(() => {});
      await packFs.remove(finalName).catch(() => {});
      await packFs.remove(packSidecarName(finalName)).catch(() => {});
      return false;
    }

    const timestamp = this.#now();
    try {
      await this.#db.execute('BEGIN');
      await this.#db.execute(
        `INSERT INTO packs
           (section, fingerprint, keys_fingerprint, path, size, created_at, accessed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          sidecar.section,
          manifestFingerprint,
          sidecar.keysFingerprint,
          finalName,
          sidecar.totalSize,
          timestamp,
          timestamp,
        ],
      );
      const packIds = await this.#db.select<DatabaseRow & { id: number }>(
        'SELECT id FROM packs WHERE path = ?',
        [finalName],
      );
      const packId = packIds[0]!.id;
      for (const entry of sidecar.entries) {
        await this.#db.execute(
          `INSERT INTO entries
             (key, provider, voice, audio, pack_id, pack_offset, pack_length,
              boundaries, duration_ms, size, created_at, accessed_at)
           VALUES (?, '', '', NULL, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET
             audio = NULL, pack_id = excluded.pack_id,
             pack_offset = excluded.pack_offset, pack_length = excluded.pack_length`,
          [
            entry.key,
            packId,
            entry.offset,
            entry.length,
            JSON.stringify(entry.boundaries),
            entry.durationMs ?? null,
            entry.length,
            timestamp,
            timestamp,
          ],
        );
      }
      await this.#db.execute('COMMIT');
      return true;
    } catch (err) {
      console.warn('TTS pack transaction failed; keeping loose rows', err);
      try {
        await this.#db.execute('ROLLBACK');
      } catch {
        // No open transaction to roll back.
      }
      await packFs.remove(finalName).catch(() => {});
      await packFs.remove(packSidecarName(finalName)).catch(() => {});
      return false;
    }
  }

  // Adopt a pack produced elsewhere (another device via sync). Validates the
  // sidecar against the bytes; rejects rather than trusts. Returns false on
  // any mismatch, unsupported version, or when the pack already exists.
  async importPack(data: ArrayBuffer, sidecar: TTSPackSidecar): Promise<boolean> {
    if (!this.#packFs) return false;
    await this.#ensureSchema();
    if (sidecar.version !== 1) return false;
    if (sidecar.totalSize !== data.byteLength || !sidecar.entries.length) return false;
    const keys = new Set<string>();
    for (const entry of sidecar.entries) {
      if (keys.has(entry.key)) return false;
      keys.add(entry.key);
      if (
        entry.offset < 0 ||
        entry.length <= 0 ||
        entry.offset + entry.length > sidecar.totalSize
      ) {
        return false;
      }
    }
    const existing = await this.#db.select<DatabaseRow & { id: number }>(
      'SELECT id FROM packs WHERE keys_fingerprint = ?',
      [sidecar.keysFingerprint],
    );
    if (existing.length) return false;
    if (sidecar.totalSize > this.#budgetBytes) return false;
    if (!(await this.#evictUntilFits(sidecar.totalSize, ''))) return false;
    const adopted = await this.#adoptPack(
      sidecar.section,
      sidecar.keysFingerprint,
      async (tmpName) => {
        await this.#packFs!.write(tmpName, new Uint8Array(data));
        return sidecar;
      },
      `${IMPORTED_FINGERPRINT_PREFIX}${sidecar.keysFingerprint}`,
    );
    if (adopted) {
      const keys = sidecar.entries.map((entry) => entry.key);
      for (const listener of this.#importListeners) listener(keys);
    }
    return adopted;
  }

  // Told the keys an imported pack brought, so a sentence still waiting to
  // be synthesized need not be.
  onImported(listener: (keys: string[]) => void): void {
    this.#importListeners.add(listener);
  }

  // Per-section download status for the podcast UI. `recorded` is the count
  // of manifest sentences that have a cached key; `total` is the manifest
  // size; `packed` means the whole section compacted into a pack file.
  async getSectionStatuses(): Promise<
    Map<
      number,
      { total: number; recorded: number; packed: boolean; pinned: boolean; active: boolean }
    >
  > {
    await this.#ensureSchema();
    const out = new Map<
      number,
      { total: number; recorded: number; packed: boolean; pinned: boolean; active: boolean }
    >();
    const totals = await this.#db.select<DatabaseRow & { section: number; total: number }>(
      'SELECT section, COUNT(*) AS total FROM manifest_marks GROUP BY section',
    );
    for (const row of totals)
      out.set(row.section, {
        total: row.total,
        recorded: 0,
        packed: false,
        pinned: false,
        active: false,
      });
    const recorded = await this.#db.select<DatabaseRow & { section: number; recorded: number }>(
      `SELECT mm.section, COUNT(*) AS recorded FROM manifest_marks mm
         JOIN entries e ON e.key = mm.key
        GROUP BY mm.section`,
    );
    for (const row of recorded) {
      const entry = out.get(row.section);
      if (entry) entry.recorded = row.recorded;
    }
    const packed = await this.#db.select<DatabaseRow & { section: number }>(
      `SELECT DISTINCT p.section FROM packs p
        JOIN manifests m ON m.section = p.section AND ${CURRENT_PACK_PREDICATE}`,
    );
    for (const row of packed) {
      const entry = out.get(row.section) ?? {
        total: 0,
        recorded: 0,
        packed: false,
        pinned: false,
        active: false,
      };
      entry.packed = true;
      out.set(row.section, entry);
    }
    const pins = await this.#db.select<
      DatabaseRow & { section: number; active: number; pinned: number }
    >('SELECT section, active, pinned FROM pinned_sections WHERE active > 0 OR pinned = 1');
    for (const row of pins) {
      const entry = out.get(row.section) ?? {
        total: 0,
        recorded: 0,
        packed: false,
        pinned: false,
        active: false,
      };
      entry.pinned = row.pinned === 1;
      entry.active = row.active > 0;
      out.set(row.section, entry);
    }
    return out;
  }

  // Per-ordinal seconds for a section's cached sentences that end in one of
  // these voices. Reads
  // boundaries/duration_ms only (audio stays untouched, packed or not):
  // decode-time duration when recorded, else the last word boundary's end.
  // The other parts of a split sentence count too, in whatever voice they are;
  // one that is stored no more leaves the sentence out.
  async getSectionDurations(section: number, ...voices: string[]): Promise<Map<number, number>> {
    await this.#ensureSchema();
    const out = new Map<number, number>();
    const inVoices = `e.voice IN (${voices.map(() => '?').join(', ')})`;
    const rows = await this.#afterWrites(() =>
      this.#db.select<
        DatabaseRow & { ordinal: number; boundaries: string | null; duration_ms: number | null }
      >(
        `SELECT mm.ordinal, e.boundaries, e.duration_ms FROM manifest_marks mm
         JOIN entries e ON e.key = mm.key
        WHERE mm.section = ? AND ${inVoices}
       UNION ALL
       SELECT lk.ordinal, le.boundaries, le.duration_ms FROM manifest_lead_keys lk
         JOIN manifest_marks mm ON mm.section = lk.section AND mm.ordinal = lk.ordinal
         JOIN entries e ON e.key = mm.key
         LEFT JOIN entries le ON le.key = lk.key
        WHERE lk.section = ? AND ${inVoices}`,
        [section, ...voices, section, ...voices],
      ),
    );
    for (const row of rows) {
      let seconds = row.duration_ms != null ? row.duration_ms / 1000 : 0;
      if (!(seconds > 0)) {
        try {
          const boundaries = JSON.parse(row.boundaries ?? '[]') as TTSWordBoundary[];
          const last = boundaries[boundaries.length - 1];
          // Boundary offsets are Edge wire ticks (100ns) from stream start.
          if (last) seconds = (last.offset + last.duration) / 10_000_000;
        } catch {}
      }
      out.set(row.ordinal, seconds > 0 ? (out.get(row.ordinal) ?? 0) + seconds : NaN);
    }
    for (const [ordinal, seconds] of out) if (Number.isNaN(seconds)) out.delete(ordinal);
    return out;
  }

  async totalCacheBytes(): Promise<number> {
    await this.#ensureSchema();
    const rows = await this.#db.select<DatabaseRow & { total: number | null }>(
      `SELECT (SELECT COALESCE(SUM(size), 0) FROM entries WHERE pack_id IS NULL)
            + (SELECT COALESCE(SUM(size), 0) FROM packs) AS total`,
    );
    return rows[0]?.total ?? 0;
  }

  // ── Pack sync surface (services/sync/bookData/ttsKind) ────────────────
  // The database is the source of truth for what packs exist; the sidecar
  // is REBUILT from rows rather than read from disk, so a stale or missing
  // sidecar file can never poison a push.

  // Only explicitly downloaded sections sync; packs from ordinary listening
  // stay local. In-progress downloads count, since compaction pushes before
  // completeDownloadSections sets the pin.
  async listPacks(): Promise<{ name: string; size: number }[]> {
    await this.#ensureSchema();
    const rows = await this.#db.select<DatabaseRow & { path: string; size: number }>(
      `SELECT p.path, p.size FROM packs p
        JOIN pinned_sections ps ON ps.section = p.section
       WHERE ps.active > 0 OR ps.pinned = 1`,
    );
    return rows.map((row) => ({ name: row.path, size: row.size }));
  }

  async hasPack(name: string): Promise<boolean> {
    await this.#ensureSchema();
    const rows = await this.#db.select<DatabaseRow & { id: number }>(
      'SELECT id FROM packs WHERE path = ?',
      [name],
    );
    return rows.length > 0;
  }

  // Whether the pack's file is on disk at its recorded size, read by its last
  // byte: an upload straight from the file must not meet a missing or short one.
  async hasPackFile(name: string): Promise<boolean> {
    if (!this.#packFs) return false;
    await this.#ensureSchema();
    const rows = await this.#db.select<DatabaseRow & { size: number }>(
      'SELECT size FROM packs WHERE path = ?',
      [name],
    );
    const size = rows[0]?.size;
    if (!size) return false;
    try {
      await this.#packFs.readRange(name, size - 1, 1);
      return true;
    } catch {
      return false;
    }
  }

  async readPackBytes(name: string): Promise<ArrayBuffer | null> {
    if (!this.#packFs) return null;
    await this.#ensureSchema();
    const rows = await this.#db.select<DatabaseRow & { size: number }>(
      'SELECT size FROM packs WHERE path = ?',
      [name],
    );
    const size = rows[0]?.size;
    if (!size) return null;
    try {
      return await this.#packFs.readRange(name, 0, size);
    } catch {
      return null;
    }
  }

  async buildPackSidecar(name: string): Promise<TTSPackSidecar | null> {
    await this.#ensureSchema();
    const packs = await this.#db.select<
      DatabaseRow & { id: number; section: number; keys_fingerprint: string | null; size: number }
    >('SELECT id, section, keys_fingerprint, size FROM packs WHERE path = ?', [name]);
    const pack = packs[0];
    // Packs from before keys-based identity have no fingerprint: not portable.
    if (!pack?.keys_fingerprint) return null;
    // Prefer the sidecar written with the pack: an imported pack sharing a
    // sentence repoints that row, so the rows alone can miss entries.
    const stored = await this.#packFs?.readSidecar(packSidecarName(name)).catch(() => null);
    if (stored?.keysFingerprint === pack.keys_fingerprint) return stored;
    const entries = await this.#db.select<
      DatabaseRow & {
        key: string;
        pack_offset: number;
        pack_length: number;
        boundaries: string;
        duration_ms: number | null;
      }
    >(
      `SELECT key, pack_offset, pack_length, boundaries, duration_ms
         FROM entries WHERE pack_id = ? ORDER BY pack_offset ASC`,
      [pack.id],
    );
    if (!entries.length) return null;
    return {
      version: 1,
      section: pack.section,
      keysFingerprint: pack.keys_fingerprint,
      totalSize: pack.size,
      entries: entries.map((entry) => ({
        key: entry.key,
        offset: entry.pack_offset,
        length: entry.pack_length,
        boundaries: JSON.parse(entry.boundaries) as TTSWordBoundary[],
        durationMs: entry.duration_ms ?? undefined,
      })),
    };
  }

  // Remove pack files the database does not know: tmp files from a crashed
  // compaction and packs whose rows were evicted before the file delete
  // landed. Called once when the per-book store opens.
  async gcPackFiles(): Promise<void> {
    if (!this.#packFs) return;
    await this.#ensureSchema();
    const known = new Set<string>();
    for (const row of await this.#db.select<DatabaseRow & { path: string }>(
      'SELECT path FROM packs',
    )) {
      known.add(row.path);
      known.add(packSidecarName(row.path));
    }
    for (const name of await this.#packFs.list()) {
      if (!known.has(name)) {
        await this.#packFs.remove(name).catch(() => {});
      }
    }
  }

  async #hasActiveDownload(): Promise<boolean> {
    const rows = await this.#db.select<DatabaseRow & { section: number }>(
      'SELECT section FROM pinned_sections WHERE active > 0 LIMIT 1',
    );
    return rows.length > 0;
  }

  async #evictUntilFits(incomingSize: number, replacingKey: string): Promise<boolean> {
    // Pending touches must land first so eviction sees true recency.
    await this.#flushTouches();
    const totals = await this.#db.select<DatabaseRow & { total: number | null }>(
      `SELECT (SELECT COALESCE(SUM(size), 0) FROM entries
                WHERE pack_id IS NULL AND key != ?)
            + (SELECT COALESCE(SUM(size), 0) FROM packs) AS total`,
      [replacingKey],
    );
    let total = totals[0]?.total ?? 0;
    while (total + incomingSize > this.#budgetBytes) {
      const oldestLoose = (
        await this.#db.select<DatabaseRow & { key: string; size: number; accessed_at: number }>(
          `SELECT key, size, accessed_at FROM entries
            WHERE pack_id IS NULL AND key != ?
              AND NOT EXISTS (
                SELECT 1 FROM manifest_marks mm
                  JOIN pinned_sections ps ON ps.section = mm.section
                 WHERE mm.key = entries.key AND (ps.active > 0 OR ps.pinned = 1)
              )
              AND NOT EXISTS (
                SELECT 1 FROM manifest_lead_keys lk
                  JOIN pinned_sections ps ON ps.section = lk.section
                 WHERE lk.key = entries.key AND (ps.active > 0 OR ps.pinned = 1)
              )
            ORDER BY accessed_at ASC LIMIT 1`,
          [replacingKey],
        )
      )[0];
      const oldestPack = (
        await this.#db.select<
          DatabaseRow & { id: number; path: string; size: number; accessed_at: number }
        >(
          `SELECT id, path, size, accessed_at FROM packs p
            WHERE NOT EXISTS (
              SELECT 1 FROM pinned_sections ps
                JOIN manifests m ON m.section = ps.section
               WHERE ps.section = p.section
                 AND (ps.active > 0 OR ps.pinned = 1)
                 AND ${CURRENT_PACK_PREDICATE}
            )
            ORDER BY accessed_at ASC LIMIT 1`,
        )
      )[0];
      if (!oldestLoose && !oldestPack) return false;
      const evictPack =
        oldestPack && (!oldestLoose || oldestPack.accessed_at <= oldestLoose.accessed_at);
      if (evictPack) {
        await this.#transferSharedEntriesOnPackDeletion([oldestPack!.id]);
        total -= oldestPack!.size;
      } else {
        await this.#db.execute('DELETE FROM entries WHERE key = ?', [oldestLoose!.key]);
        total -= oldestLoose!.size;
      }
    }
    return true;
  }

  // When a pack is about to be deleted (LRU eviction or self-heal because its
  // file is gone), any of its entry rows may still be referenced by a pinned
  // section through `manifest_marks`. Destroying those rows would make the
  // pinned chapter unplayable offline even though the bytes still exist in a
  // surviving pack that contains the same key. This helper repoints each
  // affected entry to a surviving current pack (via the content-addressed
  // `manifest_marks -> packs` bridge), or detaches it to (pack_id = NULL,
  // audio = NULL) when no candidate exists — the same recovery as today's
  // "Download incomplete" path, where the next synthesis repopulates the row.
  //
  // Runs as one transaction so the cache state is always consistent. File I/O
  // (sidecar reads for candidate offsets, then the pack/sidecar removals)
  // happens OUTSIDE the transaction, mirroring the existing self-heal pattern.
  async #transferSharedEntriesOnPackDeletion(packIds: number[]): Promise<void> {
    const packFs = this.#packFs;
    const packPlaceholders = packIds.map(() => '?').join(',');

    // The pack rows being removed: we need their paths for file cleanup.
    // Candidate selection and sidecar reads below run OUTSIDE the transaction
    // (file I/O must not sit inside it), so the transfer UPDATE re-validates
    // each candidate pack still exists before repointing entries at it.
    const packRows = await this.#db.select<DatabaseRow & { id: number; path: string }>(
      `SELECT id, path FROM packs WHERE id IN (${packPlaceholders})`,
      packIds,
    );

    // Candidates: for each key currently owned by one of the deleted packs,
    // find a surviving pack of a section whose manifest records the same key
    // and whose fingerprint matches that section's current manifest. Ranked
    // deterministically (pinned first, then FIFO, then id) so the outcome is
    // order-independent. The inner EXISTS is a correlated subquery (NOT a CTE)
    // so the planner keeps full index flexibility over entries(pack_id).
    const candidates = await this.#db.select<
      DatabaseRow & {
        key: string;
        candidate_pack_id: number;
        candidate_path: string;
        rn: number;
      }
    >(
      `SELECT * FROM (
        SELECT mm.key, p.id AS candidate_pack_id, p.path AS candidate_path,
               ROW_NUMBER() OVER (
                 PARTITION BY mm.key
                 ORDER BY (CASE WHEN ps.pinned = 1 THEN 0 ELSE 1 END),
                          p.created_at, p.id
               ) AS rn
          FROM ${SECTION_KEYS} mm
          JOIN packs p ON p.section = mm.section
          JOIN manifests m ON m.section = p.section AND ${CURRENT_PACK_PREDICATE}
          LEFT JOIN pinned_sections ps ON ps.section = p.section
         WHERE EXISTS (
                 SELECT 1 FROM entries e
                  WHERE e.key = mm.key AND e.pack_id IN (${packPlaceholders})
               )
           AND p.id NOT IN (${packPlaceholders})
       ) ORDER BY key, rn`,
      [...packIds, ...packIds],
    );

    // Resolve offsets/lengths from each candidate pack's sidecar, caching the
    // parse per path and indexing entries by key for O(1) lookups. Candidates
    // arrive in rank order per key, so each key takes its first valid one: a
    // corrupt or missing sidecar disqualifies only that candidate and the key
    // falls through to the next ranked pack. A key that resolves against no
    // candidate at all is left for the detach step below.
    const sidecarCache = new Map<
      string,
      { byKey: Map<string, { offset: number; length: number }> } | null
    >();
    const transfers: {
      key: string;
      packId: number;
      packOffset: number;
      packLength: number;
    }[] = [];
    const resolved = new Set<string>();
    for (const row of candidates) {
      if (resolved.has(row.key)) continue;
      let cached = sidecarCache.get(row.candidate_path);
      if (cached === undefined) {
        if (!packFs) continue;
        const sidecar = await packFs.readSidecar(packSidecarName(row.candidate_path));
        if (!sidecar) {
          sidecarCache.set(row.candidate_path, null);
          continue;
        }
        cached = {
          // Malformed entries are dropped here so a corrupt sidecar can only
          // disqualify its candidate: JSON.stringify drops undefined, so a
          // non-numeric offset passed through would commit as NULL and turn
          // the transferred entry into a permanent silent miss.
          byKey: new Map(
            sidecar.entries
              .filter(
                (e) =>
                  Number.isInteger(e.offset) &&
                  e.offset >= 0 &&
                  Number.isInteger(e.length) &&
                  e.length > 0,
              )
              .map((e) => [e.key, { offset: e.offset, length: e.length }]),
          ),
        };
        sidecarCache.set(row.candidate_path, cached);
      }
      if (!cached) continue;
      const se = cached.byKey.get(row.key);
      if (!se) continue;
      transfers.push({
        key: row.key,
        packId: row.candidate_pack_id,
        packOffset: se.offset,
        packLength: se.length,
      });
      resolved.add(row.key);
    }

    await this.#transaction(async () => {
      // Single UPDATE repointing every transferred entry at its new pack,
      // driven by a JSON payload expanded with json_each (built into libsql).
      // No temp table: the Turso node driver corrupts temp-table DDL on
      // in-memory databases once the schema grows past a few pages.
      if (transfers.length) {
        await this.#db.execute(
          `UPDATE entries
              SET pack_id = json_extract(j.value, '$.pack_id'),
                  pack_offset = json_extract(j.value, '$.pack_offset'),
                  pack_length = json_extract(j.value, '$.pack_length')
             FROM json_each(?) AS j
            WHERE entries.key = json_extract(j.value, '$.k')
              AND EXISTS (
                SELECT 1 FROM packs p WHERE p.id = json_extract(j.value, '$.pack_id')
              )`,
          [
            JSON.stringify(
              transfers.map((t) => ({
                k: t.key,
                pack_id: t.packId,
                pack_offset: t.packOffset,
                pack_length: t.packLength,
              })),
            ),
          ],
        );
      }

      // Entries still owned by a deleted pack after the transfer are the
      // no-candidate ones: detach them to a loose miss (same recovery as the
      // "Download incomplete" path). The transfer UPDATE ran first in this
      // transaction, so no NOT IN/EXISTS guard is needed.
      await this.#db.execute(
        `UPDATE entries
            SET pack_id = NULL, audio = NULL, size = 0,
                pack_offset = NULL, pack_length = NULL
          WHERE pack_id IN (${packPlaceholders})`,
        packIds,
      );

      // Reflect the new active references so a freshly-receiving pack is not
      // immediately re-selected by the LRU.
      if (transfers.length) {
        const distinctCandidateIds = [...new Set(transfers.map((t) => t.packId))];
        await this.#db.execute(
          `UPDATE packs SET accessed_at = ?
            WHERE id IN (${distinctCandidateIds.map(() => '?').join(',')})`,
          [this.#now(), ...distinctCandidateIds],
        );
      }

      // Drop the evicted packs (their entry rows are already gone or moved).
      await this.#db.execute(`DELETE FROM packs WHERE id IN (${packPlaceholders})`, packIds);
    });

    // File cleanup runs after COMMIT (matches the self-heal pattern).
    for (const pack of packRows) {
      await packFs?.remove(pack.path).catch(() => {});
      await packFs?.remove(packSidecarName(pack.path)).catch(() => {});
    }
  }

  async #flushTouches(): Promise<void> {
    if (this.#pendingTouches.size) {
      const touches = [...this.#pendingTouches];
      this.#pendingTouches.clear();
      for (const [key, timestamp] of touches) {
        await this.#db.execute('UPDATE entries SET accessed_at = ? WHERE key = ?', [
          timestamp,
          key,
        ]);
      }
    }
    if (this.#pendingPackTouches.size) {
      const touches = [...this.#pendingPackTouches];
      this.#pendingPackTouches.clear();
      for (const [id, timestamp] of touches) {
        await this.#db.execute('UPDATE packs SET accessed_at = ? WHERE id = ?', [timestamp, id]);
      }
    }
  }

  // Persist pending access times; call before the owner closes the database.
  async flush(): Promise<void> {
    await this.#ensureSchema();
    await this.#flushTouches();
  }
}
