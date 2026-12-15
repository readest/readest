import { MAX_VIRTUAL_ENTRIES_PER_CATALOG } from './types';
import type { Book, BookFormat } from '@/types/book';
import type { DatabaseService } from '@/types/database';
import type { BookMetadata } from '@/libs/document';
import type { OPDSCatalog, OPDSFeed, OPDSPublication } from '@/types/opds';
import type { AppService } from '@/types/system';
import { getFileExtFromMimeType } from '@/libs/document';
import { parseMediaType, getFileExtFromPath } from '@/app/opds/utils/opdsUtils';
import { normalizeCustomHeaders } from '@/utils/customHeaders';
import { formatAuthors, getPrimaryLanguage } from '@/utils/book';
import { getOPDSCoverHref } from './cover';
import {
  fetchFeed,
  feedHasContent,
  findNewestFeedURL,
  getAcquisitionLink,
  getEntryId,
  getNextPageUrl,
  sanitizePublicationMetadata,
} from './feedChecker';
import { isAudioLink } from './formats';
import { getOPDSBookMetadata, getOPDSLocalizedText, type OPDSBookMetadata } from './metadata';
import { withOPDSDb } from './sourceMap';
import {
  getOPDSCatalogKey,
  getVirtualBookHash,
  isOPDSBackedBook,
  isVirtualOPDSBook,
  isSameOriginAsCatalog,
  resolveSafeHttpURL,
} from './virtualBook';

export {
  getOPDSCatalogKey,
  getVirtualBookHash,
  isOPDSBackedBook,
  isVirtualOPDSBook,
  resolveSafeHttpURL,
  isSameOriginAsCatalog,
};

export { MAX_VIRTUAL_ENTRIES_PER_CATALOG };

export interface OPDSVirtualEntry {
  catalogId: string;
  entryId: string;
  position: number;
  title: string;
  author: string;
  acquisitionUrl: string;
  mimeType: string;
  coverUrl?: string;
  updated?: string;
  metadata?: OPDSBookMetadata;
}

export interface OPDSVirtualFeedPage {
  feedUrl: string;
  nextPageUrl?: string;
  visitedUrls?: string[];
  entries: OPDSVirtualEntry[];
  fetchedAt: number;
}

export interface OPDSVirtualFeedCache {
  catalogId: string;
  feedUrl: string;
  nextPageUrl?: string;
  fetchedAt: number;
  entries: OPDSVirtualEntry[];
}

const VALID_FORMATS = new Set<BookFormat>([
  'EPUB',
  'PDF',
  'MOBI',
  'AZW',
  'AZW3',
  'CBZ',
  'FB2',
  'FBZ',
  'TXT',
  'MD',
  'TEXTBUNDLE',
  'HTML',
]);

const getTrailingPathExt = (pathname: string): string => {
  const lower = pathname.toLowerCase();
  if (lower.endsWith('.fb2.zip')) return 'fbz';
  const filename = pathname.split('/').pop() ?? '';
  const dot = filename.lastIndexOf('.');
  if (dot <= 0) return '';
  const ext = filename.slice(dot + 1).toLowerCase();
  if (ext === 'htm') return 'html';
  return ext;
};

const withTransaction = async <T>(db: DatabaseService, fn: () => Promise<T>): Promise<T> => {
  await db.execute('BEGIN');
  try {
    const result = await fn();
    await db.execute('COMMIT');
    return result;
  } catch (error) {
    try {
      await db.execute('ROLLBACK');
    } catch {
      // Preserve the primary error if rollback also fails.
    }
    throw error;
  }
};

/** Infer a Readest BookFormat from an OPDS acquisition link's MIME type or URL path. */
export const inferOPDSBookFormat = (mimeType: string, acquisitionUrl: string): BookFormat => {
  const parsed = parseMediaType(mimeType);
  let pathname = '';
  try {
    pathname = decodeURIComponent(new URL(acquisitionUrl).pathname);
  } catch {
    pathname = acquisitionUrl;
  }
  const ext = (
    getFileExtFromMimeType(parsed?.mediaType) ||
    getTrailingPathExt(pathname) ||
    getFileExtFromPath(pathname) ||
    ''
  ).toUpperCase();
  if (VALID_FORMATS.has(ext as BookFormat)) {
    return ext as BookFormat;
  }
  return 'EPUB';
};

