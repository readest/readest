import type { Book } from '@/types/book';
import type { OPDSCatalog } from '@/types/opds';
import { getOPDSCatalogKey, isVirtualOPDSBook } from '@/services/opds/virtualBook';
import { toVirtualBook, type OPDSVirtualFeedCache } from '@/services/opds/virtualFeed';

export const dedupeOPDSPinnedCatalogs = (catalogs: OPDSCatalog[]): OPDSCatalog[] => {
  const seen = new Set<string>();
  return catalogs.filter((catalog) => {
    const key = getOPDSCatalogKey(catalog);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

export interface BuildOPDSVirtualBooksParams {
  pinnedCatalogs: OPDSCatalog[];
  feedsByCatalog: Record<string, OPDSVirtualFeedCache>;
  entryMappings: Record<string, Record<string, string>>;
  sourceMappings: Record<string, Record<string, string>>;
  visibleBooks: Book[];
  untitledFallback?: string;
}

/**
 * Build deduplicated virtual Book projections per pinned OPDS catalog.
 * Any entry already imported locally (via opds_entry_mappings, opds_source_mappings,
 * or book.opdsSource) is omitted so the downloaded copy appears once in the user's library.
 */
export const buildOPDSVirtualBooksByCatalog = ({
  pinnedCatalogs,
  feedsByCatalog,
  entryMappings,
  sourceMappings,
  visibleBooks,
  untitledFallback = 'Untitled',
}: BuildOPDSVirtualBooksParams): Map<string, Book[]> => {
  if (pinnedCatalogs.length === 0) return new Map<string, Book[]>();

  const visibleHashes = new Set(visibleBooks.map((b) => b.hash));
  const localOpdsKeys = new Set<string>();
  for (const b of visibleBooks) {
    if (b.opdsSource && !b.opdsSource.virtual) {
      localOpdsKeys.add(`${b.opdsSource.catalogId}\0${b.opdsSource.entryId}`);
    }
  }

  const result = new Map<string, Book[]>();
  for (const catalog of pinnedCatalogs) {
    const catalogKey = getOPDSCatalogKey(catalog);
    const feed = feedsByCatalog[catalogKey];
    if (!feed) {
      result.set(catalogKey, []);
      continue;
    }

    const catalogEntryMap = entryMappings[catalogKey];
    const legacyEntryMap = catalog.id !== catalogKey ? entryMappings[catalog.id] : undefined;
    const catalogSourceMap = sourceMappings[catalogKey];
    const legacySourceMap = catalog.id !== catalogKey ? sourceMappings[catalog.id] : undefined;

    const items: Book[] = [];
    for (const entry of feed.entries) {
      const mappedHash = catalogEntryMap?.[entry.entryId] ?? legacyEntryMap?.[entry.entryId];
      if (mappedHash && visibleHashes.has(mappedHash)) continue;

      const mappedSourceHash =
        catalogSourceMap?.[entry.acquisitionUrl] ?? legacySourceMap?.[entry.acquisitionUrl];
      if (mappedSourceHash && visibleHashes.has(mappedSourceHash)) continue;

      if (
        localOpdsKeys.has(`${catalogKey}\0${entry.entryId}`) ||
        (catalog.id !== catalogKey && localOpdsKeys.has(`${catalog.id}\0${entry.entryId}`))
      ) {
        continue;
      }

      items.push(toVirtualBook(entry, catalog.name, undefined, untitledFallback));
    }
    result.set(catalogKey, items);
  }
  return result;
};

export const shouldShowLibraryEmptyState = (
  visibleBooksCount: number,
  pinnedCatalogsCount: number,
): boolean => visibleBooksCount === 0 && pinnedCatalogsCount === 0;

export const filterSelectableBookHashes = (books: Book[]): string[] =>
  books.filter((book) => !isVirtualOPDSBook(book)).map((book) => book.hash);
