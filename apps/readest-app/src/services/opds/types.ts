import type { Book } from '@/types/book';
import type { OPDSBookMetadata } from '@/libs/document';

// --- Constants ---

export const MAX_PAGES_PER_FEED = 5;
// Directory-style catalogs (e.g. copyparty file listings) expose subfolders
// as rel="subsection" navigation entries. When a catalog has no "by newest"
// feed those subsections are crawled breadth-first, bounded by these caps.
export const MAX_CRAWL_DEPTH = 5;
export const MAX_FEEDS_PER_CRAWL = 50;
export const MAX_KNOWN_ENTRIES = 2000;
export const MAX_RETRY_ATTEMPTS = 3;
export const RETRY_BACKOFF_MS = 60_000;
export const DOWNLOAD_CONCURRENCY = 3;

/**
 * How many entries are downloaded before progress is written to disk.
 *
 * Bounds how much work a mid-sync process kill can discard. Large first syncs
 * run for minutes and are a prime low-memory-killer target on Android, so the
 * whole run must not be a single all-or-nothing unit of work.
 */
export const PERSIST_BATCH_SIZE = 10;
export const OPDS_SUBSCRIPTIONS_DIR = 'OPDS';
// How often to check subscribed feeds for new items, in addition to the
// app-startup check and pull-to-refresh trigger.
export const AUTO_CHECK_INTERVAL_MS = 5 * 60 * 1000;

const SHELF_HASH_PREFIX = 'opds:';
/**
 * Names a catalog's book on the bookshelf and in the transfer queue, where
 * others have a file hash. Two catalogs can list a book under one id.
 */
export const getShelfEntryHash = ({ id, pageUrl }: { id: string; pageUrl: string }) =>
  `${SHELF_HASH_PREFIX}${pageUrl} ${id}`;
export const isShelfEntryHash = (hash: string) => hash.startsWith(SHELF_HASH_PREFIX);

// --- Types ---

export interface PendingItem {
  entryId: string;
  title: string;
  acquisitionHref: string;
  /** Cover advertised by the entry, preferred over the one inside the file (#5270). */
  coverHref?: string;
  /** Audio links of the entry, resolved; a BookOrbit audiobook is paired from them (#8684). */
  audioHrefs?: string[];
  /** Metadata advertised by the entry, applied over the file's own (#5270). */
  metadata?: OPDSBookMetadata;
  mimeType: string;
  updated?: string;
  baseURL: string;
}

export interface FailedEntry {
  entryId: string;
  href: string;
  /** Feed page the href was found on; a relative href resolves against it. */
  baseURL?: string;
  title: string;
  /** The entry's `<updated>` date, recorded once the retry succeeds. */
  updated?: string;
  /**
   * A failed update to a downloaded entry (#8864). Kept here because the id
   * can drop out of the bounded `knownEntryIds` before the retry.
   */
  update?: boolean;
  attempts: number;
  lastAttemptAt: number;
}

export interface OPDSSubscriptionState {
  catalogId: string;
  lastCheckedAt: number;
  knownEntryIds: string[];
  /** `<updated>` date of each known entry as last downloaded (#8864). */
  entryUpdated?: Record<string, string>;
  failedEntries: FailedEntry[];
  /** Show (#9252): the entries the reader has seen. Unset until the first check. */
  seenEntryIds?: string[];
  /** Show (#9252): the catalog address `seenEntryIds` were read from. */
  seenURL?: string;
  /** Show (#9252): the entries of the last check the reader hasn't seen. */
  newEntryIds?: string[];
}

export interface SyncResult {
  newBooks: Book[];
  totalNewBooks: number;
  errors: Array<{ catalogId: string; catalogName: string; error: string }>;
}

// --- Helpers ---

export function isRetryEligible(entry: FailedEntry): boolean {
  if (entry.attempts >= MAX_RETRY_ATTEMPTS) return false;
  const backoff = RETRY_BACKOFF_MS * Math.pow(2, entry.attempts);
  return Date.now() - entry.lastAttemptAt >= backoff;
}