/**
 * Convert a cached OPDSVirtualEntry into a lightweight `Book` object suitable
 * for rendering on the bookshelf. Never persisted into `library.json`.
 */
export const toVirtualBook = (
  entry: OPDSVirtualEntry,
  catalogName: string,
  coverImageUrl?: string | null,
  fallbackTitle?: string,
): Book => {
  const updatedMs = entry.updated ? Date.parse(entry.updated) : NaN;
  const timestamp = Number.isFinite(updatedMs) ? updatedMs : 0;
  const primaryLanguage = entry.metadata?.language
    ? getPrimaryLanguage(entry.metadata.language)
    : undefined;
  const displayTitle = entry.title || fallbackTitle || 'Untitled';
  const normalizedMetadata: BookMetadata | undefined = entry.metadata
    ? {
        ...entry.metadata,
        title: entry.metadata.title ?? displayTitle,
        author: Array.isArray(entry.metadata.author)
          ? entry.metadata.author.join(', ')
          : (entry.metadata.author ?? entry.author),
        language: entry.metadata.language ?? '',
      }
    : undefined;

  return {
    hash: getVirtualBookHash(entry.catalogId, entry.entryId),
    format: inferOPDSBookFormat(entry.mimeType, entry.acquisitionUrl),
    title: displayTitle,
    author: entry.author,
    coverImageUrl: coverImageUrl ?? null,
    createdAt: timestamp,
    updatedAt: timestamp,
    primaryLanguage,
    metadata: normalizedMetadata,
    opdsSource: {
      catalogId: entry.catalogId,
      catalogName,
      entryId: entry.entryId,
      acquisitionUrl: entry.acquisitionUrl,
      mimeType: entry.mimeType,
      coverUrl: entry.coverUrl,
      updated: entry.updated,
      virtual: true,
    },
  };
};

/**
 * Extract OPDSVirtualEntry records from a parsed OPDS feed page.
 * Deduplicates entries by entryId within the page and skips publications
 * without a supported safe HTTP(S) direct acquisition link.
 */
export const extractVirtualEntries = (
  catalogId: string,
  feed: OPDSFeed,
  baseURL: string,
  positionOffset = 0,
): OPDSVirtualEntry[] => {
  const allPubs: OPDSPublication[] = [
    ...(Array.isArray(feed.publications) ? feed.publications : []),
    ...(Array.isArray(feed.groups)
      ? feed.groups.flatMap((g) => (Array.isArray(g?.publications) ? g.publications : []))
      : []),
  ];

  const entries: OPDSVirtualEntry[] = [];
  const seen = new Set<string>();

  for (const pub of allPubs) {
    if (!pub || typeof pub !== 'object') continue;
    try {
      const nonAudioLinks = Array.isArray(pub.links)
        ? pub.links.filter((link) => {
            if (!link || typeof link !== 'object') return false;
            if (typeof link.href !== 'string' || !resolveSafeHttpURL(link.href, baseURL)) {
              return false;
            }
            return !isAudioLink({
              href: link.href,
              type: typeof link.type === 'string' ? link.type : undefined,
              title: typeof link.title === 'string' ? link.title : undefined,
            });
          })
        : pub.links;
      const filteredPub = nonAudioLinks === pub.links ? pub : { ...pub, links: nonAudioLinks };

      const entryId = getEntryId(filteredPub, baseURL);
      if (!entryId || seen.has(entryId)) continue;

      const acqLink = getAcquisitionLink(filteredPub);
      if (!acqLink) continue;

      const acquisitionUrl = resolveSafeHttpURL(acqLink.href, baseURL);
      if (!acquisitionUrl) continue;

      const metadata = getOPDSBookMetadata(sanitizePublicationMetadata(filteredPub));
      const primaryLanguage = metadata.language ? getPrimaryLanguage(metadata.language) : undefined;
      const title =
        getOPDSLocalizedText(filteredPub?.metadata?.title)?.trim() ||
        (typeof acqLink.title === 'string' ? acqLink.title.trim() : '') ||
        '';
      const author = metadata.author ? formatAuthors(metadata.author, primaryLanguage) : '';
      const coverHref = getOPDSCoverHref(filteredPub);
      const coverUrl = coverHref
        ? (resolveSafeHttpURL(coverHref, baseURL) ?? undefined)
        : undefined;
      const rawUpdated =
        filteredPub?.metadata?.updated ||
        (filteredPub?.metadata as { modified?: unknown } | undefined)?.modified;
      const updated = typeof rawUpdated === 'string' ? rawUpdated : undefined;

      seen.add(entryId);
      entries.push({
        catalogId,
        entryId,
        position: positionOffset + entries.length,
        title,
        author,
        acquisitionUrl,
        mimeType: typeof acqLink.type === 'string' ? acqLink.type : 'application/octet-stream',
        coverUrl,
        updated,
        metadata: Object.keys(metadata).length ? metadata : undefined,
      });
    } catch {
      // Isolate malformed publication so one bad entry never fails the entire feed.
    }
  }

  return entries;
};

