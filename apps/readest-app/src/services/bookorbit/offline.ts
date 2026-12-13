// Offline copies of BookOrbit audiobooks (#8659).
//
// Tracks land in `Books/<bookHash>/bookorbit-offline/` next to a manifest
// written last, so the manifest's presence means the download finished.
// Files are streamed to `<file>.part` natively via `downloadFile` (avoiding
// holding huge audio buffers in WKWebView/WebView memory) and atomically
// renamed into place, so a half-written file is never mistaken for a finished
// one and a retry after failure or cancel skips every file that already landed.

import { rename } from '@tauri-apps/plugin-fs';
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

const getManifestPath = (bookHash: string): string =>
  `${getBookOrbitOfflineDir(bookHash)}/manifest.json`;

const isUnauthorized = (error: unknown): boolean =>
  String(error instanceof Error ? error.message : error).includes('status code 401');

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

const verifyManifestTracksExist = async (
  appService: AppService,
  manifest: BookOrbitOfflineManifest,
): Promise<boolean> => {
  if (manifest.tracks.length === 0) return false;
  for (const track of manifest.tracks) {
    if (!(await appService.exists(track.contentUrl, 'Books'))) return false;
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

export const downloadBookOrbitForOffline = async (
  appService: AppService,
  bookHash: string,
  bookId: number,
  onProgress?: ProgressHandler,
  signal?: AbortSignal,
): Promise<BookOrbitOfflineManifest> => {
  const client = createBookOrbitClient();
  if (!client) throw new Error('BookOrbit server not found');

  const manifest = await client.getManifest(bookId);
  const tracks = manifestTracks(manifest);
  const chapters = manifestChapters(manifest);
  const assetIds = manifestAssetIds(manifest);
  const orderedAssets = [...manifest.assets].sort((a, b) => a.sequence - b.sequence);
  if (tracks.length === 0) throw new Error('Nothing to download');

  // Ensure a bearer token is minted before the native downloader runs.
  if (!client.accessToken) {
    await client.refreshAccessToken();
  }

  const offlineDir = getBookOrbitOfflineDir(bookHash);
  const files: OfflineTrackFile[] = tracks.map((track, i) => {
    const asset = orderedAssets[i]!;
    const rawExt = makeSafeFilename(asset.format || 'mp3').replace(/[^a-zA-Z0-9]/g, '');
    const ext = rawExt || 'mp3';
    // Position-prefixed sanitized assetId: nothing from the server can escape the directory.
    const safeId = makeSafeFilename(asset.assetId || 'track').replace(/\.{2,}/g, '_');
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

  for (const file of files) {
    if (signal?.aborted) throw new Error('Download cancelled');
    if (!(await appService.exists(file.path, 'Books'))) {
      const dst = await appService.resolveFilePath(file.path, 'Books');
      const partRelPath = `${file.path}.part`;
      const fetchFile = () =>
        downloadFile({
          appService,
          dst: `${dst}.part`,
          cfp: '',
          url: `${client.serverUrl}${file.contentPath}`,
          headers: {
            ...customHeaders,
            ...(client.accessToken ? { Authorization: `Bearer ${client.accessToken}` } : {}),
          },
          skipSslVerification: client.allowSelfSignedCert,
          onProgress: (p) =>
            onProgress?.({
              progress: doneBytes + p.progress,
              total: Math.max(totalBytes, doneBytes + p.total),
              transferSpeed: p.transferSpeed,
            }),
        });
      try {
        try {
          await fetchFile();
        } catch (error) {
          if (!isUnauthorized(error)) throw error;
          await client.refreshAccessToken();
          await fetchFile();
        }
        await rename(`${dst}.part`, dst);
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

export const removeBookOrbitOffline = async (
  appService: Pick<AppService, 'exists' | 'deleteDir'>,
  bookHash: string,
): Promise<void> => {
  const dir = getBookOrbitOfflineDir(bookHash);
  if (await appService.exists(dir, 'Books')) {
    await appService.deleteDir(dir, 'Books', true);
  }
};
