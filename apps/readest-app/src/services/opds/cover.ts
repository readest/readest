import { md5 } from 'js-md5';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import type { OPDSGenericLink } from '@/types/opds';
import { REL } from '@/types/opds';
import { downloadFile } from '@/libs/storage';
import { isTauriAppPlatform } from '@/services/environment';
import {
  getProxiedURL,
  needsImageProxy,
  needsNativeImageFetch,
  needsProxy,
  probeAuth,
} from '@/app/opds/utils/opdsReq';
import { READEST_OPDS_USER_AGENT } from '@/services/constants';
import { getCoverFilename } from '@/utils/book';
import { uniqueId } from '@/utils/misc';
import { getLinkRels, isSameOriginAsCatalog, resolveSafeHttpURL } from './virtualBook';

const MAX_CONCURRENT_COVER_DOWNLOADS = 6;
const MAX_BLOB_URL_CACHE_SIZE = 200;
const MAX_REVOKED_BLOB_TRACKING = 1000;

let activeCoverDownloads = 0;
const coverDownloadWaiters: Array<() => void> = [];

const withCoverDownloadSlot = async <T>(fn: () => Promise<T>): Promise<T> => {
  while (activeCoverDownloads >= MAX_CONCURRENT_COVER_DOWNLOADS) {
    await new Promise<void>((resolve) => {
      coverDownloadWaiters.push(resolve);
    });
  }
  activeCoverDownloads++;
  try {
    return await fn();
  } finally {
    activeCoverDownloads--;
    const next = coverDownloadWaiters.shift();
    if (next) next();
  }
};

// Bounded LRU cache for Web `blob:` object URLs so repeated cover lookups
// reuse existing object URLs and evict/revoke old ones cleanly.
const webBlobUrlCache = new Map<string, string>();
const blobEvictionListeners = new Set<(url: string) => void>();
const revokedBlobUrls = new Set<string>();

const notifyBlobEvicted = (url: string): void => {
  for (const listener of [...blobEvictionListeners]) {
    try {
      listener(url);
    } catch {
      // keep notifying remaining listeners
    }
  }
};

/**
 * Subscribe to LRU eviction notifications for cached OPDS `blob:` URLs.
 * Returns an unsubscribe function.
 */
export const onOPDSBlobUrlEvicted = (listener: (url: string) => void): (() => void) => {
  blobEvictionListeners.add(listener);
  return () => {
    blobEvictionListeners.delete(listener);
  };
};

/**
 * Single-owner release for an OPDS cover `blob:` URL: removes any matching
 * entry from the LRU cache and revokes the object URL at most once.
 */
export const releaseOPDSBlobUrl = (url: string | null | undefined): void => {
  if (!url || !url.startsWith('blob:')) return;

  for (const [key, cachedUrl] of webBlobUrlCache.entries()) {
    if (cachedUrl === url) {
      webBlobUrlCache.delete(key);
    }
  }

  if (revokedBlobUrls.has(url)) return;
  revokedBlobUrls.add(url);
  if (revokedBlobUrls.size > MAX_REVOKED_BLOB_TRACKING) {
    const oldest = revokedBlobUrls.values().next().value;
    if (oldest) revokedBlobUrls.delete(oldest);
  }

  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }
};

const getCachedBlobUrl = (key: string): string | undefined => {
  const existing = webBlobUrlCache.get(key);
  if (!existing) return undefined;
  webBlobUrlCache.delete(key);
  webBlobUrlCache.set(key, existing);
  return existing;
};

const setCachedBlobUrl = (key: string, url: string): void => {
  if (!url.startsWith('blob:')) return;
  const prev = webBlobUrlCache.get(key);
  if (prev && prev !== url) {
    webBlobUrlCache.delete(key);
    notifyBlobEvicted(prev);
    releaseOPDSBlobUrl(prev);
  } else {
    webBlobUrlCache.delete(key);
  }
  webBlobUrlCache.set(key, url);
  while (webBlobUrlCache.size > MAX_BLOB_URL_CACHE_SIZE) {
    const oldestKey = webBlobUrlCache.keys().next().value;
    if (!oldestKey) break;
    const oldestUrl = webBlobUrlCache.get(oldestKey);
    webBlobUrlCache.delete(oldestKey);
    if (oldestUrl?.startsWith('blob:')) {
      notifyBlobEvicted(oldestUrl);
      releaseOPDSBlobUrl(oldestUrl);
    }
  }
};