/**
 * Fetch a single page of virtual bookshelf entries for a catalog.
 *
 * Resolution order when `pageUrl` is omitted:
 *  1. `catalog.bookshelfFeedUrl` if configured (resolved against `catalog.url`).
 *  2. `catalog.url`; if it exposes a "by newest" feed (`findNewestFeedURL`),
 *     follow that feed when it contains publications, otherwise fall back to
 *     the root feed itself.
 *
 * When `pageUrl` is provided (pagination via `rel="next"`), fetches that URL
 * directly. `visitedUrls` breaks multi-hop pagination cycles.
 */
export const fetchVirtualFeedPage = async (
  catalog: OPDSCatalog,
  pageUrl?: string,
  visitedUrls?: ReadonlySet<string>,
  signal?: AbortSignal,
): Promise<OPDSVirtualFeedPage | null> => {
  const catalogId = getOPDSCatalogKey(catalog);
  const username = catalog.username ?? '';
  const password = catalog.password ?? '';
  const customHeaders = normalizeCustomHeaders(catalog.customHeaders);

  const rawTarget = pageUrl || catalog.bookshelfFeedUrl || catalog.url;
  const targetUrl = resolveSafeHttpURL(rawTarget, catalog.url);
  if (!targetUrl) return null;

  const visited = new Set<string>(visitedUrls);
  visited.add(targetUrl);

  const fetched = signal
    ? await fetchFeed(
        targetUrl,
        username,
        password,
        customHeaders,
        catalog,
        undefined,
        undefined,
        signal,
      )
    : await fetchFeed(targetUrl, username, password, customHeaders, catalog);
  if (!fetched) return null;
  visited.add(fetched.baseURL);

  let active = fetched;
  let activeEntries: OPDSVirtualEntry[] | undefined;

  if (!pageUrl && !catalog.bookshelfFeedUrl) {
    const newestUrl = findNewestFeedURL(fetched.feed, fetched.baseURL);
    if (newestUrl && newestUrl !== fetched.baseURL && newestUrl !== catalog.url) {
      visited.add(newestUrl);
      try {
        const newest = signal
          ? await fetchFeed(
              newestUrl,
              username,
              password,
              customHeaders,
              catalog,
              undefined,
              undefined,
              signal,
            )
          : await fetchFeed(newestUrl, username, password, customHeaders, catalog);
        if (newest) {
          visited.add(newest.baseURL);
          if (feedHasContent(newest.feed)) {
            const candidateEntries = extractVirtualEntries(catalogId, newest.feed, newest.baseURL);
            if (candidateEntries.length > 0) {
              active = newest;
              activeEntries = candidateEntries;
            } else {
              const newestNextHref = getNextPageUrl(newest.feed);
              const newestNext = newestNextHref
                ? resolveSafeHttpURL(newestNextHref, newest.baseURL)
                : null;
              const hasUsableNewestNext = Boolean(
                newestNext && newestNext !== newest.baseURL && !visited.has(newestNext),
              );
              if (hasUsableNewestNext) {
                const rootEntries = extractVirtualEntries(catalogId, fetched.feed, fetched.baseURL);
                if (rootEntries.length === 0) {
                  active = newest;
                  activeEntries = candidateEntries;
                }
              }
            }
          }
        }
      } catch (err) {
        if (signal?.aborted) throw err;
        // Fall back to the usable root feed when the optional newest-feed request fails.
      }
    }
  }

  const nextHref = getNextPageUrl(active.feed);
  const resolvedNext = nextHref ? resolveSafeHttpURL(nextHref, active.baseURL) : null;
  const nextPageUrl =
    resolvedNext && resolvedNext !== active.baseURL && !visited.has(resolvedNext)
      ? resolvedNext
      : undefined;
  const entries = activeEntries ?? extractVirtualEntries(catalogId, active.feed, active.baseURL);

  return {
    feedUrl: active.baseURL,
    nextPageUrl,
    visitedUrls: Array.from(visited),
    entries,
    fetchedAt: Date.now(),
  };
};

