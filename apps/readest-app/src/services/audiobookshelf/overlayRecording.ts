// The audiobook an ebook's Media Overlays time, for a read-aloud EPUB kept
// without its own copy of the audio (#8598, #8659).
//
// Prefers a locally downloaded offline copy of the matching audiobook (both
// Audiobookshelf and BookOrbit) so Read Aloud with sentence/word-level
// highlighting works offline, falling back to streaming when no offline copy
// exists.

import type { BookDoc } from '@/libs/document';
import { buildAbsPairingSource } from '@/services/audiobook/absPairing';
import { findOfflineAbsManifest } from '@/services/audiobook/offlineNarration';
import { makeBookOrbitAudioFilePath } from '@/services/bookorbit/audiobookId';
import { createBookOrbitClient } from '@/services/bookorbit/createClient';
import { findBookOrbitOfflineManifest } from '@/services/bookorbit/offline';
import { hasMediaOverlays, type OverlayRecording } from '@/services/tts/mediaOverlay';
import { findABSServerById } from '@/store/absServerStore';
import type { ABSChapter, ABSLibraryItem, ABSTrack } from '@/types/audiobookshelf';
import type {
  Book,
  PairedAudiobook,
  PairedAudiobookAbsSource,
  PairedAudiobookBookOrbitSource,
} from '@/types/book';
import type { AppService } from '@/types/system';
import { isAbsEbook, makeAbsFilePath, parseAbsFilePath } from '@/utils/audiobook';
import { createAbsClient } from './createClient';
import { audiobookStarts, loadOverlayTimeline, matchesAudiobook } from './overlayTimeline';

// What canPlayType calls the codecs it has another name for than ffprobe.
const MP4_CODECS: Record<string, string> = { aac: 'mp4a.40.2', ac3: 'ac-3', eac3: 'ec-3' };

// An M4B can hold codecs the app doesn't decode (AAC on most Linux builds, ALAC
// and Dolby in Chromium). The codec is named because for a bare `audio/mp4`
// canPlayType says "maybe" whatever is inside.
const canDecodeTracks = (tracks: Pick<ABSTrack, 'codec' | 'mimeType'>[]): boolean => {
  const audio = new Audio();
  return tracks.every(({ codec, mimeType }) => {
    const codecs =
      mimeType === 'audio/mp4' && codec ? `; codecs="${MP4_CODECS[codec] ?? codec}"` : '';
    return audio.canPlayType(`${mimeType}${codecs}`) !== '';
  });
};

const canDecode = (item: ABSLibraryItem): boolean => canDecodeTracks(item.media.tracks ?? []);

const manifestStarts = (
  chapters: Pick<ABSChapter, 'start'>[],
  tracks: Pick<ABSTrack, 'startOffset'>[],
): number[] => [
  ...chapters.map((chapter) => chapter.start),
  ...tracks.map((track) => track.startOffset),
];

