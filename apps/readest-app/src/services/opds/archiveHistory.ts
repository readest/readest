import { getFeed, getPublication } from 'foliate-js/opds.js';
import { looksLikeXMLContent, parseOPDSXML, resolveURL } from '@/app/opds/utils/opdsUtils';
import { SyncClient } from '@/libs/sync';
import { isSyncCategoryEnabled } from '@/services/sync/syncCategories';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { Book } from '@/types/book';
import type { OPDSCatalog, OPDSFeed, OPDSPublication } from '@/types/opds';
import type { AppService } from '@/types/system';
import { getCoverFilename } from '@/utils/book';
import {
  isReadestCloudEnabled,
  isReadestCloudStorageActive,
} from '@/services/sync/cloudSyncProvider';
import { computeOpdsCatalogContentId } from '@/services/sync/adapters/opdsCatalog';
import {
  canAccessOpdsArchiveHash,
  getActiveOpdsArchiveScope,
  getOpdsArchiveSource,
  getOpdsArchiveAcquisitionId,
  getOpdsArchivePublicationId,
  getOpdsArchiveFeedPath,
  getOpdsArchiveSearchReference,
  parseOpdsArchiveSource,
  readOpdsArchiveOwner,
} from './archiveSource';
import { openOPDSArchive, type OPDSArchivePreview } from './archivePreview';
import { createOPDSArchiveTransport } from './archiveTransport';
import { getFormatName, isOpdsArchiveAcquisition } from './formats';
import { MAX_PAGES_PER_FEED } from './types';
import type { OpdsArchiveSource } from './archiveSource';

export const opdsArchiveCatalogId = (catalog: OPDSCatalog): string =>
  catalog.contentId ?? computeOpdsCatalogContentId(catalog.url);

export const createOpdsArchiveSource = (
  catalog: OPDSCatalog,
  publication: OPDSPublication,
  href: string,
  feedURL: string,
  baseURL: string,
) => {
  const identified = publication.metadata.id || publication.metadata.identifier;
  if (!identified && new URL(href).search) return undefined;
  const acquisitionIndex = publication.links.findIndex(
    (link) => isOpdsArchiveAcquisition(link) && resolveURL(link.href, baseURL) === href,
  );
  const link = publication.links[acquisitionIndex];
  if (!link) return undefined;
  const acquisitionId = getOpdsArchiveAcquisitionId(href, getFormatName(link));
  const feedPath = getOpdsArchiveFeedPath(catalog, feedURL);
  const search =
    feedPath === undefined && publication.metadata.title
      ? getOpdsArchiveSearchReference(catalog, feedURL)
      : undefined;
  const source = parseOpdsArchiveSource({
    catalogId: opdsArchiveCatalogId(catalog),
    publicationId: getOpdsArchivePublicationId(publication, acquisitionId),
    feedPath,
    ...search,
    acquisitionId,
    acquisitionIndex,
  });
  if (
    !source ||
    findArchiveAcquisition(source, [publication], baseURL)?.href !== new URL(href).href
  ) {
    return undefined;
  }
  return source;
};

export const findOpdsArchiveCatalog = (book: Book): OPDSCatalog | undefined => {
  const source = getOpdsArchiveSource(book);
  if (!source || !canAccessOpdsArchiveHash(book.hash, getActiveOpdsArchiveScope()))
    return undefined;
  return useSettingsStore
    .getState()
    .settings.opdsCatalogs?.find(
      (candidate) => opdsArchiveCatalogId(candidate) === source.catalogId && !candidate.disabled,
    );
};

export const resolveOpdsArchiveSource = async (
  book: Book,
  signal?: AbortSignal,
): Promise<{ url: string; catalog: OPDSCatalog } | undefined> => {
  const source = getOpdsArchiveSource(book);
  const catalog = findOpdsArchiveCatalog(book);
  if (!source || !catalog) return undefined;
  const root = new URL(catalog.url);
  const initialPage = source.feedPath === null ? root : new URL(source.feedPath, root);
  const searchTitle = book.sourceTitle || book.title;
  if (source.searchParam) initialPage.searchParams.set(source.searchParam, searchTitle);
  const feedURL = initialPage.href;
  const pending = [feedURL];
  const visited = new Set(pending);

  for (let page = 0; page < pending.length && page < MAX_PAGES_PER_FEED; page++) {
    const pageURL = pending[page]!;
    const transport = createOPDSArchiveTransport(pageURL, catalog);
    const response = await transport(pageURL, { signal });
    if (!response.ok) continue;
    const responseURL = response.url || pageURL;
    const { publications, links } = parseArchivePage(await response.text());
    const url = findArchiveAcquisition(source, publications, responseURL);
    if (url) {
      return {
        url: url.href,
        catalog:
          url.origin === root.origin
            ? catalog
            : { id: catalog.id, name: catalog.name, url: catalog.url },
      };
    }

    for (const relation of ['next', 'previous']) {
      const href = links.find((link) =>
        (Array.isArray(link.rel) ? link.rel : [link.rel]).includes(relation),
      )?.href;
      if (!href) continue;
      const link = new URL(resolveURL(href, responseURL), responseURL);
      if (source.searchParam) {
        const term = link.searchParams.get(source.searchParam);
        if (term !== null && term !== searchTitle) continue;
        link.searchParams.delete(source.searchParam);
      }
      const path = getOpdsArchiveFeedPath(catalog, link.href);
      if (path === undefined) continue;
      const nearby = path === null ? new URL(catalog.url) : new URL(path, root);
      if (source.searchParam) nearby.searchParams.set(source.searchParam, searchTitle);
      const nearbyURL = nearby.href;
      if (!visited.has(nearbyURL)) {
        pending.push(nearbyURL);
        visited.add(nearbyURL);
      }
    }
  }
  return undefined;
};

