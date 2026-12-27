// The audiobook an ebook's Media Overlays time, for a read-aloud EPUB kept
// without its own copy of the audio: in the same Audiobookshelf item as the
// audiobook (#8598), or paired with one, local, from BookOrbit or from
// Audiobookshelf (#8658).

import type { BookDoc } from '@/libs/document';
import { buildAbsPairingSource } from '@/services/audiobook/absPairing';
import { BookOrbitAuthError, UnsupportedManifestError } from '@/services/bookorbit/client';
import { createBookOrbitClient } from '@/services/bookorbit/createClient';
import {
  audioType,
  hasMediaOverlays,
  type OverlayProblem,
  type OverlayRecording,
} from '@/services/tts/mediaOverlay';
import { findABSServerById } from '@/store/absServerStore';
import { useLibraryStore } from '@/store/libraryStore';
import type { ABSTrack } from '@/types/audiobookshelf';
import type { Book, PairedAudiobook } from '@/types/book';
import type { AppService } from '@/types/system';
import { isAbsEbook, makeAbsFilePath, parseAbsFilePath } from '@/utils/audiobook';
import { ABSAuthError } from './client';
import { createAbsClient } from './createClient';
import { loadAbsOfflineManifest } from './offline';
import { audiobookStarts, loadOverlayTimeline, matchesAudiobook } from './overlayTimeline';

// What canPlayType calls the codecs it has another name for than ffprobe.
const MP4_CODECS: Record<string, string> = { aac: 'mp4a.40.2', ac3: 'ac-3', eac3: 'ec-3' };

// An M4B can hold codecs the app doesn't decode (AAC on most Linux builds, ALAC
// and Dolby in Chromium). The codec is named because for a bare `audio/mp4`
// canPlayType says "maybe" whatever is inside.
const canDecode = (tracks: ABSTrack[]): boolean => {
  const audio = new Audio();
  return tracks.every(({ codec, mimeType }) => {
    const codecs =
      mimeType === 'audio/mp4' && codec ? `; codecs="${MP4_CODECS[codec] ?? codec}"` : '';
    return audio.canPlayType(`${mimeType}${codecs}`) !== '';
  });
};

// On desktop and the web, several local files play in the web view, which on
// most Linux builds has no AAC; the native player still plays them there
// chapter by chapter. An M4A or M4B is taken to hold AAC.
const webViewPlays = (path: string): boolean => {
  const type = audioType(path);
  const codecs = type === 'audio/mp4' ? '; codecs="mp4a.40.2"' : '';
  return new Audio().canPlayType(`${type}${codecs}`) !== '';
};

/**
 * The item's audiobook downloaded for offline use (#6256), so the ebook reads
 * along with no server to reach (#8659). Its tracks play from the Books dir
 * as a local pairing's files do.
 */
const loadDownloadedRecording = async (
  appService: AppService,
  bookDoc: BookDoc,
  serverId: string,
  itemId: string,
  narrator?: string,
): Promise<OverlayRecording | null> => {
  const href = makeAbsFilePath(serverId, itemId);
  const download = useLibraryStore
    .getState()
    .library.find((book) => book.filePath === href && book.absDownloadedAt);
  const manifest = download && (await loadAbsOfflineManifest(appService, download.hash));
  if (!manifest || !canDecode(manifest.tracks)) return null;
  const timeline = await loadOverlayTimeline(bookDoc, audiobookStarts(manifest));
  if (!timeline || !matchesAudiobook(timeline, manifest.duration)) return null;
  return {
    href,
    offsets: timeline.offsets,
    localTracks: manifest.tracks.map(({ contentUrl, startOffset, duration }) => ({
      path: contentUrl,
      startOffset,
      duration,
    })),
    ...(narrator ? { narrator } : {}),
  };
};

const absProblem = (error: unknown): OverlayProblem => {
  console.warn('No Audiobookshelf recording for this ebook', error);
  return error instanceof ABSAuthError ? 'abs-sign-in' : 'abs-unreachable';
};

/**
 * Why a pairing can't be streamed from its server now, or null when it can.
 * Asked before the narrator starts: once it has, another voice can't take over.
 */
const findStreamProblem = async (
  appService: AppService,
  source: NonNullable<PairedAudiobook['source']>,
  askServer: boolean,
): Promise<OverlayProblem | null> => {
  if (source.kind === 'audiobookshelf') {
    const server = findABSServerById(source.serverId);
    if (!server || server.deletedAt) return 'abs-removed';
    if (!askServer) return null;
    return createAbsClient(appService, server)
      .getItemExpanded(source.itemId)
      .then(() => null, absProblem);
  }
  const client = createBookOrbitClient();
  if (!client) return 'bookorbit-sign-in';
  if (!askServer) return null;
  try {
    await client.getManifest(source.bookId);
  } catch (error) {
    // The server answered, and the pairing has the tracks.
    if (error instanceof UnsupportedManifestError) return null;
    console.warn('No BookOrbit recording for this ebook', error);
    return error instanceof BookOrbitAuthError ? 'bookorbit-sign-in' : 'bookorbit-unreachable';
  }
  return null;
};

