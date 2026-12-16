// Offline-first track resolution for read-along narration (#8659).

import { convertFileSrc } from '@tauri-apps/api/core';
import { stat } from '@tauri-apps/plugin-fs';
import { loadAbsOfflineManifest, type AbsOfflineManifest } from '@/services/audiobookshelf/offline';
import { audioType } from '@/services/tts/mediaOverlay/MediaOverlayClient';
import type { NarrationTrack } from '@/services/tts/mediaOverlay/MultiTrackNarrationClock';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book, PairedAudiobook } from '@/types/book';
import type { AppService } from '@/types/system';
import { makeAbsFilePath } from '@/utils/audiobook';
import { getLocalMediaUrl } from './mediaProxy';

export interface OfflineNarrationTrackInput {
  startOffset: number;
  duration: number;
  // Path relative to the Books directory.
  contentUrl: string;
  mimeType?: string;
}

export interface OfflineNarrationManifest {
  duration: number;
  chapters?: { start: number }[];
  tracks: OfflineNarrationTrackInput[];
}

export type OfflineNarrationSource = NonNullable<PairedAudiobook['source']>;

export interface OfflineProviderResolver {
  findManifest: (
    appService: AppService,
    source: OfflineNarrationSource,
    bookHash?: string,
  ) => Promise<OfflineNarrationManifest | null>;
}

const providerResolvers = new Map<OfflineNarrationSource['kind'], OfflineProviderResolver>();

// Extension hook so remote audiobook providers (e.g. BookOrbit) can register
// offline manifest lookup without coupling this layer to provider downloads.
export const registerOfflineNarrationProvider = (
  kind: OfflineNarrationSource['kind'],
  resolver: OfflineProviderResolver | null,
): void => {
  if (resolver) providerResolvers.set(kind, resolver);
  else providerResolvers.delete(kind);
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

const isValidTrackTimeline = (track: OfflineNarrationTrackInput): boolean =>
  Boolean(track?.contentUrl) &&
  Number.isFinite(track.startOffset) &&
  track.startOffset >= 0 &&
  Number.isFinite(track.duration) &&
  track.duration > 0;

const hasValidManifestShape = (
  manifest: { duration?: number; chapters?: unknown; tracks?: OfflineNarrationTrackInput[] } | null,
): boolean =>
  !!manifest &&
  Number.isFinite(manifest.duration) &&
  (manifest.duration as number) > 0 &&
  (manifest.chapters === undefined || Array.isArray(manifest.chapters)) &&
  Array.isArray(manifest.tracks) &&
  manifest.tracks.length > 0;

const hasIntactTrackFiles = async (
  appService: AppService,
  tracks: OfflineNarrationTrackInput[],
): Promise<boolean> => {
  for (const track of tracks) {
    if (!isValidTrackTimeline(track)) return false;
    if (!(await appService.exists(track.contentUrl, 'Books'))) return false;
    if (typeof appService.stats === 'function') {
      try {
        const info = await appService.stats(track.contentUrl, 'Books');
        if (!info || !Number.isFinite(info.size) || info.size <= 0) return false;
      } catch {
        return false;
      }
    }
  }
  return true;
};

export const findOfflineProviderManifest = async (
  appService: AppService,
  source: OfflineNarrationSource,
  bookHash?: string,
): Promise<OfflineNarrationManifest | null> => {
  const resolver = providerResolvers.get(source.kind);
  if (!resolver) return null;
  try {
    const manifest = await resolver.findManifest(appService, source, bookHash);
    if (!hasValidManifestShape(manifest)) return null;
    if (!(await hasIntactTrackFiles(appService, manifest!.tracks))) return null;
    return manifest;
  } catch {
    return null;
  }
};

// Verifies offline tracks exist and are non-empty, then maps them per platform
// (file:// for mobile native, loopback proxy / convertFileSrc on desktop Tauri,
// uniform Books-relative paths on Linux proxy failure or Web). Returns null on
// any missing/empty/invalid track so callers fall back to streaming.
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
      } else {
        if (typeof appService.stats === 'function') {
          try {
            const info = await appService.stats(track.contentUrl, 'Books');
            if (!info || !Number.isFinite(info.size) || info.size <= 0) return null;
          } catch {
            return null;
          }
        }
        absPaths.push(
          isMobileNative ? await appService.resolveFilePath(track.contentUrl, 'Books') : '',
        );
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
      url: isMobileNative ? `file://${absPaths[i]!}` : track.contentUrl,
      startOffset: track.startOffset,
      duration: track.duration,
    }));
  } catch {
    return null;
  }
};

// Loads a local Books-relative offline track as a Blob (Web/OPFS or Linux fallback).
export const loadOfflineNarrationTrack = async (
  appService: AppService,
  path: string,
): Promise<Blob> => {
  if (appService.appPlatform === 'tauri') {
    const bytes = await appService.readFile(path, 'Books', 'binary');
    return new Blob([bytes], { type: audioType(path) });
  }
  const blob = await appService.openFile(path, 'Books');
  return blob.type ? blob : new Blob([blob], { type: audioType(path) });
};

// Finds an intact offline ABS download in the library matching (serverId, itemId).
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
    if (!hasValidManifestShape(manifest)) return null;
    if (!(await hasIntactTrackFiles(appService, manifest!.tracks))) return null;
    return { bookHash: match.hash, manifest: manifest! };
  } catch {
    return null;
  }
};
