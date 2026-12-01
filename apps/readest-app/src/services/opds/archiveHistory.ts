import { md5 } from 'js-md5';
import { getFeed, getPublication } from 'foliate-js/opds.js';
import { fetchWithAuth } from '@/app/opds/utils/opdsReq';
import { looksLikeXMLContent, parseOPDSXML, resolveURL } from '@/app/opds/utils/opdsUtils';
import { isWebAppPlatform } from '@/services/environment';
import { SyncClient } from '@/libs/sync';
import { isReadestCloudEnabled } from '@/services/sync/cloudSyncProvider';
import { isSyncCategoryEnabled } from '@/services/sync/syncCategories';
import { computeOpdsCatalogContentId } from '@/services/sync/adapters/opdsCatalog';
import { useSettingsStore } from '@/store/settingsStore';
import type { Book } from '@/types/book';
import { REL, type OPDSCatalog, type OPDSFeed, type OPDSPublication } from '@/types/opds';
import { allowsSelfSignedCertAt } from '@/utils/tls';
import {
  canAccessOpdsArchiveHash,
  getOpdsArchiveSource,
  parseOpdsArchiveSource,
  type OpdsArchiveSource,
} from './archiveSource';
import { canStreamOpdsArchive } from './archiveStream';
import { getFormatName } from './formats';

const catalogKey = (catalog: OPDSCatalog) =>
  catalog.contentId ?? computeOpdsCatalogContentId(catalog.url);

const acquisitionKey = (url: URL) => md5(url.origin + url.pathname);

const publicationKey = (publication: OPDSPublication, acquisition: URL) => {
  const id = publication.metadata?.id || publication.metadata?.identifier;
  return id ? md5(id) : acquisition.search ? undefined : acquisitionKey(acquisition);
};

const findArchive = (source: OpdsArchiveSource, publications: OPDSPublication[], base: string) => {
  const matches = new Set<string>();
  for (const publication of publications) {
    for (const link of publication.links ?? []) {
      const rel = Array.isArray(link.rel) ? link.rel : (link.rel ?? '').split(/\s+/);
      if (
        !link.href ||
        link.properties?.indirectAcquisition?.length ||
        !rel.some((r) => r === REL.ACQ || r === REL.ACQ + '/open-access') ||
        !['zip', 'cbz'].includes(getFormatName(link))
      )
        continue;
      try {
        const url = new URL(resolveURL(link.href, base));
        if (
          !url.username &&
          !url.password &&
          canStreamOpdsArchive(url.href) &&
          publicationKey(publication, url) === source.publicationId &&
          acquisitionKey(url) === source.acquisitionId
        )
          matches.add(url.href);
      } catch {}
    }
  }
  return matches.size === 1 ? matches.values().next().value : undefined;
};

export const createOpdsArchiveSource = (
  catalog: OPDSCatalog,
  publication: OPDSPublication,
  href: string,
  feedURL: string,
  baseURL: string,
): OpdsArchiveSource | undefined => {
  try {
    const root = new URL(catalog.url);
    const feed = new URL(feedURL);
    const url = new URL(href);
    if (
      feed.origin !== root.origin ||
      feed.pathname !== root.pathname ||
      feed.username ||
      feed.password
    )
      return undefined;
    const source = parseOpdsArchiveSource({
      catalogId: catalogKey(catalog),
      publicationId: publicationKey(publication, url),
      acquisitionId: acquisitionKey(url),
      feedPath: feed.search === root.search ? null : '?' + feed.searchParams.toString(),
    });
    return source && findArchive(source, [publication], baseURL) === url.href ? source : undefined;
  } catch {
    return undefined;
  }
};

export const findOpdsArchiveCatalog = (book: Book): OPDSCatalog | undefined => {
  const source = getOpdsArchiveSource(book);
  if (!source || !canAccessOpdsArchiveHash(book.hash)) return undefined;
  return useSettingsStore
    .getState()
    .settings.opdsCatalogs?.find(
      (candidate) => !candidate.disabled && catalogKey(candidate) === source.catalogId,
    );
};

const parsePublications = (text: string): OPDSPublication[] => {
  let feed: OPDSFeed & Partial<OPDSPublication>;
  if (looksLikeXMLContent(text)) {
    const { documentElement } = parseOPDSXML(text);
    if (documentElement.localName === 'entry')
      return [getPublication(documentElement) as OPDSPublication];
    feed = getFeed(documentElement.ownerDocument) as typeof feed;
  } else {
    feed = JSON.parse(text);
    if (feed.metadata && feed.links && !feed.publications && !feed.groups) {
      return [feed as OPDSPublication];
    }
  }
  return [
    ...(feed.publications ?? []),
    ...(feed.groups ?? []).flatMap((group) => group.publications ?? []),
  ];
};

export const resolveOpdsArchiveSource = async (
  book: Book,
  signal?: AbortSignal,
): Promise<{ url: string; catalog: OPDSCatalog } | undefined> => {
  const source = getOpdsArchiveSource(book);
  const catalog = findOpdsArchiveCatalog(book);
  if (!source || !catalog) return undefined;
  const root = new URL(catalog.url);
  const feed = new URL(source.feedPath ?? catalog.url, root);
  if (feed.origin !== root.origin || feed.pathname !== root.pathname) return undefined;
  const feedURL = feed.href;
  const response = await fetchWithAuth(
    feedURL,
    catalog.username,
    catalog.password,
    isWebAppPlatform(),
    { signal },
    catalog.customHeaders,
    allowsSelfSignedCertAt(catalog, feedURL),
  );
  if (!response.ok || !canAccessOpdsArchiveHash(book.hash)) return undefined;
  const url = findArchive(
    source,
    parsePublications(await response.text()),
    response.url || feedURL,
  );
  return url && canAccessOpdsArchiveHash(book.hash) ? { url, catalog } : undefined;
};

export const publishOpdsArchiveHistory = async (book: Book): Promise<void> => {
  if (
    getOpdsArchiveSource(book) &&
    canAccessOpdsArchiveHash(book.hash) &&
    isReadestCloudEnabled(useSettingsStore.getState().settings) &&
    isSyncCategoryEnabled('book')
  ) {
    await new SyncClient().pushChanges({ books: [book] });
  }
};