/** Load cached virtual feed metadata and entries for a catalog from opds.db. */
export const loadOPDSVirtualFeed = async (
  appService: AppService,
  catalogId: string,
): Promise<OPDSVirtualFeedCache | null> => {
  if (!catalogId) return null;

  return withOPDSDb(appService, async (db) => {
    const feeds = await db.select<{
      catalog_id: string;
      feed_url: string;
      next_page_url: string | null;
      fetched_at: number;
    }>(
      `
        SELECT catalog_id, feed_url, next_page_url, fetched_at
        FROM opds_virtual_feeds
        WHERE catalog_id = ?
      `,
      [catalogId],
    );
    const feedRow = feeds[0];
    if (!feedRow) return null;

    const entryRows = await db.select<{
      catalog_id: string;
      entry_id: string;
      position: number;
      title: string;
      author: string;
      acquisition_url: string;
      mime_type: string;
      cover_url: string | null;
      updated: string | null;
      metadata_json: string | null;
    }>(
      `
        SELECT catalog_id, entry_id, position, title, author, acquisition_url, mime_type, cover_url, updated, metadata_json
        FROM opds_virtual_entries
        WHERE catalog_id = ?
        ORDER BY position ASC
      `,
      [catalogId],
    );

    const entries: OPDSVirtualEntry[] = entryRows.map((row) => {
      let metadata: OPDSBookMetadata | undefined;
      if (row.metadata_json) {
        try {
          const parsed: unknown = JSON.parse(row.metadata_json);
          if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
            metadata = parsed as OPDSBookMetadata;
          }
        } catch {
          metadata = undefined;
        }
      }
      return {
        catalogId: row.catalog_id,
        entryId: row.entry_id,
        position: row.position,
        title: row.title,
        author: row.author,
        acquisitionUrl: row.acquisition_url,
        mimeType: row.mime_type,
        coverUrl: row.cover_url ?? undefined,
        updated: row.updated ?? undefined,
        metadata,
      };
    });

    return {
      catalogId: feedRow.catalog_id,
      feedUrl: feedRow.feed_url,
      nextPageUrl: feedRow.next_page_url ?? undefined,
      fetchedAt: feedRow.fetched_at,
      entries,
    };
  });
};

/**
 * Persist a virtual feed page to opds.db inside a transaction.
 * When `append` is false (default), replaces all cached entries for the catalog.
 * When `append` is true (pagination), updates `next_page_url` while preserving
 * root `feed_url` and original `fetched_at` (aborting if the catalog was cleared)
 * and appends only newly inserted entries with contiguous `position` values up to
 * `MAX_VIRTUAL_ENTRIES_PER_CATALOG`.
 */
