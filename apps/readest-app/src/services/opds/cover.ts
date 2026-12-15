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
import {
  getCachedBlobUrl,
  isOPDSBlobUrlRevoked,
  onOPDSBlobUrlEvicted,
  releaseOPDSBlobUrl,
  retainOPDSBlobUrl,
  setCachedBlobUrl,
} from './blobUrlCache';
import { getLinkRels, isSameOriginAsCatalog, resolveSafeHttpURL } from './virtualBook';

export { isOPDSBlobUrlRevoked, onOPDSBlobUrlEvicted, releaseOPDSBlobUrl, retainOPDSBlobUrl };

const MAX_CONCURRENT_COVER_DOWNLOADS = 6;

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

const readAscii4 = (bytes: Uint8Array, offset: number): string =>
  String.fromCharCode(bytes[offset]!, bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!);

/**
 * Validate image magic bytes (PNG, JPEG, GIF, WebP, or AVIF) so HTML/XML/JSON/SVG
 * error or login pages — even when rewritten to `application/octet-stream` by a
 * proxy — are never persisted as book covers.
 */
export const isValidImageBytes = (bytes: ArrayBuffer): boolean => {
  if (!bytes || bytes.byteLength < 3) return false;
  const view = new Uint8Array(bytes);

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    view.length >= 8 &&
    view[0] === 0x89 &&
    view[1] === 0x50 &&
    view[2] === 0x4e &&
    view[3] === 0x47 &&
    view[4] === 0x0d &&
    view[5] === 0x0a &&
    view[6] === 0x1a &&
    view[7] === 0x0a
  ) {
    return true;
  }

  // JPEG: FF D8 FF
  if (view[0] === 0xff && view[1] === 0xd8 && view[2] === 0xff) {
    return true;
  }

  // GIF: GIF87a or GIF89a
  if (
    view.length >= 6 &&
    view[0] === 0x47 &&
    view[1] === 0x49 &&
    view[2] === 0x46 &&
    view[3] === 0x38 &&
    (view[4] === 0x37 || view[4] === 0x39) &&
    view[5] === 0x61
  ) {
    return true;
  }

  // WebP: RIFF....WEBP
  if (view.length >= 12 && readAscii4(view, 0) === 'RIFF' && readAscii4(view, 8) === 'WEBP') {
    return true;
  }

  // AVIF: ISO BMFF ftyp box with major brand avif/avis, or mif1/msf1 with avif/avis compatible brand
  if (view.length >= 12 && readAscii4(view, 4) === 'ftyp') {
    const majorBrand = readAscii4(view, 8);
    if (majorBrand === 'avif' || majorBrand === 'avis') {
      return true;
    }
    if (majorBrand === 'mif1' || majorBrand === 'msf1') {
      const boxSize = ((view[0]! << 24) | (view[1]! << 16) | (view[2]! << 8) | view[3]!) >>> 0;
      const limit = Math.min(boxSize >= 16 ? boxSize : view.length, view.length, 64);
      for (let offset = 16; offset + 4 <= limit; offset += 4) {
        const brand = readAscii4(view, offset);
        if (brand === 'avif' || brand === 'avis') {
          return true;
        }
      }
    }
  }

  return false;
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
  const effectiveAllowSelfSigned = sameOrigin && allowSelfSignedCert;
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
      effectiveAllowSelfSigned,
    );
    if (authHeader) {
      headers['Authorization'] = authHeader;
    }
  }

  const tmpPath = await appService.resolveFilePath(`opds_cover_${uniqueId()}`, 'Cache');
  try {
    await downloadFile({
      appService,
      dst: tmpPath,
      cfp: '',
      url: downloadUrl,
      headers,
      singleThreaded: true,
      // Same per-catalog self-signed/private-CA opt-in the book download uses (#4988).
      skipSslVerification: effectiveAllowSelfSigned,
    });
    const bytes = (await appService.readFile(tmpPath, 'None', 'binary')) as ArrayBuffer;
    if (!bytes?.byteLength || !isValidImageBytes(bytes)) return false;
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
  const effectiveAllowSelfSigned = sameOrigin && allowSelfSignedCert;
  const embeddedCreds = hasEmbeddedCredentials(safeUrl);
  const needsSelfSignedNativeFetch =
    isTauriAppPlatform() && effectiveAllowSelfSigned && safeUrl.startsWith('https:');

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
          effectiveAllowSelfSigned,
        );
        if (authHeader) {
          headers['Authorization'] = authHeader;
        }
      }

      const tmpPath = await appService.resolveFilePath(`opds_img_tmp_${uniqueId()}`, 'Cache');
      try {
        await downloadFile({
          appService,
          dst: tmpPath,
          cfp: '',
          url: downloadUrl,
          singleThreaded: true,
          skipSslVerification: effectiveAllowSelfSigned,
          headers,
        });
        const bytes = (await appService.readFile(tmpPath, 'None', 'binary')) as ArrayBuffer;
        if (!bytes?.byteLength) {
          throw new Error('Empty response body for OPDS cover');
        }
        if (!isValidImageBytes(bytes)) {
          throw new Error('Invalid image response for OPDS cover');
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
