import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import type { OPDSGenericLink } from '@/types/opds';
import { REL } from '@/types/opds';
import { downloadFile } from '@/libs/storage';
import { getOPDSCatalogAuth, type OPDSCatalogAuth } from '@/app/opds/utils/opdsAuth';
import {
  getProxiedURL,
  needsImageProxy,
  needsNativeImageFetch,
  needsProxy,
  probeAuth,
} from '@/app/opds/utils/opdsReq';
import { READEST_OPDS_USER_AGENT } from '@/services/constants';
import { getCoverFilename } from '@/utils/book';
import { md5, partialMD5FromBytes } from '@/utils/md5';
import { uniqueId } from '@/utils/misc';
import { allowsSelfSignedCertAt, type SelfSignedCertOption } from '@/utils/tls';

/**
 * Exact-match a link's rel tokens. Substring matching is wrong here:
 * `http://opds-spec.org/image/thumbnail` contains `http://opds-spec.org/image`,
 * so a naive `includes` would accept the thumbnail as the full-size cover.
 */
const matchesRel = (link: OPDSGenericLink, rels: readonly string[]) => {
  const linkRels = Array.isArray(link.rel) ? link.rel : (link.rel ?? '').split(/\s+/);
  return linkRels.some((rel) => rels.includes(rel));
};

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
 * stay valid.
 */
export const getOPDSImageCacheFilename = (url: string, updated?: string): string =>
  `img_${md5(updated ? `${url}\n${updated}` : url)}.png`;

interface OPDSImageParams {
  appService: AppService;
  url: string;
  auth?: OPDSCatalogAuth;
  certOwner?: SelfSignedCertOption & { url?: string };
  cacheVersion?: string;
  /**
   * Downloads the image also when the page could load it: to show it offline, and
   * because some sites refuse an image that is embedded in another site's page.
   */
  download?: boolean;
}

/** What an <img> shows for a catalog image: its address, or the copy downloaded for it. */
export const getOPDSImageURL = async ({
  appService,
  url,
  auth,
  certOwner = {},
  cacheVersion,
  download = false,
}: OPDSImageParams): Promise<string> => {
  const { username, password, customHeaders } = getOPDSCatalogAuth(auth, url);
  if (
    !download &&
    !username &&
    !password &&
    Object.keys(customHeaders).length === 0 &&
    !needsNativeImageFetch(url)
  ) {
    return needsImageProxy(url) ? getProxiedURL(url, true) : url;
  }

  const cachedKey = getOPDSImageCacheFilename(url, cacheVersion);
  const cachePrefix = await appService.resolveFilePath('', 'Cache');
  const cachedPath = `${cachePrefix}/${cachedKey}`;
  if (await appService.exists(cachedPath, 'None')) {
    return await appService.getImageURL(cachedPath);
  }
  const useProxy = needsProxy(url);
  const downloadUrl = useProxy ? getProxiedURL(url, true, customHeaders) : url;
  const headers: Record<string, string> = {
    ...(!useProxy ? customHeaders : {}),
  };
  const skipSslVerification = allowsSelfSignedCertAt(certOwner, url);
  if (username || password) {
    const authHeader = await probeAuth(
      url,
      username,
      password,
      useProxy,
      customHeaders,
      skipSslVerification,
    );
    if (authHeader) {
      headers['Authorization'] = authHeader;
    }
  }
  await downloadFile({
    appService,
    dst: cachedPath,
    cfp: '',
    url: downloadUrl,
    singleThreaded: true,
    skipSslVerification,
    headers,
  });
  return await appService.getImageURL(cachedPath);
};

interface ApplyOPDSCoverParams {
  appService: AppService;
  /** Imported book; its `coverHash`/`coverImageUrl` are updated in place. */
  book: Book;
  /** Absolute URL of the cover advertised by the OPDS entry. */
  coverUrl: string;
  username?: string;
  password?: string;
  customHeaders?: Record<string, string>;
  /** The catalog accepts a self-signed certificate (see `allowsSelfSignedCert`). */
  allowSelfSignedCert?: boolean;
  signal?: AbortSignal;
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
  username = '',
  password = '',
  customHeaders = {},
  allowSelfSignedCert = false,
  signal,
}: ApplyOPDSCoverParams): Promise<boolean> => {
  const useProxy = needsProxy(coverUrl);
  const downloadUrl = useProxy ? getProxiedURL(coverUrl, true, customHeaders) : coverUrl;
  const headers: Record<string, string> = {
    'User-Agent': READEST_OPDS_USER_AGENT,
    Accept: 'image/*',
    ...(!useProxy ? customHeaders : {}),
  };
  if (username || password) {
    const authHeader = await probeAuth(
      coverUrl,
      username,
      password,
      useProxy,
      customHeaders,
      allowSelfSignedCert,
      signal,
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
      skipSslVerification: allowSelfSignedCert,
      signal,
    });
    const bytes = (await appService.readFile(tmpPath, 'None', 'binary')) as ArrayBuffer;
    if (!bytes?.byteLength) return false;
    await appService.writeFile(getCoverFilename(book), 'Books', bytes);
    book.coverHash = partialMD5FromBytes(bytes);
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

  // On web the old blob URL still points to the cover we replaced.
  book.coverImageUrl = await appService.generateCoverImageUrl(book);
  return true;
};
