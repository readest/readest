import type { Book, OPDSBookSource } from '@/types/book';
import type { AppService } from '@/types/system';
import type { OPDSCatalog } from '@/types/opds';
import { downloadFile } from '@/libs/storage';
import { EXTS, getFileExtFromMimeType } from '@/libs/document';
import { needsProxy, getProxiedURL, probeAuth, probeFilename } from '@/app/opds/utils/opdsReq';
import { parseMediaType, getFileExtFromPath } from '@/app/opds/utils/opdsUtils';
import { normalizeCustomHeaders } from '@/utils/customHeaders';
import { allowsSelfSignedCertAt } from '@/utils/tls';
import { READEST_OPDS_USER_AGENT } from '@/services/constants';
import type { ProgressHandler } from '@/utils/transfer';
import { makeSafeFilename, uniqueId } from '@/utils/misc';
import { applyOPDSCover } from './cover';
import { applyOPDSMetadata, type OPDSBookMetadata } from './metadata';
import {
  findBookByOPDSSources,
  upsertOPDSEntryMapping,
  upsertOPDSSourceMapping,
} from './sourceMap';
import { getOPDSCatalogKey, isSameOriginAsCatalog, resolveSafeHttpURL } from './virtualBook';

export interface DownloadOPDSItemInput {
  entryId: string;
  title: string;
  acquisitionHref: string;
  baseURL: string;
  mimeType: string;
  coverHref?: string;
  updated?: string;
  metadata?: OPDSBookMetadata;
}

export interface DownloadOPDSItemOptions {
  onProgress?: ProgressHandler;
  /**
   * When true, skip the identity gate that short-circuits if the source URL is
   * already mapped to an existing library book. Used when re-downloading an
   * offloaded OPDS book whose local file was removed (`downloadedAt` cleared).
   */
  forceDownload?: boolean;
  /**
   * Attach `opdsSource` (with `virtual: false`) onto the imported book so the
   * library recognizes it as OPDS-backed (supports Remove from device & avoids
   * automatic Readest Cloud uploads).
   */
  attachOpdsSource?: boolean;
  /**
   * When true (default), the identity gate only skips downloading if the mapped
   * library book is still available locally (`downloadedAt` set and file exists).
   * Subscription auto-download passes `false` so previously imported/offloaded
   * books are not re-downloaded on every sync.
   */
  requireLocalAvailability?: boolean;
}

const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const VALID_EXT_RE = /^(.+)\.([a-zA-Z0-9]{1,10})$/;
const MAX_FILENAME_BYTES = 255;

const getFileExtFromPathnameSuffix = (pathname: string): string => {
  const segment = pathname.split('/').pop() ?? '';
  const dotIdx = segment.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === segment.length - 1) return '';
  const candidate = segment.slice(dotIdx + 1).toLowerCase();
  return (Object.values(EXTS) as string[]).includes(candidate) ? candidate : '';
};

/**
 * Sanitize a candidate download filename (from a URL pathname, Content-Disposition
 * header, or OPDS entry title) so it is safe on all desktop/mobile filesystems.
 * Returns `''` when the input is empty or resolves to an unsafe name (`.` / `..`).
 */