const hasEmbeddedCredentials = (url: string): boolean => {
  try {
    const parsed = new URL(url);
    return Boolean(parsed.username || parsed.password);
  } catch {
    return false;
  }
};

const stripEmbeddedCredentials = (url: string): string => {
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) {
      parsed.username = '';
      parsed.password = '';
      return parsed.toString();
    }
  } catch {
    // ignore
  }
  return url;
};

const getResponseHeader = (
  headers: Headers | Record<string, string> | undefined,
  name: string,
): string => {
  if (!headers) return '';
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    return headers.get(name) ?? '';
  }
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      return typeof v === 'string' ? v : '';
    }
  }
  return '';
};

const isHtmlContentType = (contentType: string): boolean => {
  const mediaType = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  return mediaType === 'text/html' || mediaType === 'application/xhtml+xml';
};

/**
 * Exact-match a link's rel tokens. Substring matching is wrong here:
 * `http://opds-spec.org/image/thumbnail` contains `http://opds-spec.org/image`,
 * so a naive `includes` would accept the thumbnail as the full-size cover.
 */
const matchesRel = (link: OPDSGenericLink, rels: readonly string[]) =>
  getLinkRels(link.rel).some((rel) => rels.includes(rel));

/**
 * The href of the artwork an OPDS entry advertises for itself, or undefined
 * when it advertises none. Catalogs that let users replace a book's cover
 * (Calibre-Web Automated and friends) publish the replacement here while the
 * EPUB/PDF file still carries the original, so this is the cover the library
 * should show (issue #5270).
 *
 * Prefers the full-size `rel="…/image"` link, then the thumbnail, then
 * whatever image came first. The href is returned as-is — resolve it against
 * the feed's base URL before fetching.
 */
export const getOPDSCoverHref = (publication: {
  // Optional at runtime: feeds without artwork parse to an entry with no
  // `images`, and the detail-document merge can drop it.
  images?: OPDSGenericLink[];
}): string | undefined => {
  const images = publication.images ?? [];
  const cover =
    images.find((img) => matchesRel(img, REL.COVER) && img.href) ??
    images.find((img) => matchesRel(img, REL.THUMBNAIL) && img.href) ??
    images.find((img) => img.href);
  return cover?.href;
};

/**
 * Cache filename for a downloaded OPDS image. Some catalogs replace the cover
 * bytes at an unchanged URL and only advance the entry's Atom `<updated>`
 * value, so when the entry carries one it participates in the key and the
 * replacement invalidates the cached file (issue #5492). Entries without
 * `<updated>` keep the historical URL-only key, so their existing cache files
 * stay valid. When an `authFingerprint` is supplied (authenticated or
 * custom-header fetches), it is mixed into the hash so cache entries are
 * isolated per credential/header scope.
 */
export const getOPDSImageCacheFilename = (
  url: string,
  updated?: string,
  authFingerprint?: string,
): string => {
  if (authFingerprint) {
    return `img_${md5(`${url}\n${updated ?? ''}\n${authFingerprint}`)}.png`;
  }
  return `img_${md5(updated ? `${url}\n${updated}` : url)}.png`;
};

interface ApplyOPDSCoverParams {
  appService: AppService;
  /** Imported book; its `coverHash`/`coverImageUrl` are updated in place. */
  book: Book;
  /** Absolute URL of the cover advertised by the OPDS entry. */
  coverUrl: string;
  /** Catalog base URL used to scope credentials/headers to the same origin. */
  catalogUrl?: string;
  username?: string;
  password?: string;
  customHeaders?: Record<string, string>;
  /** The catalog accepts a self-signed certificate (see `allowsSelfSignedCert`). */
  allowSelfSignedCert?: boolean;
}

/**
 * Replace an imported book's cover with the one the OPDS entry advertises.
 *
 * Best effort: any failure (offline, 404, empty body) leaves the cover
 * extracted from the book file in place and returns false, so a catalog
 * without usable artwork never degrades the import.
 */
