import type { BookFormat } from '@/types/book';
import type { BookshelfOPDSList } from '@/types/bookshelf';
import type { OPDSCatalog, OPDSFeed } from '@/types/opds';
import {
  formatContributorName,
  MIME,
  parseMediaType,
  resolveURL,
} from '@/app/opds/utils/opdsUtils';
import { getOPDSCoverHref } from './cover';
import {
  fetchFeed,
  getAcquisitionLink,
  getEntryId,
  getSubsectionURLs,
  toPendingItem,
} from './feedChecker';
import { getFormatExt } from './formats';
import { getOPDSLocalizedText, personNames } from './metadata';
import type { PendingItem } from './types';

/** A book of a catalog list on the bookshelf (#8688). The library doesn't have it. */
export interface OPDSShelfEntry {
  id: string;
  title: string;
  author: string;
  format?: BookFormat;
  coverUrl?: string;
  updated?: string;
  /** The catalog page that lists it. */
  pageUrl: string;
  /** Unset when it has no file to download right away, such as a book on sale. */
  item?: PendingItem;
}

// "View All" opens the whole list. Some catalogs list every book on one page.
const MAX_ENTRIES = 100;
const MAX_LINKS = 25;
const LINKS_AT_ONCE = 5;
const TIMEOUT_MS = 60_000;

const readEntries = (page: { feed: OPDSFeed; baseURL: string }, pageUrl: string) => {
  const { feed, baseURL } = page;
  const entries = new Map<string, OPDSShelfEntry>();
  for (const { publications = [] } of [feed, ...(feed.groups ?? [])]) {
    for (const pub of publications) {
      const id = getEntryId(pub, baseURL);
      if (!id || entries.has(id)) continue;
      const cover = getOPDSCoverHref(pub);
      const file = getAcquisitionLink(pub);
      entries.set(id, {
        id,
        title: getOPDSLocalizedText(pub.metadata.title) ?? '',
        author: personNames(pub.metadata.author).map(formatContributorName).join(', '),
        format: file && (getFormatExt(file).toUpperCase() as BookFormat),
        coverUrl: cover && resolveURL(cover, baseURL),
        updated: pub.metadata.updated ?? pub.metadata.modified,
        pageUrl,
        // A web page is for the reader to open: the catalog browser does that.
        item:
          parseMediaType(file?.type)?.mediaType === MIME.HTML
            ? undefined
            : toPendingItem(pub, baseURL),
      });
    }
  }
  return [...entries.values()];
};

const readList = async (
  list: BookshelfOPDSList,
  saved: OPDSCatalog | undefined,
  known: OPDSShelfEntry[],
  signal: AbortSignal,
): Promise<OPDSShelfEntry[]> => {
  const catalog = saved ?? { id: '', name: list.catalogName, url: list.url };
  // With a signal, the login stays on the catalog's own site: no one chose these requests.
  const page = await fetchFeed(list.url, catalog, signal);
  if (!page) throw new Error(`Failed to read ${list.url}`);
  const entries = readEntries(page, list.url);
  if (entries.length) return entries.slice(0, MAX_ENTRIES);

  // Project Gutenberg lists only links, each to a page with the editions of one book.
  let failed = false;
  const readLinkedBook = async (url: string) => {
    const before = known.find((entry) => entry.pageUrl === url);
    // Kept without its file by a version that couldn't download it from here.
    if (before?.item) return before;
    const linked = await fetchFeed(url, catalog, signal).catch(() => null);
    if (!linked) {
      failed = true;
      return before;
    }
    const editions = readEntries(linked, url);
    // The edition with images comes last there.
    const edition = editions.at(-1);
    return editions.every(({ title }) => title === edition?.title) ? edition : undefined;
  };
  const urls = getSubsectionURLs(page.feed, page.baseURL).slice(0, MAX_LINKS);
  for (let i = 0; i < urls.length; i += LINKS_AT_ONCE) {
    const books = await Promise.all(urls.slice(i, i + LINKS_AT_ONCE).map(readLinkedBook));
    entries.push(...books.filter((book) => !!book));
  }
  if (failed && !entries.length) throw new Error(`Failed to read the books of ${list.url}`);
  return entries;
};

/** The books of a catalog list, in its order. Throws when the list can't be read. */
export const fetchShelfEntries = async (
  list: BookshelfOPDSList,
  saved: OPDSCatalog | undefined,
  known: OPDSShelfEntry[] = [],
): Promise<OPDSShelfEntry[]> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await readList(list, saved, known, controller.signal);
  } finally {
    clearTimeout(timer);
  }
};