const loadAbsOverlayRecording = async (
  appService: AppService,
  serverId: string,
  itemId: string,
  bookDoc: BookDoc,
  pairedSource?: PairedAudiobookAbsSource,
  pairedChapters?: { start: number }[],
  pairedNarrator?: string,
): Promise<OverlayRecording | null> => {
  // Prefer locally downloaded offline copy of the matching ABS audiobook so
  // read-along works without network access (#8659).
  try {
    const offline = await findOfflineAbsManifest(appService, serverId, itemId);
    if (offline) {
      const { manifest } = offline;
      if (!canDecodeTracks(manifest.tracks)) return null;
      const timeline = await loadOverlayTimeline(
        bookDoc,
        manifestStarts(manifest.chapters ?? [], manifest.tracks),
      );
      if (timeline && matchesAudiobook(timeline, manifest.duration)) {
        const source: PairedAudiobookAbsSource = pairedSource ?? {
          kind: 'audiobookshelf',
          serverId,
          itemId,
          tracks: manifest.tracks.map(({ index, startOffset, duration, contentUrl }) => ({
            index,
            startOffset,
            duration,
            contentUrl,
          })),
        };
        return {
          href: makeAbsFilePath(serverId, itemId),
          offsets: timeline.offsets,
          source,
          ...(pairedNarrator ? { narrator: pairedNarrator } : {}),
        };
      }
    }
  } catch (error) {
    console.warn('Failed to load offline Audiobookshelf recording, falling back to stream', error);
  }

  // Fall back to streaming from the configured server.
  const server = findABSServerById(serverId);
  if (!server || server.deletedAt) return null;

  if (pairedSource) {
    const duration = Math.max(
      0,
      ...pairedSource.tracks.map((track) => track.startOffset + track.duration),
    );
    const starts = [
      ...(pairedChapters ?? []).map((chapter) => chapter.start),
      ...pairedSource.tracks.map((track) => track.startOffset),
    ];
    const timeline = await loadOverlayTimeline(bookDoc, starts);
    if (!timeline || !matchesAudiobook(timeline, duration)) return null;
    return {
      href: makeAbsFilePath(serverId, itemId),
      offsets: timeline.offsets,
      source: pairedSource,
      ...(pairedNarrator ? { narrator: pairedNarrator } : {}),
    };
  }

  try {
    const item = await createAbsClient(appService, server).getItemExpanded(itemId);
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

const loadBookOrbitOverlayRecording = async (
  appService: AppService,
  bookHash: string,
  bookDoc: BookDoc,
  pairedSource: PairedAudiobookBookOrbitSource,
  pairedChapters: { start: number }[],
  pairedNarrator?: string,
): Promise<OverlayRecording | null> => {
  try {
    // Prefer offline manifest metadata if downloaded, else use the paired source.
    const offline = await findBookOrbitOfflineManifest(appService, pairedSource.bookId, bookHash);
    if (!offline && !createBookOrbitClient()) return null;
    const duration = offline
      ? offline.manifest.duration
      : Math.max(0, ...pairedSource.tracks.map((track) => track.startOffset + track.duration));
    const starts = offline
      ? manifestStarts(offline.manifest.chapters ?? [], offline.manifest.tracks)
      : [
          ...pairedChapters.map((chapter) => chapter.start),
          ...pairedSource.tracks.map((track) => track.startOffset),
        ];
    const timeline = await loadOverlayTimeline(bookDoc, starts);
    if (!timeline || !matchesAudiobook(timeline, duration)) return null;
    return {
      href: makeBookOrbitAudioFilePath(pairedSource.bookId),
      offsets: timeline.offsets,
      source: pairedSource,
      ...(pairedNarrator ? { narrator: pairedNarrator } : {}),
      bookHash,
    };
  } catch (error) {
    console.warn('No BookOrbit recording for this ebook', error);
    return null;
  }
};

/**
 * The item's audiobook as the recording of its companion or paired ebook's
 * Media Overlays. Prefers locally downloaded offline copies (ABS or BookOrbit)
 * and falls back to streaming when no offline copy exists. Null when the book
 * has no matching audiobook, the two are different recordings, or it can't be
 * played here and now.
 */
export const loadOverlayRecording = async (
  appService: AppService | null,
  book: Book,
  bookDoc: BookDoc,
  pairedAudiobook?: PairedAudiobook | null,
): Promise<OverlayRecording | null> => {
  if (!appService || !hasMediaOverlays(bookDoc)) return null;

  const parsed = isAbsEbook(book) ? parseAbsFilePath(book.filePath) : null;
  if (parsed?.companion) {
    return await loadAbsOverlayRecording(appService, parsed.serverId, parsed.itemId, bookDoc);
  }

  if (pairedAudiobook?.source?.kind === 'bookorbit') {
    return await loadBookOrbitOverlayRecording(
      appService,
      book.hash,
      bookDoc,
      pairedAudiobook.source,
      pairedAudiobook.chapters,
      pairedAudiobook.narrator,
    );
  }

  if (pairedAudiobook?.source?.kind === 'audiobookshelf') {
    return await loadAbsOverlayRecording(
      appService,
      pairedAudiobook.source.serverId,
      pairedAudiobook.source.itemId,
      bookDoc,
      pairedAudiobook.source,
      pairedAudiobook.chapters,
      pairedAudiobook.narrator,
    );
  }

  return null;
};
