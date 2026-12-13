// Offline-first track resolution for read-along narration (#8659).
//
// When a read-along EPUB (audio-stripped SMIL or paired audiobook) is backed by
// an Audiobookshelf or BookOrbit audiobook that has already been downloaded for
// offline listening, narration plays the local files instead of streaming over
// the network.

import { convertFileSrc } from '@tauri-apps/api/core';
import { loadAbsOfflineManifest, type AbsOfflineManifest } from '@/services/audiobookshelf/offline';
import { audioType } from '@/services/tts/mediaOverlay/MediaOverlayClient';
import type { NarrationTrack } from '@/services/tts/mediaOverlay/MultiTrackNarrationClock';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import { makeAbsFilePath } from '@/utils/audiobook';
import { getLocalMediaUrl } from './mediaProxy';

export interface OfflineNarrationTrackInput {
  startOffset: number;
  duration: number;
  /** Path relative to the Books directory. */
  contentUrl: string;
  mimeType?: string;
}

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
 * Verifies every offline track file still exists on disk and resolves each
 * track into a playable NarrationTrack for the current platform:
 * - iOS / Android: absolute local file path for NativeNarrationPlayer (AVPlayer
 *   / ExoPlayer), avoiding loading large files into WebView memory.
 * - Desktop Tauri: loopback media proxy URL (Range-capable), falling back to
 *   `convertFileSrc` on macOS/Windows or a Books-relative path for `loadTrack`
 *   on Linux (where custom schemes cannot seek).
 * - Web: Books-relative path for `loadTrack` (OPFS File/Blob).
 *
 * Returns null if any track file is missing so the caller can fall back to
 * streaming.
 */
export const resolveOfflineNarrationTracks = async (
  appService: AppService,
  tracks: OfflineNarrationTrackInput[],
): Promise<NarrationTrack[] | null> => {
  if (tracks.length === 0) return null;
  for (const track of tracks) {
    if (!(await appService.exists(track.contentUrl, 'Books'))) return null;
  }

  const isMobileNative = appService.isIOSApp || appService.isAndroidApp;
  const isDesktopTauri = appService.appPlatform === 'tauri' && !appService.isMobileApp;

  return Promise.all(
    tracks.map(async (track) => {
      let url: string;
      if (isMobileNative) {
        url = await appService.resolveFilePath(track.contentUrl, 'Books');
      } else if (isDesktopTauri) {
        const absPath = await appService.resolveFilePath(track.contentUrl, 'Books');
        const localUrl = await getLocalMediaUrl(
          absPath,
          track.mimeType || audioType(track.contentUrl),
        );
        if (localUrl) {
          url = localUrl;
        } else if (appService.isLinuxApp) {
          url = track.contentUrl;
        } else {
          url = convertFileSrc(absPath);
        }
      } else {
        url = track.contentUrl;
      }
      return {
        url,
        startOffset: track.startOffset,
        duration: track.duration,
      };
    }),
  );
};

/** Loads a local Books-relative offline track as a Blob (Web/OPFS or Linux fallback). */
export const loadOfflineNarrationTrack = async (
  appService: AppService,
  path: string,
): Promise<Blob> => {
  return await appService.openFile(path, 'Books');
};

/**
 * Finds a completed, intact offline Audiobookshelf download in the user's
 * library matching `(serverId, itemId)`. Returns null if none exists or any
 * track file is missing.
 */
export const findOfflineAbsManifest = async (
  appService: AppService,
  serverId: string,
  itemId: string,
): Promise<{ bookHash: string; manifest: AbsOfflineManifest } | null> => {
  const targetPath = makeAbsFilePath(serverId, itemId);
  const books = await getLibraryBooks(appService);
  const match = books.find(
    (book) => !book.deletedAt && !!book.absDownloadedAt && book.filePath === targetPath,
  );
  if (!match) return null;
  const manifest = await loadAbsOfflineManifest(appService, match.hash);
  if (!manifest || manifest.tracks.length === 0) return null;
  for (const track of manifest.tracks) {
    if (!(await appService.exists(track.contentUrl, 'Books'))) return null;
  }
  return { bookHash: match.hash, manifest };
};
