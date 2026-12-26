// Offline copies of Audiobookshelf library entries (#6256). An audiobook's
// tracks land in `Books/<hash>/abs-offline/` next to a manifest written last,
// so the manifest's presence means the download finished. An ebook-only
// item's file lands at the book's managed path, which the reader already
// prefers over streaming (resolveBookContentSource).
//
// Files are streamed to `<file>.part` natively and renamed into place, so a
// half-written file is never mistaken for a finished one, and a retry after a
// failure or cancel skips every file that already landed.

import { rename } from '@tauri-apps/plugin-fs';
import type { ABSClient } from '@/services/audiobookshelf/client';
import { createAbsClient } from '@/services/audiobookshelf/createClient';
import { downloadFile } from '@/libs/storage';
import { findABSServerById } from '@/store/absServerStore';
import { getAbsOfflineDir, isAbsEbook, parseAbsFilePath } from '@/utils/audiobook';
import { getLocalBookFilename } from '@/utils/book';
import { makeSafeFilename } from '@/utils/misc';
import { isUnauthorizedDownload, type ProgressHandler } from '@/utils/transfer';
import type { ABSChapter, ABSServer, ABSTrack } from '@/types/audiobookshelf';
import type { AppService } from '@/types/system';
import type { Book } from '@/types/book';
import { allowsSelfSignedCert } from '@/utils/tls';

export interface AbsOfflineManifest {
  itemId: string;
  duration: number;
  chapters: ABSChapter[];
  /** Each track's `contentUrl` is its file path relative to the Books dir. */
  tracks: ABSTrack[];
}

interface OfflineFile {
  /** Server-relative path, e.g. `/api/items/<id>/file/<ino>`. */
  contentPath: string;
  /** Destination relative to the Books dir. */
  path: string;
  size: number;
}

const getManifestPath = (bookHash: string): string => `${getAbsOfflineDir(bookHash)}/manifest.json`;

export const loadAbsOfflineManifest = async (
  appService: AppService,
  bookHash: string,
): Promise<AbsOfflineManifest | null> => {
  try {
    const text = await appService.readFile(getManifestPath(bookHash), 'Books', 'text');
    return JSON.parse(text as string) as AbsOfflineManifest;
  } catch {
    return null;
  }
};

/**
 * Download a file of an item to `dst`, as the listener is signed in now: a
 * refresh (ours or the library sync's) rotates the access token meanwhile.
 */
export const downloadAbsFile = async (input: {
  appService: AppService;
  client: ABSClient;
  server: ABSServer;
  /** Server-relative path, e.g. `/api/items/<id>/file/<ino>`. */
  contentPath: string;
  dst: string;
  /** In one request, so a token that expires meanwhile doesn't fail the rest. */
  singleThreaded?: boolean;
  onProgress?: ProgressHandler;
  signal?: AbortSignal;
}): Promise<Record<string, string>> => {
  const { appService, client, server, contentPath, dst, singleThreaded, onProgress, signal } =
    input;
  const fetchFile = () => {
    const live = findABSServerById(server.id) ?? server;
    return downloadFile({
      appService,
      dst,
      cfp: '',
      url: `${live.url}${contentPath}`,
      headers: { Authorization: `Bearer ${live.accessToken ?? ''}` },
      // Self-hosted servers often use self-signed certificates; follow the
      // server's opt-in like absFetch does.
      skipSslVerification: allowsSelfSignedCert(live),
      singleThreaded,
      onProgress,
      signal,
    });
  };
  try {
    return await fetchFile();
  } catch (error) {
    if (!isUnauthorizedDownload(error)) throw error;
    await client.refreshOrRelogin();
    return await fetchFile();
  }
};

export const downloadAbsForOffline = async (
  appService: AppService,
  book: Book,
  onProgress?: ProgressHandler,
  signal?: AbortSignal,
): Promise<void> => {
  const parsed = parseAbsFilePath(book.filePath);
  const server = parsed ? findABSServerById(parsed.serverId) : undefined;
  if (!parsed || !server) throw new Error('Audiobookshelf server not found');
  const client = createAbsClient(appService, server);
  const item = await client.getItemExpanded(parsed.itemId);

  // A metadata edit drops the ABS mirror until the next library sync.
  const ebook = isAbsEbook(book) || book.absMediaType === 'ebook';
  const tracks = ebook ? [] : (item.media.tracks ?? []);
  const files: OfflineFile[] = ebook
    ? [
        {
          contentPath: `/api/items/${encodeURIComponent(parsed.itemId)}/ebook`,
          path: getLocalBookFilename(book),
          size: item.media.ebookFile?.metadata?.size ?? 0,
        },
      ]
    : tracks.map((track, i) => ({
        contentPath: track.contentUrl,
        // Position, not the server's `index`: nothing from the server shapes a path.
        path: `${getAbsOfflineDir(book.hash)}/${i + 1}-${makeSafeFilename(
          track.metadata?.filename ?? track.title ?? 'track',
        )}`,
        size: track.metadata?.size ?? 0,
      }));
  if (files.length === 0) throw new Error('Nothing to download');

  // The book's folder exists only once its cover was saved, and the native
  // downloader creates no folders.
  await appService.createDir(ebook ? book.hash : getAbsOfflineDir(book.hash), 'Books', true);

  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  let doneBytes = 0;
  for (const file of files) {
    if (signal?.aborted) throw new Error('Download cancelled');
    if (!(await appService.exists(file.path, 'Books'))) {
      const dst = await appService.resolveFilePath(file.path, 'Books');
      await downloadAbsFile({
        appService,
        client,
        server,
        contentPath: file.contentPath,
        dst: `${dst}.part`,
        onProgress: (p) =>
          onProgress?.({
            progress: doneBytes + p.progress,
            total: Math.max(totalBytes, doneBytes + p.total),
            transferSpeed: p.transferSpeed,
          }),
      });
      await rename(`${dst}.part`, dst);
    }
    doneBytes += file.size;
  }
  if (signal?.aborted) throw new Error('Download cancelled');

  if (!ebook) {
    const manifest: AbsOfflineManifest = {
      itemId: parsed.itemId,
      duration: item.media.duration ?? tracks.reduce((sum, track) => sum + track.duration, 0),
      chapters: item.media.chapters ?? [],
      tracks: tracks.map((track, i) => ({ ...track, contentUrl: files[i]!.path })),
    };
    await appService.writeFile(getManifestPath(book.hash), 'Books', JSON.stringify(manifest));
  }
};
