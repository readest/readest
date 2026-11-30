import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useEnv } from '@/context/EnvContext';
import { useSyncContext } from '@/context/SyncContext';
import { SyncData, SyncOp, SyncResult, SyncType } from '@/libs/sync';
import { recordFlow } from '@/services/sync/dataFlow/log';
import type { FlowDirection } from '@/services/sync/dataFlow/types';
import { isSyncCategoryEnabled } from '@/services/sync/syncCategories';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { transformBookConfigFromDB } from '@/utils/transform';
import { transformBookNoteFromDB } from '@/utils/transform';
import { transformBookFromDB } from '@/utils/transform';
import { DBBook, DBBookConfig, DBBookNote } from '@/types/records';
import { Book, BookConfig, BookDataRecord, BookNote } from '@/types/book';
import { navigateToLogin } from '@/utils/nav';
import { useReaderStore } from '@/store/readerStore';
import { useLibraryStore } from '@/store/libraryStore';
import {
  canAccessOpdsArchiveHash,
  OPDS_ARCHIVE_LIBRARY_OWNER_KEY,
  getActiveOpdsArchiveScope,
  isOpdsArchiveHash,
  parseOpdsArchiveSource,
} from '@/services/opds/archiveSource';

const transformsFromDB = {
  books: transformBookFromDB,
  notes: transformBookNoteFromDB,
  configs: transformBookConfigFromDB,
};

// The incremental-pull watermark. The server stamps a `synced_at` on every
// books write (issue #4678), so it — not updated_at — is the monotonic cursor:
// keying on it lets a server-resolved merge propagate without the date-read
// library jumping to sync-processing time. Rows without synced_at (configs,
// notes, or a pre-migration server) fall back to max(updated_at, deleted_at);
// for books a delete bumps synced_at too, so deleted_at need not be consulted.
export const computeMaxTimestamp = (records: BookDataRecord[]): number => {
  let maxTime = 0;
  for (const rec of records) {
    if (rec.synced_at) {
      maxTime = Math.max(maxTime, new Date(rec.synced_at).getTime());
      continue;
    }
    if (rec.updated_at) {
      maxTime = Math.max(maxTime, new Date(rec.updated_at).getTime());
    }
    if (rec.deleted_at) {
      maxTime = Math.max(maxTime, new Date(rec.deleted_at).getTime());
    }
  }
  return maxTime;
};

// Count the records a pull surfaces to the user as "synced". Deleted records
// never count. For books we additionally require an upload state: a book is
// indexed in the cloud as soon as its metadata syncs, but updateLibrary only
// adds books that are uploaded && !deleted, so counting metadata-only books
// would over-report relative to what actually lands in the library.
export const countSyncedRecords = (
  type: SyncType,
  records: BookDataRecord[] | null | undefined,
  knownBookHashes: ReadonlySet<string> = new Set(),
): number => {
  if (!records?.length) return 0;
  const scope = getActiveOpdsArchiveScope();
  return records.filter((rec) => {
    if (rec.deleted_at) return false;
    if (type !== 'books') return true;
    if (!isOpdsArchiveHash(rec.book_hash)) return !!rec.uploaded_at;
    if (knownBookHashes.has(rec.book_hash) || !canAccessOpdsArchiveHash(rec.book_hash, scope)) {
      return false;
    }
    try {
      const { metadata, format } = rec as BookDataRecord & Pick<DBBook, 'metadata' | 'format'>;
      return (
        format === 'CBZ' &&
        !!parseOpdsArchiveSource(JSON.parse(metadata ?? '{}')?.opdsArchiveSource)
      );
    } catch {
      return false;
    }
  }).length;
};

const FLOW_KINDS = { books: 'books', configs: 'progress', notes: 'notes' } as const;

// Book rows are metadata: their files are counted by the transfer manager.
const recordCloudFlow = (
  direction: FlowDirection,
  type: SyncType,
  count: number,
  error?: string,
) => {
  if (type === 'stats') return;
  const kind = FLOW_KINDS[type];
  const entries = type === 'books' ? 0 : count;
  recordFlow({ connector: 'readest-cloud', direction, kind, count: entries, error });
};

export const BOOKS_PULL_PAGE_SIZE = 1000;

/**
 * Pull the books delta in bounded pages: a delta grown to a whole 10k-book
 * library in one response exceeded Cloudflare Worker limits (error 1102) and
 * wedged the device — the pull failed forever and the cursor never advanced.
 * The server orders each page by synced_at ascending and completes it to the
 * trailing timestamp, so advancing the cursor to the newest row seen never
 * skips rows; the millisecond-truncated cursor can re-return boundary rows,
 * deduped here with last-wins. A page shorter than the limit — or a cursor
 * that cannot advance — ends the walk. `onPage` runs after each page so the
 * caller can persist the cursor and an interrupted initial sync resumes
 * instead of restarting.
 */