export const sanitizeDownloadFilename = (
  raw: string | null | undefined,
  fallbackExt?: string,
): string => {
  if (!raw) return '';
  // Take only the final path segment and strip control chars (including DEL).
  const segment = raw.split(/[/\\]/).pop() ?? '';
  const cleaned = segment.replace(/[\x00-\x1f\x7f]/g, '').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') return '';

  // Strip trailing dots and spaces (illegal on Windows).
  const trimmed = cleaned.replace(/[. ]+$/, '').trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') return '';

  const cleanFallbackExt = fallbackExt ? fallbackExt.replace(/^\.+/, '').trim() : '';
  const extMatch = trimmed.match(VALID_EXT_RE);
  let rawStem: string;
  let extSuffix: string;
  const supportedBookExts = new Set((Object.values(EXTS) as string[]).map((e) => e.toLowerCase()));
  if (extMatch) {
    rawStem = extMatch[1]!;
    const matchedExt = extMatch[2]!;
    extSuffix =
      cleanFallbackExt && !supportedBookExts.has(matchedExt.toLowerCase())
        ? `.${cleanFallbackExt}`
        : `.${matchedExt}`;
  } else {
    rawStem = trimmed;
    extSuffix = cleanFallbackExt ? `.${cleanFallbackExt}` : '';
  }

  let safeStem = makeSafeFilename(rawStem)
    .replace(/[. ]+$/, '')
    .trim();
  if (!safeStem || safeStem === '.' || safeStem === '..') return '';

  // Neutralize Windows reserved device names, including when followed by dots/extensions.
  const firstDot = safeStem.indexOf('.');
  const basePart = firstDot === -1 ? safeStem : safeStem.slice(0, firstDot);
  if (WINDOWS_RESERVED_NAME_RE.test(basePart)) {
    safeStem = firstDot === -1 ? `${basePart}_` : `${basePart}_${safeStem.slice(firstDot)}`;
  }

  // Cap total UTF-8 byte length <= 255 while preserving the extension intact.
  const encoder = new TextEncoder();
  const extBytes = encoder.encode(extSuffix).length;
  const maxStemBytes = Math.max(1, MAX_FILENAME_BYTES - extBytes);
  if (encoder.encode(safeStem).length > maxStemBytes) {
    const chars = Array.from(safeStem);
    let bytes = 0;
    let end = 0;
    for (const ch of chars) {
      const chBytes = encoder.encode(ch).length;
      if (bytes + chBytes > maxStemBytes) break;
      bytes += chBytes;
      end += ch.length;
    }
    safeStem = safeStem
      .slice(0, end)
      .replace(/[. ]+$/, '')
      .trim();
    if (!safeStem || safeStem === '.' || safeStem === '..') return '';
  }

  return `${safeStem}${extSuffix}`;
};

const stripUrlCredentials = (url: string): { cleanUrl: string; hasEmbeddedCreds: boolean } => {
  const parsed = new URL(url);
  const hasEmbeddedCreds = Boolean(parsed.username || parsed.password);
  if (hasEmbeddedCreds) {
    parsed.username = '';
    parsed.password = '';
  }
  return { cleanUrl: parsed.toString(), hasEmbeddedCreds };
};

interface InFlightDownload {
  promise: Promise<{ book: Book; downloaded: boolean }>;
  attachOpdsSource: boolean;
}

const inFlightDownloads = new Map<string, InFlightDownload>();

/**
 * Download a single OPDS publication, import it into the local library, apply
 * catalog-curated metadata and cover artwork, and record both
 * `opds_source_mappings` and `opds_entry_mappings`.
 *
 * Shared by unattended `autoDownload.ts` and on-demand virtual bookshelf
 * downloads.
 */
