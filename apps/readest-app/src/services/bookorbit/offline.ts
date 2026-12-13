// Offline copies of BookOrbit audiobooks (#8659).
//
// Tracks land in `Books/<bookHash>/bookorbit-offline/` next to a manifest
// written last, so the manifest's presence means the download finished.
// Files are streamed to `<file>.<attempt>.part` natively via `downloadFile`
// (avoiding holding huge audio buffers in WKWebView/WebView memory) and
// atomically renamed into place, so a half-written file is never mistaken for a
// finished one and a retry after failure or cancel skips every file that
// already landed.

import { rename, stat } from '@tauri-apps/plugin-fs';
import { downloadFile } from '@/libs/storage';
import { useLibraryStore } from '@/store/libraryStore';
import type { ABSChapter, ABSTrack } from '@/types/audiobookshelf';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import { getBookOrbitOfflineDir } from '@/utils/audiobook';
import { normalizeCustomHeaders } from '@/utils/customHeaders';
import { makeSafeFilename } from '@/utils/misc';
import type { ProgressHandler } from '@/utils/transfer';
import { makeBookOrbitAudioFilePath } from './audiobookId';
import { createBookOrbitClient } from './createClient';
import { manifestAssetIds, manifestChapters, manifestTracks } from './manifest';

export interface BookOrbitOfflineManifest {
  bookId: number;
  revision: string;
  duration: number;
  chapters: ABSChapter[];
  /** Asset ids in the same order as `tracks`, for playback-state sync. */
  assetIds: string[];
  /** Each track's `contentUrl` is its file path relative to the Books dir. */
  tracks: ABSTrack[];
}

interface OfflineTrackFile {
  /** Server-relative path, e.g. `/api/v1/audiobooks/:id/assets/:assetId/content`. */
  contentPath: string;
  /** Destination relative to the Books dir. */
  path: string;
  size: number;
}

const NETWORK_TIMEOUT_MS = 30_000;
const MAX_SAFE_ID_BYTES = 120;
const MAX_EXT_CHARS = 16;

const inFlightDownloads = new Map<string, Promise<BookOrbitOfflineManifest>>();

const getManifestPath = (bookHash: string): string =>
  `${getBookOrbitOfflineDir(bookHash)}/manifest.json`;

const isUnauthorized = (error: unknown): boolean =>
  String(error instanceof Error ? error.message : error).includes('status code 401');

const truncateUtf8 = (value: string, maxBytes: number): string => {
  const encoder = new TextEncoder();
  if (encoder.encode(value).length <= maxBytes) return value;
  let out = '';
  let used = 0;
  for (const ch of value) {
    const bytes = encoder.encode(ch).length;
    if (used + bytes > maxBytes) break;
    out += ch;
    used += bytes;
  }
  return out;
};

const parseContentLength = (headers: Record<string, string> | undefined): number | null => {
  if (!headers) return null;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === 'content-length') {
      const parsed = Number.parseInt(value.trim(), 10);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    }
  }
  return null;
};

