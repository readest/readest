import { md5 } from 'js-md5';
import type { Book } from '@/types/book';
import type { OPDSCatalog, OPDSPublication } from '@/types/opds';

export interface OpdsArchiveSource {
  catalogId: string;
  publicationId: string;
  feedPath: string | null;
  acquisitionId: string;
  acquisitionIndex: number;
  searchParam?: string;
}

export const OPDS_ARCHIVE_LIBRARY_OWNER_KEY = 'readest-opds-archive-library-owner';

const hashPattern = /^oa([0-9a-f]{32})[0-9a-f]{32}$/;
const localOwner = 'opds-archive-local';
export const opdsArchiveOwnerScope = (owner: string | null): string =>
  md5(owner === null ? localOwner : `opds-archive-owner:${owner}`);

export const readOpdsArchiveOwner = (): string | null => {
  try {
    const value: unknown = JSON.parse(localStorage.getItem('user') ?? 'null');
    const id = (value as { id?: unknown } | null)?.id;
    return typeof id === 'string' && id ? id : null;
  } catch {
    return null;
  }
};

export const getOpdsArchiveBookHash = (owner: string | null, source: OpdsArchiveSource): string => {
  const identity = md5(JSON.stringify([source.catalogId, source.publicationId]));
  return `oa${opdsArchiveOwnerScope(owner)}${identity}`;
};

export const isOpdsArchiveHash = (hash: string): boolean => hashPattern.test(hash);

export const canAccessOpdsArchiveHash = (hash: string, scope: string): boolean => {
  const owner = hashPattern.exec(hash)?.[1];
  return owner === undefined || owner === scope;
};

export const getActiveOpdsArchiveScope = (): string =>
  opdsArchiveOwnerScope(readOpdsArchiveOwner());

const fingerprint = /^[0-9a-f]{32}$/;

const paginationParams = new Set([
  'page',
  'pageNumber',
  'pageSize',
  'offset',
  'limit',
  'size',
  'perPage',
]);
const searchParams = new Set(['q', 'query', 'search', 'searchTerms']);

const isFeedPath = (value: unknown): value is string | null => {
  if (value === null) return true;
  if (typeof value !== 'string' || !/^\/(?![\/])[^#]*$/.test(value) || value.includes('\\')) {
    return false;
  }
  const query = value.split('?').slice(1).join('?');
  return [...new URLSearchParams(query)].every(
    ([key, value]) =>
      (key === 'opds' && value === '') || (paginationParams.has(key) && /^[0-9]{1,8}$/.test(value)),
  );
};

export const getOpdsArchiveAcquisitionId = (href: string, format: string): string => {
  const url = new URL(href);
  return md5(JSON.stringify([url.origin, url.pathname, format]));
};

export const getOpdsArchivePublicationId = (
  publication: OPDSPublication,
  acquisitionId: string,
): string => md5(publication.metadata.id || publication.metadata.identifier || acquisitionId);

export const getOpdsArchiveFeedPath = (
  catalog: OPDSCatalog,
  feedURL: string,
): string | null | undefined => {
  try {
    const root = new URL(catalog.url);
    const feed = new URL(feedURL);
    if (feed.origin !== root.origin || feed.username || feed.password) return undefined;
    if (feed.pathname === root.pathname && feed.search === root.search) return null;
    const locator = feed.pathname + feed.search;
    return isFeedPath(locator) ? locator : undefined;
  } catch {
    return undefined;
  }
};

export const getOpdsArchiveSearchReference = (
  catalog: OPDSCatalog,
  feedURL: string,
): { feedPath: string; searchParam: string } | undefined => {
  try {
    const feed = new URL(feedURL);
    const keys = [...feed.searchParams.keys()].filter((key) => searchParams.has(key));
    if (keys.length !== 1) return undefined;
    const searchParam = keys[0]!;
    feed.searchParams.delete(searchParam);
    if (getOpdsArchiveFeedPath(catalog, feed.href) === undefined) return undefined;
    return {
      feedPath: feed.pathname + (feed.searchParams.has('opds') ? '?opds' : ''),
      searchParam,
    };
  } catch {
    return undefined;
  }
};

export const parseOpdsArchiveSource = (value: unknown): OpdsArchiveSource | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const { catalogId, publicationId, feedPath, acquisitionId, acquisitionIndex, searchParam } =
    value as Partial<OpdsArchiveSource>;
  if (
    typeof catalogId !== 'string' ||
    !fingerprint.test(catalogId) ||
    typeof publicationId !== 'string' ||
    !fingerprint.test(publicationId) ||
    !isFeedPath(feedPath) ||
    typeof acquisitionId !== 'string' ||
    !fingerprint.test(acquisitionId) ||
    typeof acquisitionIndex !== 'number' ||
    !Number.isSafeInteger(acquisitionIndex) ||
    acquisitionIndex < 0 ||
    (searchParam !== undefined && (!searchParams.has(searchParam) || feedPath === null))
  ) {
    return undefined;
  }
  return {
    catalogId,
    publicationId,
    feedPath,
    acquisitionId,
    acquisitionIndex,
    ...(searchParam ? { searchParam } : {}),
  };
};

export const getOpdsArchiveSource = (book: Book): OpdsArchiveSource | undefined =>
  isOpdsArchiveHash(book.hash) && book.format === 'CBZ'
    ? parseOpdsArchiveSource(book.metadata?.opdsArchiveSource)
    : undefined;
