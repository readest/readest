import { md5 } from 'js-md5';
import type { Book } from '@/types/book';

export interface OpdsArchiveSource {
  catalogId: string;
  publicationId: string;
  acquisitionId: string;
  // A query on the locally configured catalog URL, or null for the root.
  feedPath: string | null;
}

const OPDS_ARCHIVE_SCHEME = 'opdsarchive://';
export const isOpdsArchiveUrl = (url: string) => url.startsWith(OPDS_ARCHIVE_SCHEME);
export { OPDS_ARCHIVE_SCHEME };

export const OPDS_LIBRARY_CURSOR_OWNER = 'readest-opds-library-cursor-owner';

const fingerprint = /^[a-f0-9]{32}$/;
const archiveHash = /^oa([a-f0-9]{32})[a-f0-9]{32}$/;
const paginationKeys = new Set(['page', 'offset', 'limit', 'pageNumber', 'pageSize']);

export const isOpdsArchiveHash = (hash: string) => archiveHash.test(hash);
export const opdsArchiveOwnerScope = (owner: string) => md5('opds-archive:' + owner);
export const getOpdsArchiveBookHash = (owner: string, source: OpdsArchiveSource) =>
  'oa' +
  opdsArchiveOwnerScope(owner) +
  md5(JSON.stringify([source.catalogId, source.publicationId, source.acquisitionId]));

export const readOpdsArchiveOwner = (): string | null => {
  try {
    const { id } = JSON.parse(globalThis.localStorage.getItem('user') ?? '{}') ?? {};
    return typeof id === 'string' && id ? id : null;
  } catch {
    return null;
  }
};

export const getActiveOpdsArchiveScope = () => opdsArchiveOwnerScope(readOpdsArchiveOwner() ?? '');

export const canAccessOpdsArchiveHash = (hash: string, owner = readOpdsArchiveOwner()) => {
  const match = archiveHash.exec(hash);
  return !match || (!!owner && match[1] === opdsArchiveOwnerScope(owner));
};

const isFeedPagination = (value: unknown): value is string | null => {
  if (value === null) return true;
  if (typeof value !== 'string' || !value.startsWith('?')) return false;
  const params = new URLSearchParams(value.slice(1));
  return (
    params.size > 0 &&
    params.toString() === value.slice(1) &&
    Array.from(params).every(
      ([key, setting]) =>
        params.getAll(key).length === 1 &&
        ((key === 'opds' && setting === '') || (paginationKeys.has(key) && /^\d+$/.test(setting))),
    )
  );
};

export const parseOpdsArchiveSource = (value: unknown): OpdsArchiveSource | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const { catalogId, publicationId, acquisitionId, feedPath } = value as Partial<OpdsArchiveSource>;
  if (
    typeof catalogId === 'string' &&
    fingerprint.test(catalogId) &&
    typeof publicationId === 'string' &&
    fingerprint.test(publicationId) &&
    typeof acquisitionId === 'string' &&
    fingerprint.test(acquisitionId) &&
    isFeedPagination(feedPath)
  ) {
    return { catalogId, publicationId, acquisitionId, feedPath };
  }
  return undefined;
};

export const getOpdsArchiveSource = (book: Book) =>
  isOpdsArchiveHash(book.hash) && book.format === 'CBZ'
    ? parseOpdsArchiveSource(book.metadata?.opdsArchiveSource)
    : undefined;
