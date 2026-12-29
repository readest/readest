import { recordFlow } from '@/services/sync/dataFlow/log';
import { ABSClient } from '@/services/audiobookshelf/client';
import { createAbsClient } from '@/services/audiobookshelf/createClient';
import {
  isLocalProgressFresher,
  readLocalLastPlayedAt,
} from '@/services/audiobookshelf/progressSync';
import type { EnvConfigType } from '@/services/environment';
import { downloadFile } from '@/libs/storage';
import type { BookMetadata } from '@/libs/document';
import type { ABSLibraryItem, ABSMediaProgress, ABSServer } from '@/types/audiobookshelf';
import type { AppService } from '@/types/system';
import type { Book } from '@/types/book';
import {
  buildAbsBookMetadata,
  makeAbsCompanionEbookPath,
  makeAbsFilePath,
  parseAbsFilePath,
} from '@/utils/audiobook';
import { getCoverFilename, getSeriesIndex } from '@/utils/book';
import { md5, partialMD5FromBytes } from '@/utils/md5';
import { stubTranslation as _, uniqueId } from '@/utils/misc';
import { findABSServerById, useABSServerStore } from '@/store/absServerStore';
import { useLibraryStore } from '@/store/libraryStore';

/** Number of audio tracks a library item carries, from whichever field the server populated. */
const audioTrackCount = (item: ABSLibraryItem): number =>
  item.media.numAudioFiles ?? item.media.numTracks ?? item.media.tracks?.length ?? 0;

/** True for book-type items that actually have audio (excludes ebook-only entries and podcasts). */
const isAudiobookItem = (item: ABSLibraryItem): boolean =>
  item.mediaType === 'book' && audioTrackCount(item) > 0;

/** True for book-type items with a primary ebook and no audio tracks. */
const isEbookItem = (item: ABSLibraryItem): boolean =>
  item.mediaType === 'book' && audioTrackCount(item) === 0 && !!item.media.ebookFile;

/** True when a book-type item also carries a primary ebook (`ebookFormat` on list items, `ebookFile` on expanded ones). */
const hasEbook = (item: ABSLibraryItem): boolean =>
  !!(item.media.ebookFormat || item.media.ebookFile);

/** True for podcast show items. */
const isPodcastItem = (item: ABSLibraryItem): boolean => item.mediaType === 'podcast';

/**
 * Episode count from whichever field the server populated: the library list
 * endpoint gives `numEpisodes` on minified podcast items; an expanded item
 * without it falls back to `episodes.length`.
 */
const episodeCount = (item: ABSLibraryItem): number =>
  item.media.numEpisodes ?? item.media.episodes?.length ?? 0;

const progressEqual = (a: Book['progress'], b: Book['progress']): boolean => {
  if (!a || !b) return !a && !b;
  return a[0] === b[0] && a[1] === b[1];
};

const normalizeStringList = (values?: string[] | null): string[] | undefined => {
  if (!values?.length) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out.length ? out : undefined;
};

const stringArrayEqual = (a?: readonly unknown[], b?: readonly unknown[]): boolean => {
  const left = a ?? [];
  const right = b ?? [];
  return left.length === right.length && left.every((val, idx) => val === right[idx]);
};

const sameSubject = (existing: BookMetadata['subject'], next: string[] | undefined): boolean =>
  Array.isArray(existing) ? stringArrayEqual(existing, next) : !existing && !next;