export async function downloadOPDSItem(
  item: DownloadOPDSItemInput,
  catalog: OPDSCatalog,
  appService: AppService,
  books: Book[],
  options?: DownloadOPDSItemOptions,
): Promise<{ book: Book; downloaded: boolean }> {
  const url = resolveSafeHttpURL(item.acquisitionHref, item.baseURL);
  if (!url) {
    throw new Error(`Invalid or unsupported OPDS acquisition URL for "${item.title}"`);
  }
  const { cleanUrl, hasEmbeddedCreds } = stripUrlCredentials(url);
  const catalogKey = getOPDSCatalogKey(catalog);
  const inFlightKey = `${catalogKey}\0${cleanUrl}`;

  while (true) {
    const existingInFlight = inFlightDownloads.get(inFlightKey);
    if (!existingInFlight) break;
    if (options?.attachOpdsSource) {
      existingInFlight.attachOpdsSource = true;
    }
    const joined = await existingInFlight.promise;
    const needsLocalFile = options?.forceDownload || (options?.requireLocalAvailability ?? true);
    if (
      joined.downloaded ||
      !needsLocalFile ||
      (Boolean(joined.book.downloadedAt) && (await appService.isBookAvailable(joined.book)))
    ) {
      return joined;
    }
    if (inFlightDownloads.get(inFlightKey) === existingInFlight) {
      break;
    }
  }

  const coverUrl = item.coverHref
    ? (resolveSafeHttpURL(item.coverHref, item.baseURL) ?? undefined)
    : undefined;

  const buildOpdsSource = (): OPDSBookSource => ({
    catalogId: catalogKey,
    catalogName: catalog.name,
    entryId: item.entryId,
    acquisitionUrl: cleanUrl,
    mimeType: item.mimeType,
    coverUrl,
    updated: item.updated,
    virtual: false,
  });

  const entry: InFlightDownload = {
    attachOpdsSource: Boolean(options?.attachOpdsSource),
    promise: Promise.resolve() as unknown as Promise<{ book: Book; downloaded: boolean }>,
  };

  const run = async (): Promise<{ book: Book; downloaded: boolean }> => {
    // Identity gate (#5859): if this OPDS source already maps to a book still in
    // the library and still available locally, reuse it instead of re-downloading.
    if (!options?.forceDownload) {
      const requireLocalAvailability = options?.requireLocalAvailability ?? true;
      const catalogIds = [...new Set([catalog.contentId, catalog.id].filter(Boolean) as string[])];
      let existing: Book | null = null;
      try {
        for (const catalogId of catalogIds) {
          const candidate = await findBookByOPDSSources(appService, {
            catalogId,
            sourceUrls: hasEmbeddedCreds ? [cleanUrl, url] : [cleanUrl],
            library: books,
          });
          const isUsable =
            candidate &&
            (!requireLocalAvailability ||
              (Boolean(candidate.downloadedAt) && (await appService.isBookAvailable(candidate))));
          if (isUsable) {
            existing = candidate;
            break;
          }
        }
      } catch (e) {
        console.warn(`[OPDS] identity gate failed, proceeding without it:`, e);
      }
      if (existing) {
        console.log(
          `[OPDS] "${item.title}" already imported for this source — skipping re-download`,
        );
        if (item.entryId) {
          try {
            await upsertOPDSEntryMapping(appService, {
              catalogId: catalogKey,
              entryId: item.entryId,
              bookHash: existing.hash,
            });
          } catch (error) {
            console.error('OPDS sync: failed to update entry map:', error);
          }
        }
        const resultBook =
          entry.attachOpdsSource && !existing.opdsSource && !existing.uploadedAt
            ? { ...existing, opdsSource: buildOpdsSource() }
            : existing;
        return { book: resultBook, downloaded: false };
      }
    }

    const sameOrigin = isSameOriginAsCatalog(cleanUrl, catalog.url);
    const username = sameOrigin ? (catalog.username ?? '') : '';
    const password = sameOrigin ? (catalog.password ?? '') : '';
    const customHeaders = sameOrigin ? normalizeCustomHeaders(catalog.customHeaders) : {};
    const allowSelfSignedCert = allowsSelfSignedCertAt(catalog, cleanUrl);
    const useProxy = needsProxy(cleanUrl);

    const downloadUrl = useProxy ? getProxiedURL(cleanUrl, true, customHeaders) : cleanUrl;
    const headers: Record<string, string> = {
      'User-Agent': READEST_OPDS_USER_AGENT,
      Accept: '*/*',
      ...(!useProxy ? customHeaders : {}),
    };

    if (username || password || hasEmbeddedCreds) {
      const authHeader = await probeAuth(
        url,
        username,
        password,
        useProxy,
        customHeaders,
        allowSelfSignedCert,
      );
      if (authHeader) {
        headers['Authorization'] = authHeader;
      }
    }

    const parsed = parseMediaType(item.mimeType);
    const rawPathname = new URL(cleanUrl).pathname;
    let pathname: string;
    try {
      pathname = decodeURIComponent(rawPathname);
    } catch {
      pathname = rawPathname;
    }
    const ext =
      getFileExtFromMimeType(parsed?.mediaType) ||
      getFileExtFromPathnameSuffix(pathname) ||
      getFileExtFromPath(pathname);
    const tempDir = `opds-dl-${uniqueId()}`;
    const stagingDir = `${tempDir}/staging`;
    const filename =
      sanitizeDownloadFilename(pathname, ext) ||
      sanitizeDownloadFilename(item.title, ext) ||
      (ext ? `book.${ext}` : 'book');

    // Snapshot existing cloud-backed books before importBook so metaHash dedup
    // clearing uploadedAt cannot cause us to hijack a Readest-Cloud-backed book.
    const uploadedBooksBeforeImport = books.filter((b) => Boolean(b.uploadedAt));
    const uploadedHashesBeforeImport = new Set(uploadedBooksBeforeImport.map((b) => b.hash));
    const uploadedMetaHashesBeforeImport = new Set(
      uploadedBooksBeforeImport.map((b) => b.metaHash).filter((m): m is string => Boolean(m)),
    );
    const uploadedRefsBeforeImport = new Set(uploadedBooksBeforeImport);

    let book: Book | null;
    try {
      await appService.createDir(stagingDir, 'Cache', true);
      let dstFilePath = await appService.resolveFilePath(`${stagingDir}/${filename}`, 'Cache');

      console.log(`[OPDS] downloading "${item.title}" from ${cleanUrl}`);
      const responseHeaders = await downloadFile({
        appService,
        dst: dstFilePath,
        cfp: '',
        url: downloadUrl,
        headers,
        singleThreaded: true,
        skipSslVerification: allowSelfSignedCert,
        onProgress: options?.onProgress,
      });

      const probedFilename = sanitizeDownloadFilename(await probeFilename(responseHeaders), ext);
      if (probedFilename && probedFilename !== filename) {
        const importDir = `${tempDir}/import`;
        await appService.createDir(importDir, 'Cache', true);
        const newFilePath = await appService.resolveFilePath(
          `${importDir}/${probedFilename}`,
          'Cache',
        );
        await appService.copyFile(dstFilePath, 'None', newFilePath, 'None');
        await appService.deleteFile(dstFilePath, 'None');
        dstFilePath = newFilePath;
      }

      book = await appService.importBook(dstFilePath, books);
    } finally {
      await appService.deleteDir(tempDir, 'Cache', true).catch(() => {});
    }
    if (!book) throw new Error(`importBook returned null for ${item.title}`);

    const wasPreviouslyCloudBacked =
      Boolean(book.uploadedAt) ||
      uploadedRefsBeforeImport.has(book) ||
      uploadedHashesBeforeImport.has(book.hash) ||
      Boolean(book.metaHash && uploadedMetaHashesBeforeImport.has(book.metaHash));

    if (item.metadata) {
      applyOPDSMetadata(book, item.metadata);
    }

    if (coverUrl) {
      try {
        await applyOPDSCover({
          appService,
          book,
          coverUrl,
          catalogUrl: catalog.url,
          username: catalog.username ?? '',
          password: catalog.password ?? '',
          customHeaders: normalizeCustomHeaders(catalog.customHeaders),
          allowSelfSignedCert: allowsSelfSignedCertAt(catalog, coverUrl),
        });
      } catch (error) {
        console.warn(`[OPDS] failed to apply the feed cover for "${item.title}":`, error);
      }
    }

    try {
      await upsertOPDSSourceMapping(appService, {
        catalogId: catalogKey,
        sourceUrl: cleanUrl,
        bookHash: book.hash,
      });
    } catch (error) {
      console.error('OPDS sync: failed to update source map:', error);
    }

    if (item.entryId) {
      try {
        await upsertOPDSEntryMapping(appService, {
          catalogId: catalogKey,
          entryId: item.entryId,
          bookHash: book.hash,
        });
      } catch (error) {
        console.error('OPDS sync: failed to update entry map:', error);
      }
    }

    if (entry.attachOpdsSource && !wasPreviouslyCloudBacked) {
      book.opdsSource = buildOpdsSource();
    }

    console.log(`[OPDS] imported "${item.title}"`);
    return { book, downloaded: true };
  };

  entry.promise = run().finally(() => {
    if (inFlightDownloads.get(inFlightKey) === entry) {
      inFlightDownloads.delete(inFlightKey);
    }
  });
  inFlightDownloads.set(inFlightKey, entry);

  return entry.promise;
}
