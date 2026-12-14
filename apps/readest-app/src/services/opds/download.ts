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
import { uniqueId } from '@/utils/misc';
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

const getFileExtFromPathnameSuffix = (pathname: string): string => {
  const segment = pathname.split('/').pop() ?? '';
  const dotIdx = segment.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === segment.length - 1) return '';
  const candidate = segment.slice(dotIdx + 1).toLowerCase();
  return (Object.values(EXTS) as string[]).includes(candidate) ? candidate : '';
};

const sanitizeProbedFilename = (raw: string | null | undefined): string | null => {
  if (!raw) return null;
  // Take only the final path segment and strip path separators, null bytes, and control chars.
  const base = raw
    .split(/[/\\]/)
    .pop()
    ?.replace(/[\x00-\x1f\x7f]/g, '')
    .trim();
  if (!base || base === '.' || base === '..') return null;
  return base;
};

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
  const catalogKey = getOPDSCatalogKey(catalog);
  const coverUrl = item.coverHref
    ? (resolveSafeHttpURL(item.coverHref, item.baseURL) ?? undefined)
    : undefined;

  const buildOpdsSource = (): OPDSBookSource => ({
    catalogId: catalogKey,
    catalogName: catalog.name,
    entryId: item.entryId,
    acquisitionUrl: url,
    mimeType: item.mimeType,
    coverUrl,
    updated: item.updated,
    virtual: false,
  });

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
          sourceUrls: [url],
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
      console.log(`[OPDS] "${item.title}" already imported for this source — skipping re-download`);
      if (options?.attachOpdsSource && !existing.opdsSource && !existing.uploadedAt) {
        existing.opdsSource = buildOpdsSource();
      }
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
      return { book: existing, downloaded: false };
    }
  }

  const sameOrigin = isSameOriginAsCatalog(url, catalog.url);
  const username = sameOrigin ? (catalog.username ?? '') : '';
  const password = sameOrigin ? (catalog.password ?? '') : '';
  const customHeaders = sameOrigin ? normalizeCustomHeaders(catalog.customHeaders) : {};
  const allowSelfSignedCert = allowsSelfSignedCertAt(catalog, url);
  const useProxy = needsProxy(url);

  const downloadUrl = useProxy ? getProxiedURL(url, true, customHeaders) : url;
  const headers: Record<string, string> = {
    'User-Agent': READEST_OPDS_USER_AGENT,
    Accept: '*/*',
    ...(!useProxy ? customHeaders : {}),
  };

  if (username || password) {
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
  const rawPathname = new URL(url).pathname;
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
  const pathBase = sanitizeProbedFilename(pathname);
  const fallbackBase = pathBase || sanitizeProbedFilename(item.title) || 'book';
  const filename =
    ext && !fallbackBase.toLowerCase().endsWith(`.${ext.toLowerCase()}`)
      ? `${fallbackBase}.${ext}`
      : fallbackBase;
  await appService.createDir(stagingDir, 'Cache', true);
  let dstFilePath = await appService.resolveFilePath(`${stagingDir}/${filename}`, 'Cache');

  let book: Book | null;
  try {
    console.log(`[OPDS] downloading "${item.title}" from ${url}`);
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

    const probedFilename = sanitizeProbedFilename(await probeFilename(responseHeaders));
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

  if (options?.attachOpdsSource && !book.opdsSource && !book.uploadedAt) {
    book.opdsSource = buildOpdsSource();
  }

  try {
    await upsertOPDSSourceMapping(appService, {
      catalogId: catalogKey,
      sourceUrl: url,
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

  console.log(`[OPDS] imported "${item.title}"`);
  return { book, downloaded: true };
}
