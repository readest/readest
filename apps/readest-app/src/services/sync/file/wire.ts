import type { TTSRoles } from '@/services/tts/types';
import type { TTSPacks } from '@/utils/ttsPacks';
import type { UserStylesheets } from '@/utils/userStylesheets';
import { Book, BookConfig, BookNote } from '@/types/book';

/**
 * Per-book remote payload stored at
 *   <rootPath>/Readest/books/<hash>/config.json
 *
 * The wire format is a thin envelope around the existing local
 * `BookConfig` so the merge logic can stay identical to readest's other
 * sync providers (per-field updatedAt LWW for top-level keys, per-note
 * updatedAt + deletedAt for booknotes). The envelope adds the bare
 * minimum "who/when last wrote this" metadata so clients can detect
 * cross-device clobbers and surface them in diagnostics.
 *
 * FROZEN: `schemaVersion`, `writerVersion`, and the trimmed-config field
 * set are part of the on-wire contract. A refactored client and an old
 * client must interoperate byte-for-byte, so do not rename or re-shape
 * these fields. `writerVersion` keeps its historical `'readest-webdav-1'`
 * value even though the engine is now provider-agnostic — it is an opaque
 * tag, never branched on, and changing it buys nothing.
 */
export interface RemoteBookConfig {
  schemaVersion: 1;
  bookHash: string;
  metaHash?: string;
  /** Trimmed BookConfig — only the keys we care about syncing. */
  config: Partial<BookConfig>;
  /** Booknotes carry their own per-note updatedAt/deletedAt for merging. */
  booknotes: BookNote[];
  /**
   * The user-entered reference page count (issue #5716). It stands in for a
   * page list the book doesn't ship, so it is a fact about the book's print
   * edition rather than a device preference, so it crosses devices like the
   * book's own stylesheets below.
   *
   * It rides its own envelope key instead of `config.viewSettings` on purpose:
   * `mergeBookConfig` spreads `config` wholesale, so a nested viewSettings
   * would replace a peer's entire view settings object. Optional + additive —
   * a client that predates it simply drops the key, and the merge policy in
   * `resolveReferencePageCount` treats an absent count as "no opinion".
   */
  referencePageCount?: number;
  /**
   * The downloaded read-aloud packs each sync destination holds. Its own key
   * like referencePageCount: it merges as a union, not by updatedAt, which the
   * scalar spread over `config` would do. Optional + additive.
   */
  ttsPacks?: TTSPacks;
  /**
   * The book's own custom CSS and the clock it merges on (#8245; see
   * `pickNewerUserStylesheets`). Its own key like referencePageCount, as the
   * literal stylesheets: this wire carries no global settings to compare with.
   * Optional + additive.
   */
  userStylesheets?: Partial<UserStylesheets>;
  /**
   * The book's Read Aloud characters and their voices, on a clock of their own
   * (see `pickNewerTTSRoles`). Its own key like referencePageCount. Optional +
   * additive.
   */
  ttsRoles?: TTSRoles;
  writerDeviceId: string;
  writerVersion: 'readest-webdav-1';
  /** When the writer last touched the row (client wall clock, millis). */
  updatedAt: number;
}

/**
 * Convert the live local BookConfig into the wire envelope. We deliberately
 * drop transient view state (search config, RSVP position, viewSettings,
 * etc.) — those are device-local UI preferences, not progress. The
 * exceptions are `referencePageCount`, the book's own stylesheets and its Read
 * Aloud characters, which are book data wearing a view-setting costume; each
 * travels as its own envelope key (see RemoteBookConfig).
 *
 * Why the rest of viewSettings stays local even though it lives in BookConfig:
 *   - Different devices have different screen sizes / DPI / typography
 *     preferences. Pushing a phone's 14pt setting onto a desktop would
 *     surprise users in a bad way.
 *   - readest's own cloud sync similarly carves out viewSettings from
 *     cross-device replication. Duplicating that policy here keeps the
 *     backends behaviourally aligned.
 *   - The trim list below is the SOURCE OF TRUTH for what travels —
 *     when adding a new BookConfig field, decide here whether it's a
 *     "reading state" (include) or a "device preference" (skip).
 *
 * Anything not in `trimmed` therefore never reaches the server, and
 * conversely the config merge (see `mergeBookConfig` in merge.ts) only
 * ever merges fields the server actually carries — so a malicious or
 * buggy server can't somehow inject viewSettings into a local config.
 */
