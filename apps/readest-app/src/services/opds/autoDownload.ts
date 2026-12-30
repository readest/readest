import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import type { OPDSCatalog } from '@/types/opds';
import { downloadFile } from '@/libs/storage';
import { getFileExtFromMimeType } from '@/libs/document';
import { needsProxy, getProxiedURL, probeAuth, probeFilename } from '@/app/opds/utils/opdsReq';
import { resolveURL, parseMediaType, getFileExtFromPath } from '@/app/opds/utils/opdsUtils';
import { getOPDSCatalogAuth } from '@/app/opds/utils/opdsAuth';
import { allowsSelfSignedCertAt } from '@/utils/tls';
import { recordFlow } from '@/services/sync/dataFlow/log';
import { READEST_OPDS_USER_AGENT } from '@/services/constants';
import { ImportError } from '@/services/errors';
import { autoPairBookOrbitFromOPDS } from '@/services/bookorbit/autoPair';
import { useSettingsStore } from '@/store/settingsStore';
import { applyOPDSCover } from './cover';
import { applyOPDSMetadata } from './metadata';
import { checkFeedForNewItems } from './feedChecker';
import {
  emptyState,
  loadSubscriptionState,
  saveSubscriptionState,
  pruneKnownEntryIds,
} from './subscriptionState';
import { findBookByOPDSSources, upsertOPDSSourceMapping } from './sourceMap';
import {
  isRetryEligible,
  DOWNLOAD_CONCURRENCY,
  MAX_RETRY_ATTEMPTS,
  PERSIST_BATCH_SIZE,
} from './types';
import type { PendingItem, SyncResult, OPDSSubscriptionState } from './types';
import { runWithConcurrency } from '@/utils/concurrency';
import { uniqueId } from '@/utils/misc';
import type { ProgressHandler } from '@/utils/transfer';

const BOOK_PULL = { connector: 'opds', direction: 'pull', kind: 'books' } as const;

interface FlowFailure {
  bookTitle?: string;
  error: string;
}

/**
 * Download a single item and import it into the library. `isUpdate` marks an
 * entry downloaded before whose `<updated>` date moved (#8864); it resolves
 * with no book when that book is no longer in the library.
 */
