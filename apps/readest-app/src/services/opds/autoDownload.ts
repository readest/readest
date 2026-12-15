import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import type { OPDSCatalog } from '@/types/opds';
import { recordFlow } from '@/services/sync/dataFlow/log';
import { downloadOPDSItem } from './download';
import { checkFeedForNewItems } from './feedChecker';
import {
  loadSubscriptionState,
  saveSubscriptionState,
  pruneKnownEntryIds,
} from './subscriptionState';
import {
  isRetryEligible,
  DOWNLOAD_CONCURRENCY,
  MAX_RETRY_ATTEMPTS,
  PERSIST_BATCH_SIZE,
} from './types';
import type { PendingItem, SyncResult, OPDSSubscriptionState, FailedEntry } from './types';
import { runWithConcurrency } from '@/utils/concurrency';

const BOOK_PULL = { connector: 'opds', direction: 'pull', kind: 'books' } as const;

interface FlowFailure {
  bookTitle?: string;
  error: string;
}

/**
 * Download a single item and import it into the library.
 */
async function downloadAndImport(
  item: PendingItem,
  catalog: OPDSCatalog,
  appService: AppService,
  books: Book[],
): Promise<{ book: Book; downloaded: boolean }> {
  return downloadOPDSItem(item, catalog, appService, books, {
    requireLocalAvailability: false,
    attachOpdsSource: Boolean(catalog.showInBookshelf),
  });
}

/**
 * Sync a single catalog: discover new items, retry failed, download, update state.
 *
 * A failure inside the download loop is returned rather than thrown so the
 * books earlier batches already committed are still reported: their entries
 * are in knownEntryIds now, so no later sync would rediscover them and the
 * caller would never get to queue them for cloud upload. The caller rethrows
 * `error` once it has taken `newBooks`.
 */
