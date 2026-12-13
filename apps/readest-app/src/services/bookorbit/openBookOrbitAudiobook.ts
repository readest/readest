// Opens a playback session for a BookOrbit audiobook (#6224, #8659).
//
// When a locally downloaded offline copy exists (`bookorbit-offline/`), tracks
// and chapters load straight from disk so playback works offline and uses
// NativeAudiobookClock on iOS/Android (avoiding WKWebView OOM on long M4Bs).
//
// Otherwise, the manifest supplies ordered tracks, real durations, and real
// chapters in one request. Where the loopback media proxy is available the
// tracks stream through it (`Range` works); elsewhere BlobAudioClock fetches
// one whole track at a time through the client and releases the previous one.
import { convertFileSrc } from '@tauri-apps/api/core';
import { BlobAudioClock, HtmlAudioClock } from '@/services/audiobook/AudiobookClock';
import { AudiobookController } from '@/services/audiobook/AudiobookController';
import type { AudiobookSource } from '@/services/audiobook/AudiobookController';
import { getLocalMediaUrl } from '@/services/audiobook/mediaProxy';
import { NativeAudiobookClock } from '@/services/audiobook/NativeAudiobookClock';
import { isTauriAppPlatform } from '@/services/environment';
import { ttsSessionManager } from '@/services/tts/TTSSessionManager';
import type { TTSMediaBridgeMeta } from '@/services/tts/ttsMediaBridge';
import { useLibraryStore } from '@/store/libraryStore';
import type { ABSChapter, ABSTrack } from '@/types/audiobookshelf';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import { getOSPlatform, uniqueId } from '@/utils/misc';
import { parseBookOrbitAudioFilePath } from './audiobookId';
import { createBookOrbitClient } from './createClient';
import { openBookOrbitMediaProxy } from './mediaProxy';
import {
  assetPositionFromGlobal,
  globalFromAssetPosition,
  manifestAssetIds,
  manifestChapters,
  manifestTracks,
} from './manifest';
import { findBookOrbitOfflineManifest } from './offline';

export interface BookOrbitAudiobookSession {
  bookKey: string;
  controller: AudiobookController;
}

/** Matches the ABS syncer: keep the row live in the store, write to disk rarely. */
const PERSIST_THROTTLE_MS = 15000;

/** Bound server position fetch when playing an offline download. */
const OFFLINE_SESSION_TIMEOUT_MS = 5000;

const isAndroidTauri = (): boolean => isTauriAppPlatform() && getOSPlatform() === 'android';
const isLinuxTauri = (): boolean => isTauriAppPlatform() && getOSPlatform() === 'linux';

const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

/**
 * Record the book's length on its library row.
 *
 * The shelf reads `book.duration` (see BookItem), not `progress[1]`. A
 * streaming stub is created before its tracks are known, so without this the
 * row has no length: unplayed it showed nothing, and once playback wrote a
 * position it rendered "-0:00" while the player showed the real remaining
 * time.
 */
const recordDuration = (appService: AppService, bookHash: string, duration: number): void => {
  const { library, setLibrary } = useLibraryStore.getState();
  const idx = library.findIndex((b) => b.hash === bookHash);
  if (idx === -1 || library[idx]!.duration === duration) return;
  const newLibrary = library.slice();
  newLibrary[idx] = { ...library[idx]!, duration };
  setLibrary(newLibrary);
  Promise.resolve(appService.saveLibraryBooks(newLibrary)).catch(console.warn);
};

const makeProgressSaver = (appService: AppService, bookHash: string, duration: number) => {
  let lastPersistAt = 0;
  return (positionSec: number, force: boolean): void => {
    const { library, setLibrary } = useLibraryStore.getState();
    const idx = library.findIndex((b) => b.hash === bookHash);
    if (idx === -1) return;
    const now = Date.now();
    const progress: [number, number] = [Math.round(positionSec), Math.round(duration)];
    const newLibrary = library.slice();
    newLibrary[idx] = { ...library[idx]!, progress, updatedAt: now };
    setLibrary(newLibrary);
    if (force || now - lastPersistAt >= PERSIST_THROTTLE_MS) {
      lastPersistAt = now;
      Promise.resolve(appService.saveLibraryBooks(newLibrary)).catch(console.warn);
    }
  };
};

