// Offline-first track resolution for read-along narration (#8659).
//
// When a read-along EPUB (audio-stripped SMIL or paired audiobook) is backed by
// an Audiobookshelf or BookOrbit audiobook that has already been downloaded for
// offline listening, narration plays the local files instead of streaming over
// the network.

import { convertFileSrc } from '@tauri-apps/api/core';
import { stat } from '@tauri-apps/plugin-fs';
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

const isValidTrackTimeline = (track: OfflineNarrationTrackInput): boolean =>
  Boolean(track.contentUrl) &&
  Number.isFinite(track.startOffset) &&
  track.startOffset >= 0 &&
  Number.isFinite(track.duration) &&
  track.duration > 0;

/**
 * Verifies every offline track file still exists on disk and resolves each
 * track into a playable NarrationTrack for the current platform:
 * - iOS / Android: absolute local file path for NativeNarrationPlayer (AVPlayer
 *   / ExoPlayer), avoiding loading large files into WebView memory.
 * - Desktop Tauri: loopback media proxy URL (Range-capable), falling back to
 *   `convertFileSrc` on macOS/Windows or Books-relative paths for `loadTrack`
 *   on Linux (where custom schemes cannot seek). If any track cannot be served
 *   by the proxy on Linux, every track falls back to its Books-relative path so
 *   `MediaOverlayClient` never mixes proxy URLs into `BlobAudioClock`.
 * - Web: Books-relative path for `loadTrack` (OPFS File/Blob).
 *
 * Returns null if any track file is missing, empty, or invalid so the caller
 * can fall back to streaming.
 */
export const resolveOfflineNarrationTracks = async (
  appService: AppService,
  tracks: OfflineNarrationTrackInput[],
): Promise<NarrationTrack[] | null> => {
  try {
    if (tracks.length === 0) return null;

    const isTauri = appService.appPlatform === 'tauri';
    const isMobileNative = appService.isIOSApp || appService.isAndroidApp;
    const isDesktopTauri = isTauri && !appService.isMobileApp;
    const absPaths: string[] = [];

    for (const track of tracks) {
      if (!isValidTrackTimeline(track)) return null;
      if (!(await appService.exists(track.contentUrl, 'Books'))) return null;
      if (isTauri) {
        const absPath = await appService.resolveFilePath(track.contentUrl, 'Books');
        try {
          const info = await stat(absPath);
          if (info.size <= 0) return null;
        } catch {
          return null;
        }
        absPaths.push(absPath);
      } else if (isMobileNative) {
        absPaths.push(await appService.resolveFilePath(track.contentUrl, 'Books'));
      } else {
        absPaths.push('');
      }
    }

    if (isDesktopTauri) {
      const localUrls = await Promise.all(
        tracks.map((track, i) =>
          getLocalMediaUrl(absPaths[i]!, track.mimeType || audioType(track.contentUrl)),
        ),
      );
      const linuxForceBlob = appService.isLinuxApp && localUrls.some((url) => url === null);
      return tracks.map((track, i) => ({
        url: linuxForceBlob
          ? track.contentUrl
          : (localUrls[i] ??
            (appService.isLinuxApp ? track.contentUrl : convertFileSrc(absPaths[i]!))),
        startOffset: track.startOffset,
        duration: track.duration,
      }));
    }

    return tracks.map((track, i) => ({
      url: isMobileNative ? absPaths[i]! : track.contentUrl,
      startOffset: track.startOffset,
      duration: track.duration,
    }));
  } catch {
    return null;
  }
};

/** Loads a local Books-relative offline track as a Blob (Web/OPFS or Linux fallback). */
export const loadOfflineNarrationTrack = async (
  appService: AppService,
  path: string,
): Promise<Blob> => {
  if (appService.appPlatform === 'tauri') {
    const bytes = await appService.readFile(path, 'Books', 'binary');
    return new Blob([bytes], { type: audioType(path) });
  }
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
  try {
    const targetPath = makeAbsFilePath(serverId, itemId);
    const books = await getLibraryBooks(appService);
    const match = books.find(
      (book) => !book.deletedAt && !!book.absDownloadedAt && book.filePath === targetPath,
    );
    if (!match) return null;
    const manifest = await loadAbsOfflineManifest(appService, match.hash);
    if (!manifest || !Array.isArray(manifest.tracks) || manifest.tracks.length === 0) return null;
    for (const track of manifest.tracks) {
      if (!track?.contentUrl || !(await appService.exists(track.contentUrl, 'Books'))) {
        return null;
      }
      if (typeof appService.stats === 'function') {
        try {
          const info = await appService.stats(track.contentUrl, 'Books');
          if (!info || !Number.isFinite(info.size) || info.size <= 0) return null;
        } catch {
          return null;
        }
      }
    }
    return { bookHash: match.hash, manifest };
  } catch {
    return null;
  }
};