async function syncCatalog(
  catalog: OPDSCatalog,
  appService: AppService,
  books: Book[],
  onBooksImported?: (newBooks: Book[]) => Promise<void>,
): Promise<{
  newBooks: Book[];
  state: OPDSSubscriptionState;
  failedDownloads: FlowFailure[];
  error?: unknown;
}> {
  const state = await loadSubscriptionState(appService, catalog.id);

  // Discovery: find new items from feeds
  const pendingItems = await checkFeedForNewItems(catalog, state);

  // Failed entries still in their backoff window must not be re-attempted
  // until they become retry-eligible. They naturally reappear in
  // pendingItems (still in feed, not yet in knownEntryIds), so we have to
  // filter them out here. Without this, every sync would re-download the
  // same in-backoff entry and append a second copy to failedEntries —
  // surfacing as duplicate-key warnings in the failed-downloads dialog.
  const inBackoffIds = new Set(
    state.failedEntries.filter((fe) => !isRetryEligible(fe)).map((fe) => fe.entryId),
  );
  const eligiblePendingItems = pendingItems.filter((p) => !inBackoffIds.has(p.entryId));

  // Collect retry-eligible failed entries as PendingItems
  const retryItems: PendingItem[] = state.failedEntries.filter(isRetryEligible).map((fe) => ({
    entryId: fe.entryId,
    title: fe.title,
    acquisitionHref: fe.href,
    mimeType: 'application/octet-stream',
    // Failures saved before baseURL was recorded fall back to the catalog root.
    baseURL: fe.baseURL ?? catalog.url,
  }));

  // Dedupe: a retry-eligible failed entry can also reappear in pendingItems
  // (because the entry isn't in knownEntryIds yet). Prefer the pending copy
  // since it carries the freshly-discovered MIME type from the feed.
  const seenIds = new Set<string>();
  const allItems: PendingItem[] = [];
  for (const item of [...eligiblePendingItems, ...retryItems]) {
    if (seenIds.has(item.entryId)) continue;
    seenIds.add(item.entryId);
    allItems.push(item);
  }
  if (allItems.length === 0) {
    state.lastCheckedAt = Date.now();
    await saveSubscriptionState(appService, state);
    return { newBooks: [], state, failedDownloads: [] };
  }

  // Acquisition: download with bounded concurrency, in batches.
  //
  // Progress is persisted after every batch rather than once at the end. A
  // first sync of a large catalog runs for minutes and is a prime target for
  // Android's low-memory killer; with a single end-of-run write, a kill at
  // item N discarded all N imports and the next run restarted from zero, so
  // the sync could never converge however often it was retried. Batching
  // bounds that loss to one batch and lets successive runs make progress.
  const newBooks: Book[] = [];
  const failedDownloads: FlowFailure[] = [];
  const updatedFailedEntries: FailedEntry[] = [
    // Keep non-retry-eligible failures as-is
    ...state.failedEntries.filter((fe) => !isRetryEligible(fe)),
  ];
  // Attempt counts have to come from the state as it was loaded. Every batch
  // below reassigns `state.failedEntries`, and that array has already dropped
  // the retry-eligible originals — looking an entry up there from a later
  // batch would find nothing, reset its counter to 1, and retry it forever
  // instead of giving up at MAX_RETRY_ATTEMPTS.
  const priorAttempts = new Map(state.failedEntries.map((fe) => [fe.entryId, fe.attempts]));

  try {
    for (let offset = 0; offset < allItems.length; offset += PERSIST_BATCH_SIZE) {
      const batch = allItems.slice(offset, offset + PERSIST_BATCH_SIZE);
      const downloadResults = await runWithConcurrency(batch, DOWNLOAD_CONCURRENCY, (item) =>
        downloadAndImport(item, catalog, appService, books),
      );

      const batchPersistBooks: Book[] = [];
      const batchDownloadedBooks: Book[] = [];
      const newKnownIds: string[] = [];

      for (const outcome of downloadResults) {
        const item = outcome.item;
        if ('result' in outcome) {
          batchPersistBooks.push(outcome.result.book);
          if (outcome.result.downloaded) {
            batchDownloadedBooks.push(outcome.result.book);
          }
          newKnownIds.push(item.entryId);
        } else {
          const attempts = (priorAttempts.get(item.entryId) ?? 0) + 1;

          if (attempts >= MAX_RETRY_ATTEMPTS) {
            newKnownIds.push(item.entryId);
            console.error(
              `OPDS sync: permanently skipping "${item.title}" after ${attempts} failed attempts`,
            );
          } else {
            updatedFailedEntries.push({
              entryId: item.entryId,
              href: item.acquisitionHref,
              baseURL: item.baseURL,
              title: item.title,
              attempts,
              lastAttemptAt: Date.now(),
            });
          }
        }
      }

      // Persist the imported books BEFORE recording their entries as known: an
      // entry in knownEntryIds is never downloaded again, so a kill between the
      // two writes would otherwise lose the library rows for good while the
      // marker survives (#5658). In the reverse order a kill merely costs a
      // redundant re-download — imports are idempotent. A failed persist aborts
      // the catalog run, leaving this batch's entries unknown for the next sync.
      if (batchPersistBooks.length > 0) {
        await onBooksImported?.(batchPersistBooks);
      }
      if (batchDownloadedBooks.length > 0) {
        newBooks.push(...batchDownloadedBooks);
      }
      for (const outcome of downloadResults) {
        if ('result' in outcome) {
          recordFlow({
            ...BOOK_PULL,
            bookTitle: outcome.item.title,
            count: outcome.result.downloaded ? 1 : 0,
          });
        } else {
          const { error } = outcome;
          failedDownloads.push({
            bookTitle: outcome.item.title,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      state.knownEntryIds = pruneKnownEntryIds([...state.knownEntryIds, ...newKnownIds]);
      state.failedEntries = updatedFailedEntries;
      state.lastCheckedAt = Date.now();
      await saveSubscriptionState(appService, state);
    }
  } catch (error) {
    return { newBooks, state, failedDownloads, error };
  }

  return { newBooks, state, failedDownloads };
}

/**
 * Sync all OPDS catalogs that have autoDownload enabled.
 *
 * Catalogs are processed sequentially: the per-catalog pool already runs
 * DOWNLOAD_CONCURRENCY parallel downloads, and a parallel fan-out across
 * catalogs would multiply that (N × DOWNLOAD_CONCURRENCY) and hammer
 * cellular connections. One failure does not block the others — each
 * catalog's errors are isolated and surfaced in the result.
 */
export async function syncSubscribedCatalogs(
  catalogs: OPDSCatalog[],
  appService: AppService,
  books: Book[],
  onBooksImported?: (newBooks: Book[]) => Promise<void>,
): Promise<SyncResult> {
  const eligible = catalogs.filter((c) => c.autoDownload && !c.disabled);
  if (eligible.length === 0) {
    return { newBooks: [], totalNewBooks: 0, errors: [] };
  }

  const allNewBooks: Book[] = [];
  const errors: SyncResult['errors'] = [];
  const failures: FlowFailure[] = [];
  let retriesPending = false;

  for (const catalog of eligible) {
    try {
      const { newBooks, state, failedDownloads, error } = await syncCatalog(
        catalog,
        appService,
        books,
        onBooksImported,
      );
      failures.push(...failedDownloads);
      retriesPending ||= state.failedEntries.length > 0;
      // Take the books committed before the failure, then let the existing
      // error path run — those batches are already on disk and marked known.
      allNewBooks.push(...newBooks);
      if (error) throw error;
    } catch (reason) {
      console.error(`OPDS sync: catalog "${catalog.name}" failed:`, reason);
      const error = reason instanceof Error ? reason.message : String(reason);
      errors.push({ catalogId: catalog.id, catalogName: catalog.name, error });
      failures.push({ error });
      try {
        const state = await loadSubscriptionState(appService, catalog.id);
        state.lastCheckedAt = Date.now();
        await saveSubscriptionState(appService, state);
      } catch {
        // Best effort
      }
    }
  }
  // Last, so one catalog's success doesn't hide another's failure. A clean pass
  // with nothing new still counts, or an old failure would never clear.
  for (const failure of failures) recordFlow({ ...BOOK_PULL, ...failure });
  if (failures.length === 0 && !retriesPending) recordFlow({ ...BOOK_PULL, count: 0 });

  return {
    newBooks: allNewBooks,
    totalNewBooks: allNewBooks.length,
    errors,
  };
}