export const saveOPDSVirtualFeed = async (
  appService: AppService,
  catalogId: string,
  page: OPDSVirtualFeedPage,
  options?: { append?: boolean },
): Promise<void> => {
  if (!catalogId) return;
  const append = options?.append === true;

  await withOPDSDb(appService, async (db) => {
    await withTransaction(db, async () => {
      if (append) {
        const updateRes = await db.execute(
          `
            UPDATE opds_virtual_feeds
            SET next_page_url = ?
            WHERE catalog_id = ?
          `,
          [page.nextPageUrl ?? null, catalogId],
        );
        // If the catalog's feed row was cleared while this page was in flight,
        // abort without resurrecting stale entries.
        if (updateRes.rowsAffected === 0) {
          return;
        }

        const statsRows = await db.select<{ max_pos: number | null; entry_count?: number }>(
          `SELECT MAX(position) AS max_pos, COUNT(*) AS entry_count FROM opds_virtual_entries WHERE catalog_id = ?`,
          [catalogId],
        );
        let nextPosition = statsRows[0]?.max_pos != null ? statsRows[0].max_pos + 1 : 0;
        let currentCount = statsRows[0]?.entry_count ?? nextPosition;

        for (const entry of page.entries) {
          if (currentCount >= MAX_VIRTUAL_ENTRIES_PER_CATALOG) break;
          const metadataJson = entry.metadata ? JSON.stringify(entry.metadata) : null;
          const insertRes = await db.execute(
            `
              INSERT OR IGNORE INTO opds_virtual_entries (
                catalog_id, entry_id, position, title, author,
                acquisition_url, mime_type, cover_url, updated, metadata_json
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `,
            [
              catalogId,
              entry.entryId,
              nextPosition,
              entry.title,
              entry.author,
              entry.acquisitionUrl,
              entry.mimeType,
              entry.coverUrl ?? null,
              entry.updated ?? null,
              metadataJson,
            ],
          );
          if (insertRes.rowsAffected > 0) {
            nextPosition++;
            currentCount++;
          }
        }
        if (currentCount >= MAX_VIRTUAL_ENTRIES_PER_CATALOG && page.nextPageUrl) {
          await db.execute(
            `
              UPDATE opds_virtual_feeds
              SET next_page_url = NULL
              WHERE catalog_id = ?
            `,
            [catalogId],
          );
        }
        return;
      }

      const cappedEntries = page.entries.slice(0, MAX_VIRTUAL_ENTRIES_PER_CATALOG);
      await db.execute(`DELETE FROM opds_virtual_entries WHERE catalog_id = ?`, [catalogId]);
      await db.execute(
        `
          INSERT INTO opds_virtual_feeds (catalog_id, feed_url, next_page_url, fetched_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(catalog_id)
          DO UPDATE SET
            feed_url = excluded.feed_url,
            next_page_url = excluded.next_page_url,
            fetched_at = excluded.fetched_at
        `,
        [
          catalogId,
          page.feedUrl,
          cappedEntries.length >= MAX_VIRTUAL_ENTRIES_PER_CATALOG
            ? null
            : (page.nextPageUrl ?? null),
          page.fetchedAt,
        ],
      );

      for (let i = 0; i < cappedEntries.length; i++) {
        const entry = cappedEntries[i]!;
        const metadataJson = entry.metadata ? JSON.stringify(entry.metadata) : null;
        await db.execute(
          `
            INSERT INTO opds_virtual_entries (
              catalog_id, entry_id, position, title, author,
              acquisition_url, mime_type, cover_url, updated, metadata_json
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(catalog_id, entry_id)
            DO UPDATE SET
              position = excluded.position,
              title = excluded.title,
              author = excluded.author,
              acquisition_url = excluded.acquisition_url,
              mime_type = excluded.mime_type,
              cover_url = excluded.cover_url,
              updated = excluded.updated,
              metadata_json = excluded.metadata_json
          `,
          [
            catalogId,
            entry.entryId,
            i,
            entry.title,
            entry.author,
            entry.acquisitionUrl,
            entry.mimeType,
            entry.coverUrl ?? null,
            entry.updated ?? null,
            metadataJson,
          ],
        );
      }
    });
  });
};

/** Remove cached virtual feed rows for a catalog (keeps opds_entry_mappings intact). */
export const clearOPDSVirtualFeed = async (
  appService: AppService,
  catalogId: string,
): Promise<void> => {
  if (!catalogId) return;

  await withOPDSDb(appService, async (db) => {
    await withTransaction(db, async () => {
      await db.execute(`DELETE FROM opds_virtual_entries WHERE catalog_id = ?`, [catalogId]);
      await db.execute(`DELETE FROM opds_virtual_feeds WHERE catalog_id = ?`, [catalogId]);
    });
  });
};

/**
 * Prune cached virtual feed rows for any catalog not in `activeCatalogIds`
 * (e.g., catalogs removed or unpinned on another synced device).
 */
export const pruneOPDSVirtualFeeds = async (
  appService: AppService,
  activeCatalogIds: string[],
): Promise<void> => {
  const uniqueIds = Array.from(new Set(activeCatalogIds.filter(Boolean)));

  await withOPDSDb(appService, async (db) => {
    await withTransaction(db, async () => {
      if (uniqueIds.length === 0) {
        await db.execute(`DELETE FROM opds_virtual_entries`);
        await db.execute(`DELETE FROM opds_virtual_feeds`);
        return;
      }
      const placeholders = uniqueIds.map(() => '?').join(', ');
      await db.execute(
        `DELETE FROM opds_virtual_entries WHERE catalog_id NOT IN (${placeholders})`,
        uniqueIds,
      );
      await db.execute(
        `DELETE FROM opds_virtual_feeds WHERE catalog_id NOT IN (${placeholders})`,
        uniqueIds,
      );
    });
  });
};