export const applyOPDSCover = async ({
  appService,
  book,
  coverUrl,
  catalogUrl,
  username = '',
  password = '',
  customHeaders = {},
  allowSelfSignedCert = false,
}: ApplyOPDSCoverParams): Promise<boolean> => {
  const safeCoverUrl = resolveSafeHttpURL(coverUrl, catalogUrl);
  if (!safeCoverUrl) return false;

  const sameOrigin = !catalogUrl || isSameOriginAsCatalog(safeCoverUrl, catalogUrl);
  const effectiveUsername = sameOrigin ? username : '';
  const effectivePassword = sameOrigin ? password : '';
  const effectiveHeaders = sameOrigin ? customHeaders : {};
  const embeddedCreds = hasEmbeddedCredentials(safeCoverUrl);

  const useProxy = needsProxy(safeCoverUrl);
  const cleanUrl = embeddedCreds ? stripEmbeddedCredentials(safeCoverUrl) : safeCoverUrl;
  const downloadUrl = useProxy ? getProxiedURL(cleanUrl, true, effectiveHeaders) : cleanUrl;
  const headers: Record<string, string> = {
    'User-Agent': READEST_OPDS_USER_AGENT,
    Accept: 'image/*',
    ...(!useProxy ? effectiveHeaders : {}),
  };
  if (effectiveUsername || effectivePassword || embeddedCreds) {
    const authHeader = await probeAuth(
      safeCoverUrl,
      effectiveUsername,
      effectivePassword,
      useProxy,
      effectiveHeaders,
      allowSelfSignedCert,
    );
    if (authHeader) {
      headers['Authorization'] = authHeader;
    }
  }

  const tmpPath = await appService.resolveFilePath(`opds_cover_${uniqueId()}`, 'Cache');
  try {
    const responseHeaders = await downloadFile({
      appService,
      dst: tmpPath,
      cfp: '',
      url: downloadUrl,
      headers,
      singleThreaded: true,
      // Same per-catalog self-signed/private-CA opt-in the book download uses (#4988).
      skipSslVerification: allowSelfSignedCert,
    });
    const contentType = getResponseHeader(responseHeaders, 'content-type');
    if (isHtmlContentType(contentType)) return false;
    const bytes = (await appService.readFile(tmpPath, 'None', 'binary')) as ArrayBuffer;
    if (!bytes?.byteLength) return false;
    await appService.writeFile(getCoverFilename(book), 'Books', bytes);
  } catch (error) {
    console.warn('[OPDS] failed to apply the feed cover:', error);
    return false;
  } finally {
    try {
      await appService.deleteFile(tmpPath, 'None');
    } catch {
      // best effort cache cleanup
    }
  }

  // Keep coverHash === partialMD5(cover.png) so cross-device cover sync still
  // sees the truth (issue #4544), and refresh the URL the library renders from
  // — on web it is a blob URL bound to the bytes we just replaced.
  book.coverHash = await appService.computeCoverHash(book);
  book.coverImageUrl = await appService.generateCoverImageUrl(book);
  return true;
};

export interface FetchCachedOPDSImageParams {
  appService: AppService;
  url: string;
  cacheVersion?: string;
  catalogId?: string;
  catalogUrl?: string;
  username?: string;
  password?: string;
  customHeaders?: Record<string, string>;
  allowSelfSignedCert?: boolean;
}

const inFlightImageFetches = new Map<string, Promise<string>>();

const computeAuthFingerprint = (
  catalogId: string | undefined,
  username: string,
  password: string,
  customHeaders: Record<string, string>,
  embeddedCreds: boolean,
): string | undefined => {
  const headerEntries = Object.entries(customHeaders).sort(([a], [b]) =>
    a.toLowerCase().localeCompare(b.toLowerCase()),
  );
  if (!username && !password && headerEntries.length === 0 && !embeddedCreds) {
    return undefined;
  }
  return md5(JSON.stringify([catalogId ?? '', username, password, headerEntries]));
};

/**
 * Resolve an OPDS cover/thumbnail image URL, downloading and caching it locally
 * when authentication, custom headers, self-signed HTTPS, or native
 * mixed-content fetch is required. Deduplicates concurrent requests for the
 * same cache key and bounds concurrent downloads.
 */
