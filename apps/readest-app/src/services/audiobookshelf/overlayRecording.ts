// The audiobook an ebook's Media Overlays time, for a read-aloud EPUB kept
// without its own copy of the audio: in the same Audiobookshelf item as the
// audiobook (#8598), or paired with one, local, from BookOrbit or from
// Audiobookshelf (#8658).

import type { BookDoc } from '@/libs/document';
import { buildAbsPairingSource } from '@/services/audiobook/absPairing';
import { createBookOrbitClient } from '@/services/bookorbit/createClient';
import { audioType, hasMediaOverlays, type OverlayRecording } from '@/services/tts/mediaOverlay';
import { findABSServerById } from '@/store/absServerStore';
import type { ABSLibraryItem } from '@/types/audiobookshelf';
import type { Book, PairedAudiobook } from '@/types/book';
import type { AppService } from '@/types/system';
import { isAbsEbook, parseAbsFilePath } from '@/utils/audiobook';
import { createAbsClient } from './createClient';
import { audiobookStarts, loadOverlayTimeline, matchesAudiobook } from './overlayTimeline';

// What canPlayType calls the codecs it has another name for than ffprobe.
const MP4_CODECS: Record<string, string> = { aac: 'mp4a.40.2', ac3: 'ac-3', eac3: 'ec-3' };

// An M4B can hold codecs the app doesn't decode (AAC on most Linux builds, ALAC
// and Dolby in Chromium). The codec is named because for a bare `audio/mp4`
// canPlayType says "maybe" whatever is inside.
const canDecode = (item: ABSLibraryItem): boolean => {
  const audio = new Audio();
  return (item.media.tracks ?? []).every(({ codec, mimeType }) => {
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
 * A paired audiobook as the recording. A local pairing's files are laid end to
 * end; a streamed one is a single file on the item's timeline, cut at its
 * tracks.
 */
const loadPairedRecording = async (
  bookDoc: BookDoc,
  { files, chapters, source, narrator }: PairedAudiobook,
): Promise<OverlayRecording | null> => {
  if (source?.kind === 'audiobookshelf') {
    const server = findABSServerById(source.serverId);
    if (!server || server.deletedAt) return null;
  }
  if (source?.kind === 'bookorbit' && !createBookOrbitClient()) return null;
  const localTracks = !source && files.length > 1;
  if (localTracks && !files.every((file) => webViewPlays(file.path))) return null;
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
  if (!timeline || !matchesAudiobook(timeline, duration)) return null;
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
 * none, the two are different recordings, or it can't be played here and now.
 */
export const loadOverlayRecording = async (
  appService: AppService | null,
  book: Book,
  bookDoc: BookDoc,
  paired?: PairedAudiobook,
): Promise<OverlayRecording | null> => {
  if (!appService || !hasMediaOverlays(bookDoc)) return null;
  const parsed = isAbsEbook(book) ? parseAbsFilePath(book.filePath) : null;
  // A pairing with the item's own audiobook is read from the server below,
  // which knows its codecs.
  const ownItem =
    paired?.source?.kind === 'audiobookshelf' &&
    paired.source.serverId === parsed?.serverId &&
    paired.source.itemId === parsed?.itemId;
  if (paired && !(parsed?.companion && ownItem)) return loadPairedRecording(bookDoc, paired);
  if (!parsed?.companion) return null;
  const server = findABSServerById(parsed.serverId);
  if (!server || server.deletedAt) return null;
  try {
    const item = await createAbsClient(appService, server).getItemExpanded(parsed.itemId);
    if (!canDecode(item)) return null;
    const { source, files, narrator } = buildAbsPairingSource(item, server.id);
    const timeline = await loadOverlayTimeline(bookDoc, audiobookStarts(item));
    if (!timeline || !matchesAudiobook(timeline, item.media.duration ?? 0)) return null;
    return { href: files[0]!.path, offsets: timeline.offsets, source, narrator };
  } catch (error) {
    console.warn('No Audiobookshelf recording for this ebook', error);
    return null;
  }
};