export const buildRemotePayload = (
  book: Book,
  config: BookConfig,
  deviceId: string,
): RemoteBookConfig => {
  const trimmed: Partial<BookConfig> = {
    progress: config.progress,
    location: config.location,
    xpointer: config.xpointer,
    updatedAt: config.updatedAt,
  };
  const {
    referencePageCount,
    userStylesheet,
    userUIStylesheet,
    userStylesheetsUpdatedAt,
    ttsRoles,
  } = config.viewSettings ?? {};
  return {
    schemaVersion: 1,
    bookHash: book.hash,
    metaHash: book.metaHash,
    config: trimmed,
    booknotes: config.booknotes ?? [],
    ...(referencePageCount ? { referencePageCount } : {}),
    ...(config.ttsPacks ? { ttsPacks: config.ttsPacks } : {}),
    ...(userStylesheetsUpdatedAt
      ? { userStylesheets: { userStylesheet, userUIStylesheet, userStylesheetsUpdatedAt } }
      : {}),
    ...(ttsRoles ? { ttsRoles } : {}),
    writerDeviceId: deviceId,
    writerVersion: 'readest-webdav-1',
    updatedAt: Date.now(),
  };
};

export const parseRemotePayload = (raw: string | null): RemoteBookConfig | null => {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as RemoteBookConfig;
    if (!parsed || parsed.schemaVersion !== 1) return null;
    return parsed;
  } catch {
    return null;
  }
};

/**
 * The shared `<rootPath>/Readest/library.json` index. Membership is a
 * union-by-hash CRDT (with `deletedAt` tombstones); per-book metadata is
 * last-writer-wins on `book.updatedAt`. See merge.ts for the policies.
 */
export interface RemoteLibraryIndex {
  schemaVersion: 1;
  books: Book[];
  updatedAt: number;
  /**
   * Hashes whose book FILE (not just config/cover) is confirmed present on the
   * remote. A book's file is immutable per hash, so once uploaded it never
   * needs re-checking — recording it here lets an incremental "Sync now" skip
   * the per-book HEAD probe for already-mirrored files and stay O(changed)
   * instead of O(library) when "Upload Book Files" is on (#4856).
   *
   * Optional + additive: a legacy/absent value is treated as empty, so an old
   * client that rewrites the index simply drops it and the next new-client sync
   * re-verifies each file once (a bounded, self-healing HEAD) and re-records it.
   */
  uploadedHashes?: string[];
  /**
   * Hash dirs inspected by discovery and found to hold no book file (config /
   * cover only — legacy leftovers, or peers syncing without "Upload Book
   * Files"). Discovery skips them instead of re-listing every one on every
   * run. A dir is re-checked when {@link uploadedHashes} says its file has
   * arrived, on Full Sync, and whenever the record is dropped by a legacy
   * client (same optional + additive self-healing contract as uploadedHashes).
   */
  emptyDirs?: string[];
}

export const parseRemoteLibraryIndex = (raw: string | null): RemoteLibraryIndex | null => {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as RemoteLibraryIndex;
    if (parsed && parsed.schemaVersion === 1) return parsed;
  } catch {
    // Ignore parse errors — a malformed index is treated as "no index".
  }
  return null;
};

/**
 * Fields that describe THIS device's copy of a book rather than the book
 * itself: an absolute path from an in-place / transient import, the blob URL of
 * the rendered cover, and the "this device holds the bytes" stamps.
 *
 * They must never cross devices. A peer that adopts a foreign `filePath` reads
 * the row as a purely-local book (that is what `book.filePath` means to the
 * rest of the app), so as soon as its managed copy is absent — exactly the
 * state "Remove from Device Only" creates — the stale-record cleanup in
 * `useOpenBook` offers to delete the "missing" book, which runs the cloud-and-
 * device delete and GCs the book off the shared remote (#5084).
 * `useBooksSync.getNewBooks` strips `filePath` from the native channel for the
 * same reason; the shared index needs the same discipline.
 */
const DEVICE_LOCAL_BOOK_FIELDS = [
  'filePath',
  'altFilePaths',
  'coverImageUrl',
  'downloadedAt',
  'coverDownloadedAt',
  'absDownloadedAt',
] as const satisfies readonly (keyof Book)[];

/** A copy of `book` safe to publish to — or adopt from — the shared index. */
export const stripDeviceLocalFields = (book: Book): Book => {
  const copy = { ...book };
  for (const field of DEVICE_LOCAL_BOOK_FIELDS) {
    delete copy[field];
  }
  // Delete authorization belongs to one tombstone only. Never publish or
  // adopt it on a live row after a re-import/revival.
  if (!copy.deletedAt) delete copy.fileSyncDeletionRequestedAt;
  return copy;
};