export async function pullBooksPaged(
  pull: (since: number, limit: number) => Promise<BookDataRecord[] | null | undefined>,
  since: number,
  onPage?: (cursor: number) => void,
  pageSize = BOOKS_PULL_PAGE_SIZE,
): Promise<BookDataRecord[]> {
  const byHash = new Map<string, BookDataRecord>();
  let cursor = since;
  for (;;) {
    let page: BookDataRecord[];
    try {
      page = (await pull(cursor, pageSize)) ?? [];
    } catch (err) {
      // A failed FIRST page delivered nothing — let the caller handle it
      // (auth redirect, error surface). A failed LATER page must not discard
      // the pages already pulled: the cursor persisted by onPage has advanced
      // past them, so dropping them here would skip their rows forever. Keep
      // the partial delta — it matches the cursor — and resume next sync.
      if (cursor === since) throw err;
      break;
    }
    for (const rec of page) {
      byHash.set(rec.book_hash ?? rec.id, rec);
    }
    const pageMax = computeMaxTimestamp(page);
    if (pageMax > cursor) {
      cursor = pageMax;
      onPage?.(cursor);
    } else if (page.length > 0) {
      break;
    }
    if (page.length < pageSize) break;
  }
  return [...byHash.values()];
}

const ONE_DAY_IN_MS = 24 * 60 * 60 * 1000;
export function useSync(bookKey?: string) {
  const router = useRouter();
  const { envConfig } = useEnv();
  const { settings, setSettings, saveSettings } = useSettingsStore();
  const getConfig = useBookDataStore((s) => s.getConfig);
  const setConfig = useBookDataStore((s) => s.setConfig);
  const { setIsSyncing } = useReaderStore();

  const [syncingBooks, setSyncingBooks] = useState(false);
  const [syncingConfigs, setSyncingConfigs] = useState(false);
  const [syncingNotes, setSyncingNotes] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [lastSyncedAtBooks, setLastSyncedAtBooks] = useState<number>(0);
  const [lastSyncedAtConfigs, setLastSyncedAtConfigs] = useState<number>(0);
  const [lastSyncedAtNotes, setLastSyncedAtNotes] = useState<number>(0);
  const [lastSyncedAtInited, setLastSyncedAtInited] = useState(false);
  // The book's config only matters until the first sync is set up below: every
  // page turn and progress save replaces it, which would re-render the viewer
  // and annotator this hook runs in.
  const config = useBookDataStore((s) =>
    bookKey && !lastSyncedAtInited ? s.getConfig(bookKey) : null,
  );

  const [syncing, setSyncing] = useState(false);
  // null means unsynced, empty array means synced no changes
  const [syncResult, setSyncResult] = useState<SyncResult>({
    books: null,
    configs: null,
    notes: null,
  });
  const [syncedBooks, setSyncedBooks] = useState<Book[] | null>(null);
  const [syncedConfigs, setSyncedConfigs] = useState<BookConfig[] | null>(null);
  const [syncedNotes, setSyncedNotes] = useState<BookNote[] | null>(null);

  const { syncClient } = useSyncContext();

  useEffect(() => {
    if (!bookKey) return;
    setIsSyncing(bookKey, syncing);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey, syncing]);

  useEffect(() => {
    if (!settings.version) return;
    if (bookKey && !config?.location) return;
    if (lastSyncedAtInited) return;

    const lastSyncedBooksAt = settings.lastSyncedAtBooks ?? 0;
    const lastSyncedConfigsAt = config?.lastSyncedAtConfig ?? settings.lastSyncedAtConfigs ?? 0;
    const lastSyncedNotesAt = config?.lastSyncedAtNotes ?? settings.lastSyncedAtNotes ?? 0;
    const now = Date.now();
    setLastSyncedAtBooks(
      now - lastSyncedBooksAt > 3 * ONE_DAY_IN_MS ? 0 : lastSyncedBooksAt - ONE_DAY_IN_MS,
    );
    setLastSyncedAtConfigs(
      now - lastSyncedConfigsAt > 3 * ONE_DAY_IN_MS ? 0 : lastSyncedConfigsAt - ONE_DAY_IN_MS,
    );
    setLastSyncedAtNotes(
      now - lastSyncedNotesAt > 3 * ONE_DAY_IN_MS ? 0 : lastSyncedNotesAt - ONE_DAY_IN_MS,
    );
    setLastSyncedAtInited(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey, settings, config]);

  /** Newest change this device already had before a sync, from the live store. */
  const lastSeenAt = (type: SyncType, bookId?: string) => {
    const latest = useSettingsStore.getState().settings;
    // The live config: a push moments ago moved lastPushedAt, and a pull brings
    // this device's own push back, since the server doesn't tell devices apart.
    const book = bookId && bookKey ? getConfig(bookKey) : null;
    if (type === 'configs') {
      if (!bookId) return latest.lastSyncedAtConfigs ?? 0;
      return Math.max(book?.lastSyncedAtConfig ?? 0, book?.lastPushedAtConfig ?? 0);
    }
    if (!bookId) return latest.lastSyncedAtNotes ?? 0;
    return Math.max(book?.lastSyncedAtNotes ?? 0, book?.lastPushedAtNotes ?? 0);
  };

  // bookId is for configs and notes only, if bookId is provided, only pull changes for that book
  // and update the lastSyncedAt for that book in the book config
  const pullChanges = async (
    type: SyncType,
    since: number,
    setLastSyncedAt: React.Dispatch<React.SetStateAction<number>>,
    setSyncing: React.Dispatch<React.SetStateAction<boolean>>,
    bookId?: string,
    metaHash?: string,
  ) => {
    const owner = type === 'books' ? getActiveOpdsArchiveScope() : undefined;
    setSyncing(true);
    setSyncError(null);

    try {
      let records: BookDataRecord[] | null | undefined;
      if (type === 'books' && !bookId && !metaHash) {
        records = await pullBooksPaged(
          async (cursor, limit) => {
            const result = await syncClient.pullChanges(cursor, type, undefined, undefined, limit);
            return (result as unknown as Record<string, BookDataRecord[] | null | undefined>)[type];
          },
          since,
          (cursor) => {
            if (owner !== getActiveOpdsArchiveScope()) return;
            // Persist the cursor per page so an interrupted initial sync
            // resumes from the last page instead of restarting from `since`.
            setLastSyncedAt(cursor);
            const settings = useSettingsStore.getState().settings;
            settings.lastSyncedAtBooks = cursor;
            setSettings(settings);
          },
        );
      } else {
        const result = await syncClient.pullChanges(since, type, bookId, metaHash);
        records = (result as unknown as Record<string, BookDataRecord[] | null | undefined>)[type];
      }
      if (owner && owner !== getActiveOpdsArchiveScope()) return 0;
      if (owner && typeof localStorage !== 'undefined') {
        localStorage.setItem(OPDS_ARCHIVE_LIBRARY_OWNER_KEY, owner);
      }
      setSyncResult({ ...syncResult, [type]: records });
      // A pull looks back further than the cursor, so it brings records again.
      const seenUpTo = lastSeenAt(type, bookId);
      const newRecords = records?.filter((rec) => computeMaxTimestamp([rec]) > seenUpTo);
      recordCloudFlow('pull', type, countSyncedRecords(type, newRecords));
      if (since > 1000 && !records?.length) return 0;
      // For since <= 1000, we set lastSyncedAt to now if no records returned
      const maxTime = records?.length ? computeMaxTimestamp(records) : Date.now();
      setLastSyncedAt(maxTime);

      // due to closures in React hooks the settings might be stale
      // we need to fetch the latest settings from store
      const settings = useSettingsStore.getState().settings;
      switch (type) {
        case 'books':
          settings.lastSyncedAtBooks = maxTime;
          setSettings(settings);
          break;
        case 'configs':
          if (!bookId) {
            settings.lastSyncedAtConfigs = maxTime;
            setSettings(settings);
          } else if (bookKey) {
            setConfig(bookKey, { lastSyncedAtConfig: maxTime });
          }
          break;
        case 'notes':
          if (!bookId) {
            settings.lastSyncedAtNotes = maxTime;
            setSettings(settings);
          } else if (bookKey) {
            setConfig(bookKey, { lastSyncedAtNotes: maxTime });
          }
          break;
      }
      const knownBookHashes =
        type === 'books'
          ? new Set(useLibraryStore.getState().library.map(({ hash }) => hash))
          : undefined;
      return countSyncedRecords(type, records, knownBookHashes);
    } catch (err: unknown) {
      console.error(err);
      recordCloudFlow(
        'pull',
        type,
        0,
        err instanceof Error ? err.message : `Error pulling ${type}`,
      );
      if (err instanceof Error) {
        // Read live store settings, not the stale hook closure (see below).
        const latest = useSettingsStore.getState().settings;
        if (err.message.includes('Not authenticated') && latest.keepLogin) {
          latest.keepLogin = false;
          setSettings(latest);
          navigateToLogin(router);
        }
        setSyncError(err.message || `Error pulling ${type}`);
      } else {
        setSyncError(`Error pulling ${type}`);
      }
      return 0;
    } finally {
      setSyncing(false);
      // Persist the LIVE store settings, never the hook-closure `settings`
      // captured at this pull's render. On a slow connection a settings
      // change that lands mid-pull (notably a WebDAV connect, which is the
      // only integration not re-hydrated from the server replica) would be
      // silently overwritten on disk here and read back as "Not connected"
      // after the app is reopened. Issue #4780.
      saveSettings(envConfig, useSettingsStore.getState().settings);
    }
  };

  const pushChanges = async (payload: SyncData): Promise<boolean> => {
    setSyncing(true);
    setSyncError(null);
    const pushedTypes = (['books', 'configs', 'notes'] as const).filter((type) => payload[type]);

    try {
      const result = await syncClient.pushChanges(payload);
      setSyncResult(result);
      for (const type of pushedTypes) {
        const seenUpTo = lastSeenAt(type, bookKey);
        const rows = (payload[type] ?? []) as { updatedAt?: number }[];
        const changed = rows.filter((row) => (row.updatedAt ?? seenUpTo + 1) > seenUpTo);
        recordCloudFlow('push', type, changed.length);
      }
      return true;
    } catch (err: unknown) {
      console.error(err);
      const message = err instanceof Error ? err.message : 'Error pushing changes';
      for (const type of pushedTypes) recordCloudFlow('push', type, 0, message);
      if (err instanceof Error) {
        setSyncError(err.message || 'Error pushing changes');
      } else {
        setSyncError('Error pushing changes');
      }
      return false;
    } finally {
      setSyncing(false);
    }
  };

  const syncBooks = useCallback(
    async (books?: Book[], op: SyncOp = 'both', since?: number) => {
      if (!lastSyncedAtInited) return;
      if (!isSyncCategoryEnabled('book')) return;
      if ((op === 'push' || op === 'both') && books?.length) {
        await pushChanges({ books });
      }
      if (op === 'pull' || op === 'both') {
        return await pullChanges(
          'books',
          since ?? lastSyncedAtBooks + 1,
          setLastSyncedAtBooks,
          setSyncingBooks,
        );
      }
      return;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lastSyncedAtInited, lastSyncedAtBooks],
  );

  const syncConfigs = useCallback(
    async (bookConfigs?: BookConfig[], bookId?: string, metaHash?: string, op: SyncOp = 'both') => {
      if (!bookId && !lastSyncedAtInited) return;
      if (!isSyncCategoryEnabled('progress')) return;
      if ((op === 'push' || op === 'both') && bookConfigs?.length) {
        const pushed = await pushChanges({ configs: bookConfigs });
        if (pushed && bookId && bookKey) {
          setConfig(bookKey, { lastPushedAtConfig: Date.now() });
        }
      }
      if (op === 'pull' || op === 'both') {
        await pullChanges(
          'configs',
          lastSyncedAtConfigs,
          setLastSyncedAtConfigs,
          setSyncingConfigs,
          bookId,
          metaHash,
        );
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lastSyncedAtInited, lastSyncedAtConfigs],
  );

  const syncNotes = useCallback(
    async (bookNotes?: BookNote[], bookId?: string, metaHash?: string, op: SyncOp = 'both') => {
      if (!lastSyncedAtInited) return;
      if (!isSyncCategoryEnabled('note')) return;
      let pushed: boolean | undefined;
      if ((op === 'push' || op === 'both') && bookNotes?.length) {
        pushed = await pushChanges({ notes: bookNotes });
        if (pushed && bookId && bookKey) {
          setConfig(bookKey, { lastPushedAtNotes: Date.now() });
        }
      }
      if (op === 'pull' || op === 'both') {
        await pullChanges(
          'notes',
          lastSyncedAtNotes,
          setLastSyncedAtNotes,
          setSyncingNotes,
          bookId,
          metaHash,
        );
      }
      return pushed;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lastSyncedAtInited, lastSyncedAtNotes],
  );

  useEffect(() => {
    if (!syncing && syncResult) {
      const { books: dbBooks, configs: dbBookConfigs, notes: dbBookNotes } = syncResult;
      const books = dbBooks?.map((dbBook) =>
        transformsFromDB['books'](dbBook as unknown as DBBook),
      );
      const configs = dbBookConfigs?.map((dbBookConfig) =>
        transformsFromDB['configs'](dbBookConfig as unknown as DBBookConfig),
      );
      const notes = dbBookNotes?.map((dbBookNote) =>
        transformsFromDB['notes'](dbBookNote as unknown as DBBookNote),
      );
      if (books) setSyncedBooks(books);
      if (configs) setSyncedConfigs(configs);
      if (notes) setSyncedNotes(notes);
    }
  }, [syncResult, syncing]);

  return {
    syncing: syncingBooks || syncingConfigs || syncingNotes,
    syncError,
    syncResult,
    syncedBooks,
    syncedConfigs,
    syncedNotes,
    lastSyncedAtBooks,
    lastSyncedAtNotes,
    lastSyncedAtConfigs,
    useSyncInited: lastSyncedAtInited,
    pullChanges,
    pushChanges,
    syncBooks,
    syncConfigs,
    syncNotes,
  };
}
