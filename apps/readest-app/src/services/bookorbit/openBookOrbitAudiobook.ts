// Opens a playback session for a BookOrbit audiobook (#6224).
//
// Everything the generic OPDS path has to work for, the manifest supplies in
// one request: ordered tracks, real durations, real chapters. Nothing is
// downloaded to build the timeline, and only the track being played is
// fetched.
//
// Where the loopback media proxy is available the tracks stream through it:
// it is a real origin, so `Range` works and only the part being listened to is
// fetched. BookOrbit's own URL cannot be given to a media element at all
// (`Cross-Origin-Resource-Policy: same-origin`), so elsewhere -- the web build,
// iOS -- BlobAudioClock fetches one whole track at a time through the client
// and releases the previous one. See ./mediaProxy.
import { BlobAudioClock, HtmlAudioClock } from '@/services/audiobook/AudiobookClock';
import { AudiobookController } from '@/services/audiobook/AudiobookController';
import type { AudiobookSource } from '@/services/audiobook/AudiobookController';
import { ttsSessionManager } from '@/services/tts/TTSSessionManager';
import type { TTSMediaBridgeMeta } from '@/services/tts/ttsMediaBridge';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import { normalizeCustomHeaders } from '@/utils/customHeaders';
import { uniqueId } from '@/utils/misc';
import {
  makeBookOrbitServerKey,
  normalizeBookOrbitServerUrl,
  parseBookOrbitAudioSource,
} from './audiobookId';
import type { BookOrbitClient } from './client';
import { createBookOrbitClient } from './createClient';
import { openBookOrbitMediaProxy } from './mediaProxy';
import {
  assetPositionFromGlobal,
  globalFromAssetPosition,
  manifestAssetIds,
  manifestChapters,
  manifestTracks,
} from './manifest';

export interface BookOrbitAudiobookSession {
  bookKey: string;
  controller: AudiobookController;
  /** True when replacing credentials for a paused session so PlayerRoute does not autoplay. */
  preservePaused?: boolean;
}

/** Matches the ABS syncer: keep the row live in the store, write to disk rarely. */
const PERSIST_THROTTLE_MS = 15000;

/**
 * Ties each live BookOrbit audiobook controller to the connection settings that
 * created it, so reconnecting with replacement credentials invalidates the
 * cached controller instead of reusing one that still captures the old client.
 */
interface PendingReplacementCheckpoint {
  positionSec?: number;
  preservePaused?: boolean;
}

const controllerConnectionKeys = new WeakMap<AudiobookController, string>();
const controllerPreservedPaused = new WeakSet<AudiobookController>();
const latestOpenSeqByHash = new Map<string, number>();
const pendingReplacementByKey = new Map<string, PendingReplacementCheckpoint>();
let proxySetupQueue: Promise<void> = Promise.resolve();
let nextOpenSeq = 0;

const enqueueProxySetup = <T>(fn: () => Promise<T>): Promise<T> => {
  const next = proxySetupQueue.then(fn, fn);
  proxySetupQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
};