/**
 * A paired audiobook as the recording. A local pairing's files are laid end to
 * end; a streamed one is a single file on the item's timeline, cut at its
 * tracks.
 */
const loadPairedRecording = async (
  appService: AppService,
  bookDoc: BookDoc,
  { files, chapters, source, narrator }: PairedAudiobook,
  askServer: boolean,
): Promise<OverlayRecording | OverlayProblem | null> => {
  if (source?.kind === 'audiobookshelf') {
    const downloaded = await loadDownloadedRecording(
      appService,
      bookDoc,
      source.serverId,
      source.itemId,
      narrator,
    );
    if (downloaded) return downloaded;
  }
  const streamProblem = source && (await findStreamProblem(appService, source, askServer));
  if (streamProblem) return streamProblem;
  const localTracks = !source && files.length > 1;
  if (localTracks && !files.every((file) => webViewPlays(file.path))) return 'codec';
  const fileStarts = new Map<string, number>();
  let duration = 0;
  for (const file of files) {
    fileStarts.set(file.id, duration);
    duration += file.duration;
  }
  const timeline = await loadOverlayTimeline(bookDoc, [
    ...fileStarts.values(),
    ...chapters.map((chapter) => (fileStarts.get(chapter.fileId) ?? 0) + chapter.start),
    ...(source?.tracks ?? []).map((track) => track.startOffset),
  ]);
  if (!timeline) return null;
  if (!matchesAudiobook(timeline, duration)) return 'other-length';
  return {
    href: files[0]!.path,
    offsets: timeline.offsets,
    ...(source ? { source } : {}),
    // Several local files play as one timeline, as a streamed item's tracks do.
    ...(localTracks
      ? {
          localTracks: files.map((file) => ({
            path: file.path,
            startOffset: fileStarts.get(file.id)!,
            duration: file.duration,
          })),
        }
      : {}),
    ...(narrator ? { narrator } : {}),
  };
};

/**
 * The audiobook an audio-stripped ebook's Media Overlays are a recording of:
 * the one paired with it, or else its Audiobookshelf item's. Null when there is
 * none, and the reason when there is one that can't be played here and now.
 * `askServer` is false when another voice is to read: a pairing is then taken
 * to be on its server, so that the voice doesn't wait for the answer.
 */
export const loadOverlayRecording = async (
  appService: AppService | null,
  book: Book,
  bookDoc: BookDoc,
  paired?: PairedAudiobook,
  askServer = true,
): Promise<OverlayRecording | OverlayProblem | null> => {
  if (!appService || !hasMediaOverlays(bookDoc)) return null;
  const parsed = isAbsEbook(book) ? parseAbsFilePath(book.filePath) : null;
  // A pairing with the item's own audiobook is read from the server below,
  // which knows its codecs.
  const ownItem =
    paired?.source?.kind === 'audiobookshelf' &&
    paired.source.serverId === parsed?.serverId &&
    paired.source.itemId === parsed?.itemId;
  if (paired && !(parsed?.companion && ownItem)) {
    return loadPairedRecording(appService, bookDoc, paired, askServer);
  }
  if (!parsed?.companion) return null;
  const downloaded = await loadDownloadedRecording(
    appService,
    bookDoc,
    parsed.serverId,
    parsed.itemId,
    paired?.narrator,
  );
  if (downloaded) return downloaded;
  const server = findABSServerById(parsed.serverId);
  if (!server || server.deletedAt) return 'abs-removed';
  try {
    const item = await createAbsClient(appService, server).getItemExpanded(parsed.itemId);
    // Its audio was deleted since: the ebook keeps the path it had.
    if (!item.media.tracks?.length) return null;
    if (!canDecode(item.media.tracks)) return 'codec';
    const { source, files, narrator } = buildAbsPairingSource(item, server.id);
    const timeline = await loadOverlayTimeline(bookDoc, audiobookStarts(item.media));
    if (!timeline) return null;
    if (!matchesAudiobook(timeline, item.media.duration ?? 0)) return 'other-length';
    return { href: files[0]!.path, offsets: timeline.offsets, source, narrator };
  } catch (error) {
    return absProblem(error);
  }
};