const parseAbsSeries = (item: ABSLibraryItem): { series?: string; seriesIndex?: number } => {
  const structured = item.media.metadata.series;
  if (structured) {
    const list = Array.isArray(structured) ? structured : [structured];
    const first = list.find((entry) => entry?.name?.trim());
    if (first) {
      return {
        series: first.name.trim(),
        seriesIndex: getSeriesIndex(first.sequence ?? undefined),
      };
    }
  }
  const rawName = item.media.metadata.seriesName?.trim();
  if (!rawName) return {};
  const match = rawName.match(/^(.+?)\s+#([^\s,]+)(?:,\s*.*)?$/);
  // Split off the suffix only when it reads as a position: "Saga #Origins"
  // is a name.
  const seriesIndex = getSeriesIndex(match?.[2]);
  if (match && seriesIndex !== undefined) return { series: match[1]!.trim(), seriesIndex };
  return { series: rawName };
};

const applySyncedMetadata = (
  base: BookMetadata | undefined,
  fields: { series?: string; seriesIndex?: number; subject?: string[] },
): BookMetadata | undefined => {
  const next: Record<string, unknown> = { ...(base ?? {}) };
  if (fields.series !== undefined) {
    next['series'] = fields.series;
  } else {
    delete next['series'];
  }
  if (fields.seriesIndex !== undefined) {
    next['seriesIndex'] = fields.seriesIndex;
  } else {
    delete next['seriesIndex'];
  }
  if (fields.subject !== undefined) {
    next['subject'] = fields.subject;
  } else {
    delete next['subject'];
  }
  return Object.keys(next).length ? (next as BookMetadata) : undefined;
};

/** Pure: compute the library delta for one server. Exported for tests. */
export const reconcileAbsBooks = (input: {
  server: ABSServer;
  items: ABSLibraryItem[]; // all items from all selected libraries
  progress: ABSMediaProgress[]; // from GET /api/me
  library: Book[]; // current full library
  /**
   * Per-book-hash ms stamp of this device's last local progress write, read
   * out of localStorage by the caller so this function stays pure. Drives the
   * same newest-wins rule the resume path uses (isLocalProgressFresher).
   */
  lastPlayedAtByHash: Map<string, number>;
  now: number;
}): { upserts: Book[]; tombstoneHashes: string[] } => {
  const { server, items, progress, library, lastPlayedAtByHash, now } = input;

  const progressByItemId = new Map(progress.map((p) => [p.libraryItemId, p]));

  // Only books that belong to this server participate in tombstoning /
  // matching; other servers' books and local books are never touched.
  const existingByFilePath = new Map<string, Book>();
  for (const book of library) {
    const parsed = parseAbsFilePath(book.filePath);
    if (parsed && parsed.serverId === server.id) {
      existingByFilePath.set(book.filePath!, book);
    }
  }

  const upserts: Book[] = [];
  const seenFilePaths = new Set<string>();

  // An item with audio and an ebook shows as two books: the audiobook, and
  // its ebook under a path of its own, to open in the reader (#8483).
  const rows = items.flatMap((item) => {
    const audio = isAudiobookItem(item);
    if (!isPodcastItem(item) && !audio && !isEbookItem(item)) return [];
    const ebookPath = makeAbsCompanionEbookPath(server.id, item.id);
    // Once the item loses its audio the ebook stays where its notes and
    // position are saved, rather than taking the audiobook's place.
    const companion = existingByFilePath.get(ebookPath);
    if (!audio && companion && !companion.deletedAt) {
      return [{ item, filePath: ebookPath, ebook: true }];
    }
    const row = { item, filePath: makeAbsFilePath(server.id, item.id), ebook: isEbookItem(item) };
    if (!audio || !hasEbook(item)) return [row];
    return [row, { item, filePath: ebookPath, ebook: true }];
  });

  for (const { item, filePath, ebook } of rows) {
    const podcast = isPodcastItem(item);
    seenFilePaths.add(filePath);

    const serverTitle = item.media.metadata.title || _('Untitled');
    const serverAuthor = podcast
      ? (item.media.metadata.author ?? '')
      : (item.media.metadata.authorName ?? '');
    const duration = podcast || ebook ? undefined : item.media.duration;
    const absMediaType = podcast ? 'podcast' : ebook ? 'ebook' : undefined;
    const primaryLanguage = item.media.metadata.language ?? undefined;
    const numEpisodes = podcast ? episodeCount(item) : undefined;
    const serverSeries = podcast ? {} : parseAbsSeries(item);
    const serverTags = normalizeStringList(item.media.tags);
    const serverSubjects = normalizeStringList(item.media.metadata.genres);
    // A show's own progress is never mapped — per-episode progress is a
    // later task, so a podcast item never looks up or applies server progress.
    const itemProgress = podcast || ebook ? undefined : progressByItemId.get(item.id);
    const serverProgress: Book['progress'] = itemProgress
      ? [Math.round(itemProgress.currentTime), Math.round(itemProgress.duration)]
      : undefined;

    const existing = existingByFilePath.get(filePath);
    if (existing) {
      // Newest wins, exactly as on the resume path. Without this a paused
      // book whose close-session failed had its fresher local position
      // re-clobbered and re-persisted by every 5-minute pass, while the
      // local `abs-last-played-<hash>` stamp stayed fresh — so the resume
      // rule then trusted the poisoned cache. Server absent = keep local.
      // Podcast shows always keep local: show-level progress mirrors the
      // last-played episode via the progress syncer (AbsProgressSyncer
      // #cacheLocally writes it into Book.progress on every episode's
      // pause/tick/seek/end) - reconcile never overwrites it, since a
      // podcast's own itemProgress lookup above is unconditionally undefined.
      const keepLocalProgress =
        podcast ||
        !itemProgress ||
        isLocalProgressFresher(lastPlayedAtByHash.get(existing.hash) ?? 0, itemProgress.lastUpdate);
      const bookProgress = keepLocalProgress ? existing.progress : serverProgress;

      // A user-edited title/author (metadataUpdatedAt set) wins over the
      // server's copy — mirrors pickFresherMetadata's field-level LWW for the
      // metadata group (src/app/library/utils/libraryUtils.ts): a routine
      // resync must not clobber a local edit just because progress moved.
      const keepMetadata = !!existing.metadataUpdatedAt;
      const title = keepMetadata ? existing.title : serverTitle;
      const author = keepMetadata ? existing.author : serverAuthor;
      const tags = keepMetadata ? existing.tags : serverTags;
      const seriesChanged =
        !keepMetadata &&
        (existing.metadata?.series !== serverSeries.series ||
          existing.metadata?.seriesIndex !== serverSeries.seriesIndex);
      const subjectChanged =
        !keepMetadata && !sameSubject(existing.metadata?.subject, serverSubjects);
      const tagsChanged = !keepMetadata && !stringArrayEqual(existing.tags, serverTags);

      const rowChanged =
        existing.title !== title ||
        existing.author !== author ||
        existing.duration !== duration ||
        existing.absMediaType !== absMediaType ||
        existing.episodeCount !== numEpisodes ||
        !progressEqual(existing.progress, bookProgress) ||
        (existing.deletedAt ?? null) !== null ||
        // The cloud sync mirror is missing (a row created before it existed)
        // or was dropped by a metadata edit, which rewrites `metadata`
        // wholesale. Without it the row syncs to peers with no identity.
        existing.metadata?.absSource !== filePath;
      if (!rowChanged && !seriesChanged && !subjectChanged && !tagsChanged) continue;

      const updated: Book = {
        ...existing,
        title,
        author,
        sourceTitle: title,
        duration,
        absMediaType,
        episodeCount: numEpisodes,
        primaryLanguage,
        progress: bookProgress,
        deletedAt: null,
        // updatedAt is the Date Read sort key: a series, tag or genre change
        // on the server must not reorder it, as a local edit doesn't (#6414).
        updatedAt: rowChanged ? now : existing.updatedAt,
      };
      if (tags !== undefined) {
        updated.tags = tags;
      } else {
        delete updated.tags;
      }
      updated.metadata = buildAbsBookMetadata({
        ...updated,
        metadata: keepMetadata
          ? existing.metadata
          : applySyncedMetadata(existing.metadata, {
              series: serverSeries.series,
              seriesIndex: serverSeries.seriesIndex,
              subject: serverSubjects,
            }),
      });
      upserts.push(updated);
    } else {
      const stub: Book = {
        hash: md5(filePath),
        format: 'ABS',
        filePath,
        title: serverTitle,
        author: serverAuthor,
        sourceTitle: serverTitle,
        duration,
        absMediaType,
        episodeCount: numEpisodes,
        primaryLanguage,
        ...(serverTags ? { tags: serverTags } : {}),
        progress: podcast ? undefined : serverProgress,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      // The identity and badge fields have no cloud columns, so they ride to
      // peers inside `metadata` — see buildAbsBookMetadata.
      stub.metadata = buildAbsBookMetadata({
        ...stub,
        metadata: applySyncedMetadata(undefined, {
          series: serverSeries.series,
          seriesIndex: serverSeries.seriesIndex,
          subject: serverSubjects,
        }),
      });
      upserts.push(stub);
    }
  }

  const tombstoneHashes: string[] = [];
  for (const [filePath, book] of existingByFilePath) {
    if (!seenFilePaths.has(filePath) && !book.deletedAt) {
      tombstoneHashes.push(book.hash);
    }
  }

  return { upserts, tombstoneHashes };
};

const toEnvConfig = (appService: AppService): EnvConfigType => ({
  getAppService: async () => appService,
});

/**
 * Download and write an upserted book's cover. Best effort: any failure
 * (offline, 404, empty body) is logged and skipped, never fails the sync.
 * Mirrors applyOPDSCover (src/services/opds/cover.ts), minus probeAuth —
 * ABS cover URLs are unauthenticated. Returns true when the cover was
 * written and the book's cover fields were updated.
 */
const downloadAbsCover = async (
  appService: AppService,
  client: ABSClient,
  book: Book,
  itemId: string,
): Promise<boolean> => {
  const tmpPath = await appService.resolveFilePath(`abs_cover_${uniqueId()}`, 'Cache');
  try {
    await downloadFile({
      appService,
      dst: tmpPath,
      cfp: '',
      url: client.buildCoverUrl(itemId),
      headers: { Accept: 'image/*' },
      singleThreaded: true,
      skipSslVerification: client.allowSelfSignedCert,
    });
    const bytes = (await appService.readFile(tmpPath, 'None', 'binary')) as ArrayBuffer;
    if (!bytes?.byteLength) return false;
    await appService.writeFile(getCoverFilename(book), 'Books', bytes);
    book.coverHash = partialMD5FromBytes(bytes);
    book.coverImageUrl = await appService.generateCoverImageUrl(book);
    return true;
  } catch (error) {
    console.warn(`[ABS] failed to download cover for "${book.title}":`, error);
    return false;
  } finally {
    try {
      await appService.deleteFile(tmpPath, 'None');
    } catch {
      // best effort cache cleanup
    }
  }
};

/**
 * Download an ABS book's missing cover from its server, unauthenticated, and
 * set its cover fields in place — only safe on a book not yet in the store.
 * A no-op (false) for a non-ABS book, one whose server row is absent, or one
 * whose cover is already on disk.
 */
export const fetchAbsBookCover = async (appService: AppService, book: Book): Promise<boolean> => {
  const parsed = parseAbsFilePath(book.filePath);
  if (!parsed) return false;
  const server = findABSServerById(parsed.serverId);
  if (!server || server.deletedAt) return false;
  if (await appService.exists(getCoverFilename(book), 'Books')) return false;
  // Cover downloads never touch token endpoints, so no refresh callback.
  const client = new ABSClient(server, { onTokensUpdated: () => {} });
  return downloadAbsCover(appService, client, book, parsed.itemId);
};

/**
 * Fetch missing covers for ABS books whose server row is present, without
 * requiring authentication — ABS cover endpoints are public. Covers the
 * books-adopted-via-cloud case: a device that received the book rows and the
 * server row but has no (valid) login yet would otherwise show placeholder
 * tiles until its first authenticated library sync. Cloned books replace
 * their store entries only on success; originals are never mutated in place.
 */
export const backfillAbsCovers = async (appService: AppService): Promise<void> => {
  const { library } = useLibraryStore.getState();
  const replaced = new Map<string, Book>();
  for (const book of library) {
    if (book.deletedAt) continue;
    const clone = { ...book };
    if (await fetchAbsBookCover(appService, clone)) {
      replaced.set(book.hash, clone);
    }
  }
  if (replaced.size === 0) return;
  // Re-read the store and take only the cover fields: the downloads are slow,
  // and the player, the reader or a concurrent sync may have written since
  // the first read (#8956).
  const current = useLibraryStore.getState().library;
  const newLibrary = current.map((book) => {
    const clone = replaced.get(book.hash);
    return clone
      ? { ...book, coverHash: clone.coverHash, coverImageUrl: clone.coverImageUrl }
      : book;
  });
  useLibraryStore.getState().setLibrary(newLibrary);
  await appService.saveLibraryBooks(newLibrary);
};

/** Orchestrates: fetch, reconcile, apply to the library store, download missing covers. */
const LIBRARY_PULL = { connector: 'audiobookshelf', direction: 'pull', kind: 'books' } as const;

export const syncAbsServer = async (appService: AppService, server: ABSServer): Promise<void> => {
  const client = createAbsClient(appService, server);

  const libraries = (await client.getLibraries()).filter(
    (lib) => lib.mediaType === 'book' || lib.mediaType === 'podcast',
  );
  const selectedLibraries = server.libraryIds
    ? libraries.filter((lib) => server.libraryIds!.includes(lib.id))
    : libraries;

  const itemLists = await Promise.all(
    selectedLibraries.map((lib) => client.getLibraryItems(lib.id)),
  );
  const items = itemLists.flat();
  const { mediaProgress } = await client.getMe();

  const now = Date.now();
  const reconcile = () => {
    const { library } = useLibraryStore.getState();
    // Read the local play stamps here so reconcileAbsBooks stays pure.
    const lastPlayedAtByHash = new Map<string, number>();
    for (const book of library) {
      if (parseAbsFilePath(book.filePath)) {
        lastPlayedAtByHash.set(book.hash, readLocalLastPlayedAt(book.hash));
      }
    }
    const delta = reconcileAbsBooks({
      server,
      items,
      progress: mediaProgress,
      library,
      lastPlayedAtByHash,
      now,
    });
    return { library, ...delta };
  };

  // Download covers for the books this pass upserts. These Book objects
  // aren't in the store, so downloadAbsCover can set their cover fields in
  // place; only those fields are carried over below.
  const covers = new Map<string, Pick<Book, 'coverHash' | 'coverImageUrl'>>();
  for (const book of reconcile().upserts) {
    const parsed = parseAbsFilePath(book.filePath);
    if (!parsed) continue;
    if (await appService.exists(getCoverFilename(book), 'Books')) continue;
    if (await downloadAbsCover(appService, client, book, parsed.itemId)) {
      covers.set(book.hash, { coverHash: book.coverHash, coverImageUrl: book.coverImageUrl });
    }
  }

  // Reconcile again on the library as it is now, with no await before the
  // store write: the downloads are slow, and writing back the first read
  // reverted whatever changed meanwhile, such as playback and reading
  // progress, imports, edits and deletions (#8956).
  const { library, upserts, tombstoneHashes } = reconcile();
  const merged = new Map(library.map((book) => [book.hash, book]));
  for (const book of upserts) merged.set(book.hash, book);
  for (const [hash, cover] of covers) {
    const book = merged.get(hash);
    if (book) merged.set(hash, { ...book, ...cover });
  }
  for (const hash of tombstoneHashes) {
    const existing = merged.get(hash);
    if (existing) merged.set(hash, { ...existing, deletedAt: now });
  }
  const newLibrary = Array.from(merged.values());

  // This runs every few minutes, and most passes find nothing new.
  const changed = upserts.length > 0 || covers.size > 0 || tombstoneHashes.length > 0;
  if (changed) useLibraryStore.getState().setLibrary(newLibrary);
  if (changed || appService.retryLibrarySave) {
    appService.retryLibrarySave = false;
    await appService.saveLibraryBooks(newLibrary);
  }

  useABSServerStore.getState().updateServer(server.id, { lastSyncedAt: now });
  await useABSServerStore.getState().saveABSServers(toEnvConfig(appService));
  // These are streaming stubs: only an offline download moves a file.
  recordFlow({ ...LIBRARY_PULL, count: 0 });
};

export const syncAllAbsServers = async (appService: AppService): Promise<void> => {
  const servers = useABSServerStore
    .getState()
    .getAvailableServers()
    .filter((s) => !s.disabled);
  const failures: string[] = [];
  for (const server of servers) {
    try {
      await syncAbsServer(appService, server);
    } catch (error) {
      console.error(`[ABS] sync failed for server "${server.name}":`, error);
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  // Last, so one server's success doesn't hide another's failure.
  for (const error of failures) recordFlow({ ...LIBRARY_PULL, error });
};

/** Tombstone all books belonging to a removed server. */
export const removeAbsServerBooks = async (
  appService: AppService,
  serverId: string,
): Promise<void> => {
  const now = Date.now();
  const { library } = useLibraryStore.getState();
  const newLibrary = library.map((book) => {
    const parsed = parseAbsFilePath(book.filePath);
    if (parsed && parsed.serverId === serverId && !book.deletedAt) {
      return { ...book, deletedAt: now };
    }
    return book;
  });
  useLibraryStore.getState().setLibrary(newLibrary);
  await appService.saveLibraryBooks(newLibrary);
};