const makeConnectionKey = (client: BookOrbitClient, configuredServerUrl: string): string => {
  const server = client.server;
  const sortedHeaders = Object.entries(normalizeCustomHeaders(server?.customHeaders))
    .map(([key, value]) => [key.toLowerCase(), value] as const)
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([
    configuredServerUrl,
    server?.username ?? '',
    server?.password ?? '',
    server?.apiKey ?? '',
    Boolean(server?.allowSelfSignedCert ?? client.allowSelfSignedCert),
    sortedHeaders,
  ]);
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
 * Where to resume. When replacing credentials for an active session, preserve
 * its live position so an un-synced pause is not rolled back by stale server
 * state. Otherwise, the server's position wins when it has one: BookOrbit's own
 * player writes there too, and sharing it is the point of using this API. A
 * book parked at its end replays from the start, the same rule the OPDS path
 * uses -- resuming past the last track ends the session the instant it opens.
 */
const resolveStartAt = (
  serverPositionSec: number,
  book: Book,
  duration: number,
  preservedPositionSec?: number,
): number => {
  const local = book.progress?.[0] ?? 0;
  const position =
    preservedPositionSec !== undefined && preservedPositionSec > 0
      ? preservedPositionSec
      : serverPositionSec > 0
        ? serverPositionSec
        : local;
  if (position <= 0) return 0;
  return duration > 0 && position >= duration - 1 ? 0 : position;
};

export const openBookOrbitAudiobookSession = async (input: {
  appService: AppService;
  book: Book;
}): Promise<BookOrbitAudiobookSession | null> => {
  const { appService, book } = input;
  const parsedAudio = parseBookOrbitAudioSource(book.filePath);
  if (!parsedAudio) return null;
  const { bookId } = parsedAudio;

  const client = createBookOrbitClient();
  if (!client) return null;

  const configuredServerUrl = normalizeBookOrbitServerUrl(client.serverUrl);
  const bookServerUrl = normalizeBookOrbitServerUrl(book.metadata?.bookOrbitServerUrl);
  if (bookServerUrl && bookServerUrl !== configuredServerUrl) {
    return null;
  }
  if (parsedAudio.serverKey) {
    const configuredKey = makeBookOrbitServerKey(configuredServerUrl);
    if (!configuredKey || parsedAudio.serverKey !== configuredKey) {
      return null;
    }
  }

  const connectionKey = makeConnectionKey(client, configuredServerUrl);
  const replacementKey = `${configuredServerUrl}\0${book.hash}`;
  const openSeq = ++nextOpenSeq;
  latestOpenSeqByHash.set(book.hash, openSeq);
  let preservedPositionSec: number | undefined;
  let preservePaused = false;
  const existing = ttsSessionManager.getSessionByHash(book.hash);
  if (existing && existing.controller.kind === 'audiobook' && !existing.controller.terminated) {
    const existingController = existing.controller as AudiobookController;
    if (controllerConnectionKeys.get(existingController) === connectionKey) {
      pendingReplacementByKey.delete(replacementKey);
      const keepPaused =
        existingController.state === 'stopped' && controllerPreservedPaused.has(existingController);
      return {
        bookKey: existing.bookKey,
        controller: existingController,
        ...(keepPaused ? { preservePaused: true } : {}),
      };
    }
    const livePosition = existingController.getPlaybackInfo()?.position;
    const wasPaused =
      existingController.state === 'paused' ||
      (existingController.state === 'stopped' && controllerPreservedPaused.has(existingController));
    const checkpoint: PendingReplacementCheckpoint = {
      ...(typeof livePosition === 'number' && Number.isFinite(livePosition) && livePosition > 0
        ? { positionSec: livePosition }
        : {}),
      ...(wasPaused ? { preservePaused: true } : {}),
    };
    if (checkpoint.positionSec !== undefined || checkpoint.preservePaused) {
      pendingReplacementByKey.set(replacementKey, checkpoint);
    } else {
      pendingReplacementByKey.delete(replacementKey);
    }
    preservedPositionSec = checkpoint.positionSec;
    preservePaused = Boolean(checkpoint.preservePaused);
    await ttsSessionManager.stopController(book.hash, existingController, 'user');
  } else {
    const checkpoint = pendingReplacementByKey.get(replacementKey);
    preservedPositionSec = checkpoint?.positionSec;
    preservePaused = Boolean(checkpoint?.preservePaused);
  }

  const manifest = await client.getManifest(bookId);
  if (latestOpenSeqByHash.get(book.hash) !== openSeq) return null;
  const tracks = manifestTracks(manifest);
  const chapters = manifestChapters(manifest);
  const assetIds = manifestAssetIds(manifest);
  if (tracks.length === 0) return null;

  const totalDuration = tracks.reduce((sum, track) => sum + track.duration, 0);

  // Best effort: a server without a stored position, or an unreachable one,
  // just means we fall back to the local progress.
  let serverPositionSec = 0;
  let baseRevision = 0;
  try {
    const state = await client.getPlaybackState(bookId);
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
        manifestRevision: manifest.revision,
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
  let superseded = false;
  const streamUrl = await enqueueProxySetup(async () => {
    if (latestOpenSeqByHash.get(book.hash) !== openSeq) {
      superseded = true;
      return null;
    }
    return openBookOrbitMediaProxy(client);
  });
  if (superseded || latestOpenSeqByHash.get(book.hash) !== openSeq) return null;
  recordDuration(appService, book.hash, totalDuration);
  const saveProgress = makeProgressSaver(appService, book.hash, totalDuration);

  const source: AudiobookSource = {
    itemId: String(bookId),
    title: manifest.book.title || book.title,
    author: manifest.book.authors.join(' & ') || book.author,
    tracks,
    chapters,
    // A streamable loopback URL where the proxy is available; otherwise the
    // content path, which the blob loader below fetches.
    resolveUrl: (contentPath: string) => streamUrl?.(contentPath) ?? contentPath,
    startAt: resolveStartAt(serverPositionSec, book, totalDuration, preservedPositionSec),
  };

  const clock = streamUrl
    ? new HtmlAudioClock()
    : new BlobAudioClock(async (contentPath) => {
        const res = await client.fetchAsset(contentPath);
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
  controllerConnectionKeys.set(controller, connectionKey);
  if (preservePaused) {
    controllerPreservedPaused.add(controller);
  }

  const bookKey = `${book.hash}-${uniqueId()}`;
  const meta: TTSMediaBridgeMeta = {
    bookKey,
    title: source.title,
    author: source.author,
    coverImageUrl: book.coverImageUrl ?? null,
    metadataMode: 'chapter',
    ownsAudioFocus: false,
    getSectionLabel: () => controller.getCurrentChapter()?.title,
  };
  ttsSessionManager.claim(bookKey, controller, meta);
  pendingReplacementByKey.delete(replacementKey);

  return { bookKey, controller, ...(preservePaused ? { preservePaused: true } : {}) };
};