export const fetchCachedOPDSImageUrl = async ({
  appService,
  url,
  cacheVersion,
  catalogId,
  catalogUrl,
  username = '',
  password = '',
  customHeaders = {},
  allowSelfSignedCert = false,
}: FetchCachedOPDSImageParams): Promise<string> => {
  const safeUrl = resolveSafeHttpURL(url, catalogUrl);
  if (!safeUrl) return '';

  const sameOrigin = !catalogUrl || isSameOriginAsCatalog(safeUrl, catalogUrl);
  const effectiveUsername = sameOrigin ? username : '';
  const effectivePassword = sameOrigin ? password : '';
  const effectiveHeaders = sameOrigin ? customHeaders : {};
  const embeddedCreds = hasEmbeddedCredentials(safeUrl);
  const needsSelfSignedNativeFetch =
    isTauriAppPlatform() && allowSelfSignedCert && safeUrl.startsWith('https:');

  if (
    !effectiveUsername &&
    !effectivePassword &&
    Object.keys(effectiveHeaders).length === 0 &&
    !embeddedCreds &&
    !needsNativeImageFetch(safeUrl) &&
    !needsSelfSignedNativeFetch
  ) {
    return needsImageProxy(safeUrl) ? getProxiedURL(safeUrl, true) : safeUrl;
  }

  const authFingerprint = computeAuthFingerprint(
    catalogId,
    effectiveUsername,
    effectivePassword,
    effectiveHeaders,
    embeddedCreds,
  );
  const cachedKey = getOPDSImageCacheFilename(safeUrl, cacheVersion, authFingerprint);

  const cachedBlob = getCachedBlobUrl(cachedKey);
  if (cachedBlob) return cachedBlob;

  const existing = inFlightImageFetches.get(cachedKey);
  if (existing) return existing;

  const promise = (async () => {
    const cachePrefix = await appService.resolveFilePath('', 'Cache');
    const cachedPath = `${cachePrefix}/${cachedKey}`;
    if (await appService.exists(cachedPath, 'None')) {
      const existingUrl = await appService.getImageURL(cachedPath);
      setCachedBlobUrl(cachedKey, existingUrl);
      return existingUrl;
    }

    return withCoverDownloadSlot(async () => {
      if (await appService.exists(cachedPath, 'None')) {
        const existingUrl = await appService.getImageURL(cachedPath);
        setCachedBlobUrl(cachedKey, existingUrl);
        return existingUrl;
      }

      const useProxy = needsProxy(safeUrl);
      const cleanUrl = embeddedCreds ? stripEmbeddedCredentials(safeUrl) : safeUrl;
      const downloadUrl = useProxy ? getProxiedURL(cleanUrl, true, effectiveHeaders) : cleanUrl;
      const headers: Record<string, string> = {
        'User-Agent': READEST_OPDS_USER_AGENT,
        Accept: 'image/*',
        ...(!useProxy ? effectiveHeaders : {}),
      };
      if (effectiveUsername || effectivePassword || embeddedCreds) {
        const authHeader = await probeAuth(
          safeUrl,
          effectiveUsername,
          effectivePassword,
          useProxy,
          effectiveHeaders,
          allowSelfSignedCert,
        );
        if (authHeader) {
          headers['Authorization'] = authHeader;
        }
      }

      const tmpPath = await appService.resolveFilePath(`opds_img_tmp_${uniqueId()}`, 'Cache');
      try {
        const responseHeaders = await downloadFile({
          appService,
          dst: tmpPath,
          cfp: '',
          url: downloadUrl,
          singleThreaded: true,
          skipSslVerification: allowSelfSignedCert,
          headers,
        });
        const contentType = getResponseHeader(responseHeaders, 'content-type');
        if (isHtmlContentType(contentType)) {
          throw new Error(`Unexpected HTML response for OPDS cover: ${contentType}`);
        }
        const bytes = (await appService.readFile(tmpPath, 'None', 'binary')) as ArrayBuffer;
        if (!bytes?.byteLength) {
          throw new Error('Empty response body for OPDS cover');
        }
        await appService.copyFile(tmpPath, 'None', cachedPath, 'None');
      } finally {
        try {
          await appService.deleteFile(tmpPath, 'None');
        } catch {
          // best effort temp cleanup
        }
      }

      const imageUrl = await appService.getImageURL(cachedPath);
      setCachedBlobUrl(cachedKey, imageUrl);
      return imageUrl;
    });
  })();

  inFlightImageFetches.set(cachedKey, promise);
  try {
    return await promise;
  } finally {
    inFlightImageFetches.delete(cachedKey);
  }
};