/**
 * Where to resume. The server's position wins when it has one: BookOrbit's own
 * player writes there too, and sharing it is the point of using this API. A
 * book parked at its end replays from the start, the same rule the OPDS path
 * uses -- resuming past the last track ends the session the instant it opens.
 */
const resolveStartAt = (serverPositionSec: number, book: Book, duration: number): number => {
  const local = book.progress?.[0] ?? 0;
  const position = serverPositionSec > 0 ? serverPositionSec : local;
  if (position <= 0) return 0;
  return duration > 0 && position >= duration - 1 ? 0 : position;
};

export const openBookOrbitAudiobookSession = async (input: {
  appService: AppService;
  book: Book;
}): Promise<BookOrbitAudiobookSession | null> => {
  const { appService, book } = input;
  const bookId = parseBookOrbitAudioFilePath(book.filePath);
  if (bookId === null) return null;

  const existing = ttsSessionManager.getSessionByHash(book.hash);
  if (existing && existing.controller.kind === 'audiobook' && !existing.controller.terminated) {
    return { bookKey: existing.bookKey, controller: existing.controller as AudiobookController };
  }

  const offline = await findBookOrbitOfflineManifest(appService, bookId, book.hash);
  const client = createBookOrbitClient();
  if (!offline && !client) return null;

  let tracks: ABSTrack[];
  let chapters: ABSChapter[];
  let assetIds: string[];
  let manifestRevision: string;
  let title = book.title;
  let author = book.author;

  if (offline) {
    tracks = await Promise.all(
      offline.manifest.tracks.map(async (track) => ({
        ...track,
        contentUrl: await appService.resolveFilePath(track.contentUrl, 'Books'),
      })),
    );
    chapters = offline.manifest.chapters;
    assetIds = offline.manifest.assetIds;
    manifestRevision = offline.manifest.revision;
  } else {
    const manifest = await client!.getManifest(bookId);
    tracks = manifestTracks(manifest);
    chapters = manifestChapters(manifest);
    assetIds = manifestAssetIds(manifest);
    manifestRevision = manifest.revision;
    title = manifest.book.title || book.title;
    author = manifest.book.authors.join(' & ') || book.author;
  }

  if (tracks.length === 0) return null;

  const totalDuration = offline
    ? offline.manifest.duration
    : tracks.reduce((sum, track) => sum + track.duration, 0);

  // Best effort: a server without a stored position, or an unreachable one,
  // just means we fall back to the local progress.
  let serverPositionSec = 0;
  let baseRevision = 0;
  if (client) {
    try {
      const fetchState = client.getPlaybackState(bookId);
      const state = offline
        ? await withTimeout(fetchState, OFFLINE_SESSION_TIMEOUT_MS)
        : await fetchState;
      if (state?.assetId) {
        // The stored position is an offset *within one asset*, not into the
        // book, so it has to be placed on the timeline before it means anything.
        serverPositionSec =
          globalFromAssetPosition(tracks, assetIds, state.assetId, state.positionMs ?? 0) ?? 0;
      }
      baseRevision = state?.revision ?? 0;
    } catch {
      serverPositionSec = 0;
    }
  }

  // Push the position back so BookOrbit's own player (and anything else
  // reading it) resumes where Readest left off. `baseRevision` is the server's
  // concurrency check: it rejects a write based on a position someone else has
  // already superseded, and we re-read rather than clobbering theirs.
  let pushInFlight = false;
  // The position that arrived while a write was in flight. Dropping it is fine
  // for a tick (another follows a second later) but not for the pause or end
  // that stops playback: nothing comes after it, so the server would keep a
  // position from seconds earlier.
  let queuedPosition: number | null = null;
  const pushPosition = async (positionSec: number): Promise<void> => {
    if (!client) return;
    if (pushInFlight) {
      queuedPosition = positionSec;
      return;
    }
    const at = assetPositionFromGlobal(tracks, assetIds, positionSec);
    if (!at) return;
    pushInFlight = true;
    try {
      const written = await client.putPlaybackState(bookId, {
        ...at,
        capturedAt: new Date().toISOString(),
        operationId: crypto.randomUUID(),
        baseRevision,
        manifestRevision,
      });
      baseRevision = (written as { revision?: number })?.revision ?? baseRevision + 1;
    } catch {
      // A rejected write means someone else moved the position; take theirs.
      try {
        baseRevision = (await client.getPlaybackState(bookId))?.revision ?? baseRevision;
      } catch {
        // Offline: keep the local position and try again on the next tick.
      }
    } finally {
      pushInFlight = false;
    }
    if (queuedPosition !== null) {
      const next = queuedPosition;
      queuedPosition = null;
      await pushPosition(next);
    }
  };

  const mimeByUrl = new Map(tracks.map((track) => [track.contentUrl, track.mimeType]));
  const streamUrl = offline || !client ? null : await openBookOrbitMediaProxy(client);
  recordDuration(appService, book.hash, totalDuration);
  const saveProgress = makeProgressSaver(appService, book.hash, totalDuration);

  // Offline playback mirrors openAudiobook.ts: iOS and Android use the native
  // clock directly from file paths (avoiding WKWebView OOM on iOS and Android's
  // custom-scheme seek limitation). On desktop Tauri, prefer the loopback media
  // proxy so large M4Bs stream and seek cleanly (#6848), falling back to
  // convertFileSrc (macOS/Windows) or BlobAudioClock (Linux) if unavailable.
  const nativeClock = !!offline && (appService.isIOSApp || isAndroidTauri());
  let offlineProxyUrls: Map<string, string> | null = null;
  if (offline && !nativeClock && isTauriAppPlatform()) {
    const resolved = await Promise.all(
      tracks.map((track) => getLocalMediaUrl(track.contentUrl, track.mimeType || 'audio/mpeg')),
    );
    if (resolved.every((url): url is string => url !== null)) {
      offlineProxyUrls = new Map(tracks.map((track, i) => [track.contentUrl, resolved[i]!]));
    }
  }
  const offlineBlobClock = !!offline && !nativeClock && !offlineProxyUrls && isLinuxTauri();

  const source: AudiobookSource = {
    itemId: String(bookId),
    title,
    author,
    tracks,
    chapters,
    resolveUrl: offline
      ? (path: string) =>
          offlineProxyUrls?.get(path) ??
          (nativeClock || offlineBlobClock ? path : convertFileSrc(path))
      : (contentPath: string) => streamUrl?.(contentPath) ?? contentPath,
    startAt: resolveStartAt(serverPositionSec, book, totalDuration),
  };

  const clock = nativeClock
    ? new NativeAudiobookClock()
    : offlineBlobClock
      ? new BlobAudioClock(async (path) => {
          const bytes = await appService.readFile(path, 'None', 'binary');
          return new Blob([bytes], {
            type: mimeByUrl.get(path) ?? 'audio/mpeg',
          });
        })
      : offline || streamUrl
        ? new HtmlAudioClock()
        : new BlobAudioClock(async (contentPath) => {
            const res = await client!.fetchAsset(contentPath);
            if (!res.ok) throw new Error(`BookOrbit asset fetch failed: ${res.status}`);
            return new Blob([await res.arrayBuffer()], {
              type: mimeByUrl.get(contentPath) ?? 'audio/mpeg',
            });
          });

  const controller = new AudiobookController(source, clock, {
    onTick: (position) => {
      saveProgress(position, false);
      void pushPosition(position);
    },
    onSeek: (position) => saveProgress(position, false),
    onPause: (position) => {
      saveProgress(position, true);
      void pushPosition(position);
    },
    onEnd: (position) => {
      saveProgress(position, true);
      void pushPosition(position);
    },
  });

  const bookKey = `${book.hash}-${uniqueId()}`;
  const meta: TTSMediaBridgeMeta = {
    bookKey,
    title: source.title,
    author: source.author,
    coverImageUrl: book.coverImageUrl ?? null,
    metadataMode: 'chapter',
    ownsAudioFocus: nativeClock,
    getSectionLabel: () => controller.getCurrentChapter()?.title,
  };
  ttsSessionManager.claim(bookKey, controller, meta);

  return { bookKey, controller };
};