const withTimeoutAndAbort = <T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> => {
  if (signal?.aborted) {
    return Promise.reject(new Error('Download cancelled'));
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const race = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Request timed out')), timeoutMs);
    if (signal) {
      onAbort = () => reject(new Error('Download cancelled'));
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
  return Promise.race([promise, race]).finally(() => {
    clearTimeout(timer);
    if (signal && onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  });
};

export const loadBookOrbitOfflineManifest = async (
  appService: AppService,
  bookHash: string,
): Promise<BookOrbitOfflineManifest | null> => {
  try {
    const text = await appService.readFile(getManifestPath(bookHash), 'Books', 'text');
    const parsed = JSON.parse(text as string) as BookOrbitOfflineManifest;
    if (!parsed || typeof parsed.bookId !== 'number' || !Array.isArray(parsed.tracks)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
};

const hasValidLocalTrackFile = async (appService: AppService, path: string): Promise<boolean> => {
  if (!path || !(await appService.exists(path, 'Books'))) return false;
  if (typeof appService.stats === 'function') {
    try {
      const info = await appService.stats(path, 'Books');
      if (!info || !Number.isFinite(info.size) || info.size <= 0) return false;
    } catch {
      return false;
    }
  }
  return true;
};

export const verifyManifestTracksExist = async (
  appService: AppService,
  manifest: BookOrbitOfflineManifest,
): Promise<boolean> => {
  if (!Array.isArray(manifest.tracks) || manifest.tracks.length === 0) return false;
  for (const track of manifest.tracks) {
    if (!(await hasValidLocalTrackFile(appService, track?.contentUrl))) return false;
  }
  return true;
};

const getLibraryBooks = async (appService: AppService): Promise<Book[]> => {
  const { library, libraryLoaded } = useLibraryStore.getState();
  if (libraryLoaded || library.length > 0) return library;
  if (typeof appService.loadLibraryBooks === 'function') {
    try {
      return await appService.loadLibraryBooks();
    } catch {
      return [];
    }
  }
  return [];
};

/**
 * Finds a completed, intact offline copy of BookOrbit book `bookId`.
 * Checks `preferredBookHash` first (e.g. a paired EPUB's own directory), then
 * checks any standalone BookOrbit audiobook in the library with the same bookId.
 */
export const findBookOrbitOfflineManifest = async (
  appService: AppService,
  bookId: number,
  preferredBookHash?: string | null,
): Promise<{ bookHash: string; manifest: BookOrbitOfflineManifest } | null> => {
  const candidates: string[] = [];
  if (preferredBookHash) candidates.push(preferredBookHash);

  const targetPath = makeBookOrbitAudioFilePath(bookId);
  const books = await getLibraryBooks(appService);
  for (const book of books) {
    if (!book.deletedAt && book.filePath === targetPath && !candidates.includes(book.hash)) {
      candidates.push(book.hash);
    }
  }

  for (const bookHash of candidates) {
    const manifest = await loadBookOrbitOfflineManifest(appService, bookHash);
    if (
      manifest &&
      manifest.bookId === bookId &&
      (await verifyManifestTracksExist(appService, manifest))
    ) {
      return { bookHash, manifest };
    }
  }
  return null;
};

const runDownloadBookOrbitForOffline = async (
  appService: AppService,
  bookHash: string,
  bookId: number,
  onProgress?: ProgressHandler,
  signal?: AbortSignal,
): Promise<BookOrbitOfflineManifest> => {
  if (signal?.aborted) throw new Error('Download cancelled');

  const client = createBookOrbitClient();
  if (!client) throw new Error('BookOrbit server not found');

  const manifest = await withTimeoutAndAbort(
    client.getManifest(bookId),
    NETWORK_TIMEOUT_MS,
    signal,
  );
  if (signal?.aborted) throw new Error('Download cancelled');

  const tracks = manifestTracks(manifest);
  const chapters = manifestChapters(manifest);
  const assetIds = manifestAssetIds(manifest);
  const orderedAssets = [...manifest.assets].sort((a, b) => a.sequence - b.sequence);
  if (tracks.length === 0) throw new Error('Nothing to download');

  // Ensure a bearer token is minted before the native downloader runs.
  if (!client.accessToken) {
    await withTimeoutAndAbort(client.refreshAccessToken(), NETWORK_TIMEOUT_MS, signal);
    if (signal?.aborted) throw new Error('Download cancelled');
  }

  const offlineDir = getBookOrbitOfflineDir(bookHash);
  const existing = await loadBookOrbitOfflineManifest(appService, bookHash);
  if (existing && existing.revision !== manifest.revision) {
    await removeBookOrbitOffline(appService, bookHash);
  }

  const files: OfflineTrackFile[] = tracks.map((track, i) => {
    const asset = orderedAssets[i]!;
    const rawExt = makeSafeFilename(asset.format || 'mp3')
      .replace(/[^a-zA-Z0-9]/g, '')
      .slice(0, MAX_EXT_CHARS);
    const ext = rawExt || 'mp3';
    // Position-prefixed sanitized assetId capped in UTF-8 bytes so the final
    // staging filename stays well under filesystem 255-byte limits.
    const safeId =
      truncateUtf8(
        makeSafeFilename(asset.assetId || '').replace(/\.{2,}/g, '_'),
        MAX_SAFE_ID_BYTES,
      ) || 'track';
    const filename = `${i + 1}-${safeId}.${ext}`;
    return {
      contentPath: track.contentUrl,
      path: `${offlineDir}/${filename}`,
      size: asset.sizeBytes ?? track.metadata?.size ?? 0,
    };
  });

  await appService.createDir(offlineDir, 'Books', true);

  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  let doneBytes = 0;
  const customHeaders = normalizeCustomHeaders(client.server.customHeaders);
  const attemptId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  for (const file of files) {
    if (signal?.aborted) throw new Error('Download cancelled');
    if (!(await hasValidLocalTrackFile(appService, file.path))) {
      const dst = await appService.resolveFilePath(file.path, 'Books');
      const partSuffix = `.${attemptId}.part`;
      const partRelPath = `${file.path}${partSuffix}`;
      const partDst = `${dst}${partSuffix}`;
      const fetchFile = () =>
        downloadFile({
          appService,
          dst: partDst,
          cfp: '',
          url: `${client.serverUrl}${file.contentPath}`,
          headers: {
            ...customHeaders,
            ...(client.accessToken ? { Authorization: `Bearer ${client.accessToken}` } : {}),
          },
          skipSslVerification: client.allowSelfSignedCert,
          onProgress: (p) => {
            if (signal?.aborted) return;
            onProgress?.({
              progress: doneBytes + p.progress,
              total: Math.max(totalBytes, doneBytes + p.total),
              transferSpeed: p.transferSpeed,
            });
          },
        });
      try {
        let responseHeaders: Record<string, string> | undefined;
        try {
          responseHeaders = await fetchFile();
        } catch (error) {
          if (!isUnauthorized(error)) throw error;
          if (signal?.aborted) throw new Error('Download cancelled');
          const previousToken = client.accessToken;
          await withTimeoutAndAbort(client.refreshAccessToken(), NETWORK_TIMEOUT_MS, signal);
          if (!client.accessToken || client.accessToken === previousToken) {
            throw error;
          }
          if (signal?.aborted) throw new Error('Download cancelled');
          responseHeaders = await fetchFile();
        }
        if (signal?.aborted) throw new Error('Download cancelled');
        if (appService.appPlatform === 'tauri') {
          const info = await stat(partDst);
          if (info.size <= 0) {
            throw new Error(`Downloaded track is empty: ${file.path}`);
          }
          const expectedBytes =
            parseContentLength(responseHeaders) ?? (file.size > 0 ? file.size : null);
          if (expectedBytes !== null && info.size !== expectedBytes) {
            throw new Error(
              `Downloaded track size mismatch for ${file.path}: expected ${expectedBytes} bytes, got ${info.size}`,
            );
          }
        }
        await rename(partDst, dst);
      } catch (error) {
        if (typeof appService.deleteFile === 'function') {
          await appService.deleteFile(partRelPath, 'Books').catch(() => {});
        }
        throw error;
      }
    }
    doneBytes += file.size;
  }

  if (signal?.aborted) throw new Error('Download cancelled');

  const duration = tracks.reduce((sum, track) => sum + track.duration, 0);
  const offlineManifest: BookOrbitOfflineManifest = {
    bookId,
    revision: manifest.revision,
    duration,
    chapters,
    assetIds,
    tracks: tracks.map((track, i) => ({ ...track, contentUrl: files[i]!.path })),
  };
  await appService.writeFile(getManifestPath(bookHash), 'Books', JSON.stringify(offlineManifest));
  return offlineManifest;
};

export const downloadBookOrbitForOffline = async (
  appService: AppService,
  bookHash: string,
  bookId: number,
  onProgress?: ProgressHandler,
  signal?: AbortSignal,
): Promise<BookOrbitOfflineManifest> => {
  if (signal?.aborted) throw new Error('Download cancelled');
  const existing = inFlightDownloads.get(bookHash);
  if (existing) return existing;

  const promise = runDownloadBookOrbitForOffline(appService, bookHash, bookId, onProgress, signal);
  inFlightDownloads.set(bookHash, promise);
  try {
    return await promise;
  } finally {
    inFlightDownloads.delete(bookHash);
  }
};

export const removeBookOrbitOffline = async (
  appService: Pick<AppService, 'exists' | 'deleteDir'>,
  bookHash: string,
): Promise<void> => {
  const dir = getBookOrbitOfflineDir(bookHash);
  if (await appService.exists(dir, 'Books')) {
    await appService.deleteDir(dir, 'Books', true);
  }
};