const findArchiveAcquisition = (
  source: OpdsArchiveSource,
  publications: OPDSPublication[],
  responseURL: string,
): URL | undefined => {
  const matches = new Map<string, URL>();
  for (const publication of publications) {
    if (getOpdsArchivePublicationId(publication, source.acquisitionId) !== source.publicationId) {
      continue;
    }
    const links = publication.links ?? [];
    for (const link of [links[source.acquisitionIndex], ...links]) {
      if (!isOpdsArchiveAcquisition(link)) continue;
      const href = resolveURL(link.href, responseURL);
      const url = new URL(href, responseURL);
      if (
        !['https:', 'http:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        getOpdsArchiveAcquisitionId(url.href, getFormatName(link)) !== source.acquisitionId
      ) {
        continue;
      }
      matches.set(url.href, url);
    }
  }
  return matches.size === 1 ? matches.values().next().value : undefined;
};

const parseArchivePage = (
  text: string,
): { publications: OPDSPublication[]; links: OPDSFeed['links'] } => {
  let feed: OPDSFeed;
  if (looksLikeXMLContent(text)) {
    const doc = parseOPDSXML(text);
    if (doc.documentElement.localName === 'entry') {
      return { publications: [getPublication(doc.documentElement) as OPDSPublication], links: [] };
    }
    feed = getFeed(doc) as OPDSFeed;
  } else {
    feed = JSON.parse(text);
    const metadata = feed.metadata as
      | Pick<OPDSPublication['metadata'], 'id' | 'identifier'>
      | undefined;
    if (
      !feed.publications &&
      !feed.groups &&
      feed.links &&
      (metadata?.id || metadata?.identifier)
    ) {
      return { publications: [feed as OPDSPublication], links: [] };
    }
  }
  return {
    publications: [
      ...(feed.publications ?? []),
      ...(feed.groups ?? []).flatMap(({ publications }) => publications ?? []),
    ],
    links: feed.links ?? [],
  };
};

export const reopenOpdsArchive = async (book: Book) => {
  const resolved = await resolveOpdsArchiveSource(book);
  if (!resolved) throw new Error('The OPDS catalog for this book is unavailable');
  const { url, catalog } = resolved;
  return openOPDSArchive(url, createOPDSArchiveTransport(url, catalog));
};

export const persistOpdsArchive = async (appService: AppService, preview: OPDSArchivePreview) => {
  const { book } = preview;
  if (!getOpdsArchiveSource(book)) return;
  const scope = getActiveOpdsArchiveScope();
  if (!canAccessOpdsArchiveHash(book.hash, scope)) return;

  const { library, setLibrary } = useLibraryStore.getState();
  await appService.createDir(book.hash, 'Books', true);
  if (scope !== getActiveOpdsArchiveScope()) return;

  const latest = useLibraryStore.getState().library;
  const next = latest.some(({ hash }) => hash === book.hash)
    ? latest.map((existing) => (existing.hash === book.hash ? book : existing))
    : [...latest, book];
  if (library !== latest && latest.some(({ hash, deletedAt }) => hash === book.hash && deletedAt))
    return;
  setLibrary(next);
  await appService.saveLibraryBooks(next);

  void publishOpdsArchive(book, scope).catch(console.warn);
  void saveOpdsArchiveCover(appService, preview, scope).catch(console.warn);
};

const canPublishOpdsArchive = (scope: string): boolean =>
  scope === getActiveOpdsArchiveScope() &&
  !!readOpdsArchiveOwner() &&
  isReadestCloudEnabled(useSettingsStore.getState().settings) &&
  isSyncCategoryEnabled('book');

const publishOpdsArchive = async (book: Book, scope: string) => {
  if (!canPublishOpdsArchive(scope)) return;
  const { coverImageUrl: _cover, filePath: _file, altFilePaths: _paths, url: _url, ...row } = book;
  // Keep the local row eligible for the next library push if this request fails offline.
  await new SyncClient().pushChanges({ books: [row] });
};

const saveOpdsArchiveCover = async (
  appService: AppService,
  { book, doc }: OPDSArchivePreview,
  scope: string,
) => {
  const path = getCoverFilename(book);
  if (!(await appService.exists(path, 'Books'))) {
    const cover = await doc.getCover();
    if (!cover || scope !== getActiveOpdsArchiveScope()) return;
    await appService.writeFile(path, 'Books', await cover.arrayBuffer());
  }
  book.coverImageUrl = await appService.generateCoverImageUrl(book);
  if (
    canPublishOpdsArchive(scope) &&
    isReadestCloudStorageActive(useSettingsStore.getState().settings) &&
    !book.coverHash
  ) {
    await appService.uploadBookCover(book);
    book.coverHash = await appService.computeCoverHash(book);
    book.coverUpdatedAt = Date.now();
    void publishOpdsArchive(book, scope).catch(console.warn);
  }
  const current = useLibraryStore.getState().library;
  if (scope === getActiveOpdsArchiveScope() && current.includes(book)) {
    useLibraryStore.getState().setLibrary([...current]);
    await appService.saveLibraryBooks(current);
  }
};
