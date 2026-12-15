import { md5 } from 'js-md5';
import type { Book } from '@/types/book';
import type { OPDSCatalog } from '@/types/opds';

/**
 * Split a link `rel` field (string or string[]) into normalized whitespace-delimited tokens.
 */
export const getLinkRels = (rel?: string | string[]): string[] => {
  if (!rel) return [];
  const raw = Array.isArray(rel) ? rel : [rel];
  return raw.flatMap((entry) =>
    typeof entry === 'string' ? entry.trim().split(/\s+/).filter(Boolean) : [],
  );
};

const unwrapProxyBase = (base: string): string => {
  try {
    const parsed = new URL(base);
    if (parsed.pathname.endsWith('/opds/proxy')) {
      const inner = parsed.searchParams.get('url');
      if (inner) return inner;
    }
  } catch {
    // non-URL base
  }
  return base;
};

/**
 * Resolve a URL (optionally against `base`) and ensure it uses `http:` or `https:`.
 * Trims whitespace, rejects `javascript:`, `file:`, `data:`, and any other
 * non-HTTP(S) scheme, and preserves same-host `http://` -> `https://` upgrades
 * when the base URL is HTTPS (issue #5300).
 */
export const resolveSafeHttpURL = (url: string, base?: string): string | null => {
  const trimmed = typeof url === 'string' ? url.trim() : '';
  if (!trimmed) return null;
  try {
    const effectiveBase = base ? unwrapProxyBase(base.trim()) : undefined;
    const resolved = effectiveBase ? new URL(trimmed, effectiveBase) : new URL(trimmed);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      return null;
    }
    if (effectiveBase) {
      const parsedBase = new URL(effectiveBase);
      if (
        parsedBase.protocol === 'https:' &&
        resolved.protocol === 'http:' &&
        resolved.host === parsedBase.host
      ) {
        resolved.protocol = 'https:';
      }
    }
    return resolved.toString();
  } catch {
    return null;
  }
};

/**
 * Return true only when `targetUrl` and `catalogUrl` are valid HTTP(S) URLs
 * sharing the exact same origin (scheme + host + port). Used to scope
 * catalog credentials and custom headers so cross-origin redirects or links
 * never leak auth headers.
 */
export const isSameOriginAsCatalog = (targetUrl: string, catalogUrl?: string): boolean => {
  if (!catalogUrl) return false;
  const safeTarget = resolveSafeHttpURL(targetUrl);
  const safeCatalog = resolveSafeHttpURL(catalogUrl);
  if (!safeTarget || !safeCatalog) return false;
  try {
    return new URL(safeTarget).origin === new URL(safeCatalog).origin;
  } catch {
    return false;
  }
};

/**
 * Stable identifier for an OPDS catalog across DB tables, store keys, and
 * OPDSBookSource records. Prefers the cross-device `contentId` when present.
 */
export const getOPDSCatalogKey = (catalog: Pick<OPDSCatalog, 'id' | 'contentId'>): string =>
  catalog.contentId || catalog.id;

/**
 * Deterministic synthetic hash for an undownloaded virtual OPDS entry.
 * Prefixed with `opds:` so it can never collide with a real partial-MD5 book hash.
 */
export const getVirtualBookHash = (catalogId: string, entryId: string): string =>
  `opds:${md5(`${catalogId}\0${entryId}`)}`;

/** True for an undownloaded virtual OPDS bookshelf projection. */
export const isVirtualOPDSBook = (book: Book | null | undefined): boolean =>
  book?.opdsSource?.virtual === true;

/** True for any OPDS-backed book (virtual projection or locally downloaded from OPDS). */
export const isOPDSBackedBook = (book: Book | null | undefined): boolean =>
  Boolean(book?.opdsSource);

/**
 * Normalize an OPDS acquisition/source URL for mapping storage and lookups by
 * stripping embedded userinfo (`username`/`password`) while preserving the rest
 * of the URL unchanged.
 */
export const normalizeOPDSSourceUrl = (url: string): string => {
  const trimmed = typeof url === 'string' ? url.trim() : '';
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      parsed.username = '';
      parsed.password = '';
      return parsed.toString();
    }
    return parsed.toString();
  } catch {
    return trimmed;
  }
};