export async function downloadAndImport(
  item: PendingItem,
  catalog: OPDSCatalog,
  appService: AppService,
  books: Book[],
  isUpdate: boolean,
  signal?: AbortSignal,
  onProgress?: ProgressHandler,
): Promise<{ book?: Book; downloaded: boolean }> {
  signal?.throwIfAborted();
  const url = resolveURL(item.acquisitionHref, item.baseURL);
  // Identity gate (#5859): if this OPDS source already maps to a book still in
  // the library, it is already imported. Re-importing it would mint a NEW
  // book_hash for a re-packaged-but-identical file (calibre/CWA rewrites the
  // EPUB on each ingest, so the bytes — and thus partialMD5 — differ while the
  // content does not), stranding the reading position across hashes. Reuse the
  // existing book instead of re-downloading. A genuinely new edition changes
  // the feed entry id (or the acquisition URL), so it still imports normally.
  //
  // Look up under BOTH catalog keys: `contentId` is backfilled at a later save,
  // so a source imported before the backfill is mapped under `id` while later
  // syncs key on `contentId` — matching only one would miss the mapping and
  // re-import anyway.
  //
  // An update keeps its entry id and URL (calibre-based servers do), so the
  // gate would always match it: download it anyway, and import it over the
  // existing book by metaHash (#6703). A source mapped to a deleted book was
  // deleted by the reader: leave it deleted. A source mapped to no book (its
  // URL changed, or the mapping was never saved) downloads, as a new entry
  // does. A failed lookup can't tell a deleted book from a live one, so an
  // update retries later rather than risk bringing a deleted book back.
  const catalogIds = [...new Set([catalog.contentId, catalog.id].filter(Boolean) as string[])];
  let existing: Book | null = null;
  try {
    for (const catalogId of catalogIds) {
      existing = await findBookByOPDSSources(appService, {
        catalogId,
        sourceUrls: [url],
        library: books,
        includeDeleted: isUpdate,
      });
      if (existing) break;
    }
  } catch (e) {
    if (isUpdate) throw e;
    console.warn(`[OPDS] identity gate failed, proceeding without it:`, e);
  }
  if (existing?.deletedAt) {
    // An import over a book retires its old hash under the same metaHash
    // (#6703): the book lives on under the new one.
    const { metaHash } = existing;
    existing = books.find((b) => !b.deletedAt && metaHash && b.metaHash === metaHash) ?? existing;
  }
  if (existing && !isUpdate) {
    console.log(`[OPDS] "${item.title}" already imported for this source — skipping re-download`);
    return { book: existing, downloaded: false };
  }
  if (existing?.deletedAt) {
    console.log(`[OPDS] "${item.title}" was updated but is no longer in the library — skipping`);
    return { downloaded: false };
  }
  const { username, password, customHeaders } = getOPDSCatalogAuth(catalog, url);
  const allowSelfSignedCert = allowsSelfSignedCertAt(catalog, url);
  const useProxy = needsProxy(url);

  const downloadUrl = useProxy ? getProxiedURL(url, true, customHeaders) : url;
  const headers: Record<string, string> = {
    'User-Agent': READEST_OPDS_USER_AGENT,
    Accept: '*/*',
    ...(!useProxy ? customHeaders : {}),
  };

  if (username || password) {
    const authHeader = await probeAuth(
      url,
      username,
      password,
      useProxy,
      customHeaders,
      allowSelfSignedCert,
      signal,
    );
    if (authHeader) {
      headers['Authorization'] = authHeader;
    }
  }

  const parsed = parseMediaType(item.mimeType);
  const rawPathname = new URL(url).pathname;
  let pathname: string;
  try {
    pathname = decodeURIComponent(rawPathname);
  } catch {
    pathname = rawPathname;
  }
  const ext = getFileExtFromMimeType(parsed?.mediaType) || getFileExtFromPath(pathname);
  // Use the last non-empty path segment as the base; falling back to the
  // entry id avoids producing 200+ char filenames from deep URLs and keeps
  // us comfortably under the ~255-byte filesystem limit.
  // An update keeps the name its book was imported with: a PDF's metaHash is
  // salted with it, so under a new name the update would be a second book.
  const keptFilename = isUpdate ? existing?.originalFilename : undefined;
  const basename = uniqueId();
  const filename = ext ? `${basename}.${ext}` : basename;
  let dstFilePath = await appService.resolveFilePath(filename, 'Cache');

  console.log(`[OPDS] downloading "${item.title}" from ${url}`);
  const responseHeaders = await downloadFile({
    appService,
    dst: dstFilePath,
    cfp: '',
    url: downloadUrl,
    headers,
    singleThreaded: true,
    // Same per-catalog self-signed/private-CA opt-in as the manual download
    // path (#2871): the native downloader's rustls validation ignores the OS
    // trust store, so without it auto-download fails the TLS handshake on
    // servers where feed browsing and manual download work (#4988).
    skipSslVerification: allowSelfSignedCert,
    signal,
    onProgress,
  });

  // A named file goes in a folder of its own: downloads run in parallel, and
  // two can share a name. Not `basename`: a download with no extension is
  // saved under that name.
  const name = keptFilename || (await probeFilename(responseHeaders));
  if (name) {
    const dir = `${basename}-named`;
    await appService.createDir(dir, 'Cache', true);
    const newFilePath = await appService.resolveFilePath(`${dir}/${name}`, 'Cache');
    await appService.copyFile(dstFilePath, 'None', newFilePath, 'None');
    await appService.deleteFile(dstFilePath, 'None');
    dstFilePath = newFilePath;
  }

  const book = await appService.importBook(dstFilePath, books).catch((error) => {
    throw new ImportError(error);
  });
  if (!book) throw new Error(`importBook returned null for ${item.title}`);
  // The catalog's curated metadata wins over the file's embedded record
  // (#5270). Retry items rebuilt from FailedEntry carry none and skip.
  if (item.metadata) {
    applyOPDSMetadata(book, item.metadata);
  }
  // The catalog's own artwork wins over the one embedded in the file (#5270).
  // Best effort: a failure here must not fail an otherwise good import.
  if (item.coverHref) {
    try {
      const coverUrl = resolveURL(item.coverHref, item.baseURL);
      await applyOPDSCover({
        appService,
        book,
        coverUrl,
        ...getOPDSCatalogAuth(catalog, coverUrl),
        allowSelfSignedCert: allowsSelfSignedCertAt(catalog, coverUrl),
        signal,
      });
    } catch (error) {
      console.warn(`[OPDS] failed to apply the feed cover for "${item.title}":`, error);
    }
  }
  // Same pairing as the catalog's download button (#8684).
  if (item.audioHrefs) {
    await autoPairBookOrbitFromOPDS(
      book,
      item.audioHrefs,
      appService,
      useSettingsStore.getState().settings,
    );
  }
  try {
    await upsertOPDSSourceMapping(appService, {
      catalogId: catalog.contentId || catalog.id,
      sourceUrl: url,
      bookHash: book.hash,
    });
  } catch (error) {
    console.error('OPDS sync: failed to update source map:', error);
  }
  console.log(`[OPDS] imported "${item.title}"`);
  return { book, downloaded: true };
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
  signal?: AbortSignal,
): Promise<{
  newBooks: Book[];
  state: OPDSSubscriptionState;
  failedDownloads: FlowFailure[];
  error?: unknown;
}> {
  const state = await loadSubscriptionState(appService, catalog.id);
  // A known entry is only pending again when it was updated (#8864): from
  // discovery, or as a retry of a failed update.
  const knownIds = new Set(state.knownEntryIds);
  // With the option off, a failed update is no longer wanted: drop it and
  // keep it known, as Skip does, or discovery would list an id pruned from
  // knownEntryIds as a new entry. A failure saved before `update` was
  // recorded is an update when its id is known.
  if (!catalog.redownloadUpdated) {
    const dropped = state.failedEntries.filter((fe) => fe.update || knownIds.has(fe.entryId));
    for (const fe of dropped) knownIds.add(fe.entryId);
    state.knownEntryIds = [...knownIds];
    state.failedEntries = state.failedEntries.filter((fe) => !dropped.includes(fe));
  }
  // A failed update stays an update after its id drops out of the bounded
  // knownEntryIds, where the feed would list it as a new entry.
  const failedUpdates = new Set(
    state.failedEntries.filter((fe) => fe.update).map((fe) => fe.entryId),
  );
  const isUpdate = (entryId: string) => knownIds.has(entryId) || failedUpdates.has(entryId);

  // Discovery: find new items from feeds
  const pendingItems = await checkFeedForNewItems(catalog, state);
  // After discovery, which records baseline dates.
  const entryUpdated = { ...state.entryUpdated };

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
    updated: fe.updated,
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
  // An entry stays as it was loaded until its own outcome is known: one in
  // backoff, in a later batch or cut off keeps its attempt count.
  const failedEntries = new Map(state.failedEntries.map((fe) => [fe.entryId, fe]));
  // Cut off is not failed: that would skip a book for good after
  // MAX_RETRY_ATTEMPTS background checks too short to download it.
  const cutOff = new Set<string>();

  try {
    for (
      let offset = 0;
      offset < allItems.length && !signal?.aborted;
      offset += PERSIST_BATCH_SIZE
    ) {
      const batch = allItems.slice(offset, offset + PERSIST_BATCH_SIZE);
      const downloadResults = await runWithConcurrency(batch, DOWNLOAD_CONCURRENCY, (item) =>
        downloadAndImport(item, catalog, appService, books, isUpdate(item.entryId), signal).catch(
          (error) => {
            if (signal?.aborted) cutOff.add(item.entryId);
            throw error;
          },
        ),
      );

      const batchBooks: Book[] = [];
      const newKnownIds: string[] = [];

      for (const outcome of downloadResults) {
        const item = outcome.item;
        if ('result' in outcome) {
          if (outcome.result.book) batchBooks.push(outcome.result.book);
          newKnownIds.push(item.entryId);
          failedEntries.delete(item.entryId);
          if (item.updated) entryUpdated[item.entryId] = item.updated;
        } else if (!cutOff.has(item.entryId)) {
          const attempts = (failedEntries.get(item.entryId)?.attempts ?? 0) + 1;

          if (attempts >= MAX_RETRY_ATTEMPTS) {
            newKnownIds.push(item.entryId);
            failedEntries.delete(item.entryId);
            // This revision is given up on too: only a later date offers the
            // entry again, or discovery would restart its retries next check.
            if (item.updated) entryUpdated[item.entryId] = item.updated;
            console.error(
              `OPDS sync: permanently skipping "${item.title}" after ${attempts} failed attempts`,
            );
          } else {
            failedEntries.set(item.entryId, {
              entryId: item.entryId,
              href: item.acquisitionHref,
              baseURL: item.baseURL,
              title: item.title,
              updated: item.updated,
              update: isUpdate(item.entryId) || undefined,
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
      if (batchBooks.length > 0) {
        await onBooksImported?.(batchBooks);
        newBooks.push(...batchBooks);
      }
      for (const outcome of downloadResults) {
        if ('result' in outcome) {
          recordFlow({
            ...BOOK_PULL,
            bookTitle: outcome.item.title,
            count: outcome.result.downloaded ? 1 : 0,
          });
        } else if (!cutOff.has(outcome.item.entryId)) {
          const { error } = outcome;
          failedDownloads.push({
            bookTitle: outcome.item.title,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      // An updated entry is known already: keep one copy of its id.
      state.knownEntryIds = pruneKnownEntryIds([
        ...new Set([...state.knownEntryIds, ...newKnownIds]),
      ]);
      const stillKnown = new Set(state.knownEntryIds);
      state.entryUpdated = Object.fromEntries(
        Object.entries(entryUpdated).filter(([id]) => stillKnown.has(id)),
      );
      state.failedEntries = [...failedEntries.values()];
      state.lastCheckedAt = Date.now();
      await saveSubscriptionState(appService, state);
    }
  } catch (error) {
    return { newBooks, state, failedDownloads, error };
  }

  return { newBooks, state, failedDownloads };
}

/**
 * Show (#9252): count the entries the reader hasn't seen and download nothing.
 * The first check of an address takes what the feed holds as seen. Seen entries
 * stay out of `knownEntryIds`, the downloaded ones, so Download still gets them
 * later.
 */
async function countNewEntries(catalog: OPDSCatalog, appService: AppService): Promise<void> {
  const items = await checkFeedForNewItems(catalog, emptyState(catalog.id), true);
  // Loaded after the feed: the reader can open the catalog while it is fetched.
  const state = await loadSubscriptionState(appService, catalog.id);
  const ids = items.map((item) => item.entryId);
  const inFeed = new Set(ids);
  const seenHere = state.seenURL === catalog.url ? state.seenEntryIds : undefined;
  const seen = new Set([...(seenHere ?? ids), ...state.knownEntryIds]);
  await saveSubscriptionState(appService, {
    ...state,
    lastCheckedAt: Date.now(),
    newEntryIds: ids.filter((id) => !seen.has(id)),
    seenURL: catalog.url,
    // Only the entries gone from the feed are bounded: one still in it would
    // count as new again.
    seenEntryIds: [
      ...pruneKnownEntryIds([...seen].filter((id) => !inFeed.has(id))),
      ...ids.filter((id) => seen.has(id)),
    ],
  });
}

/**
 * Sync all OPDS catalogs that download new books or only show how many there are.
 *
 * Catalogs are processed sequentially: the per-catalog pool already runs
 * DOWNLOAD_CONCURRENCY parallel downloads, and a parallel fan-out across
 * catalogs would multiply that (N × DOWNLOAD_CONCURRENCY) and hammer
 * cellular connections. One failure does not block the others — each
 * catalog's errors are isolated and surfaced in the result.
 *
 * Aborting `signal` keeps the books already downloaded and leaves the rest for
 * the next check.
 */
export async function syncSubscribedCatalogs(
  catalogs: OPDSCatalog[],
  appService: AppService,
  books: Book[],
  onBooksImported?: (newBooks: Book[]) => Promise<void>,
  signal?: AbortSignal,
): Promise<SyncResult> {
  const eligible = catalogs.filter((c) => (c.autoDownload || c.showNew) && !c.disabled);
  if (eligible.length === 0) {
    return { newBooks: [], totalNewBooks: 0, errors: [] };
  }

  const allNewBooks: Book[] = [];
  const errors: SyncResult['errors'] = [];
  const failures: FlowFailure[] = [];
  let retriesPending = false;

  for (const catalog of eligible) {
    if (signal?.aborted) break;
    try {
      if (!catalog.autoDownload) {
        await countNewEntries(catalog, appService);
        continue;
      }
      const { newBooks, state, failedDownloads, error } = await syncCatalog(
        catalog,
        appService,
        books,
        onBooksImported,
        signal,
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
  if (failures.length === 0 && !retriesPending && !signal?.aborted) {
    recordFlow({ ...BOOK_PULL, count: 0 });
  }

  return {
    newBooks: allNewBooks,
    totalNewBooks: allNewBooks.length,
    errors,
  };
}
