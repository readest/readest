// The audiobook an ebook's Media Overlays time, for a read-aloud EPUB kept
// without its own copy of the audio: either in the same Audiobookshelf item
// (#8598) or paired from BookOrbit or local storage (#8658).

import type { BookDoc } from '@/libs/document';
import { buildAbsPairingSource } from '@/services/audiobook/absPairing';
import { createBookOrbitClient } from '@/services/bookorbit/createClient';
import {
  hasMediaOverlays,
  type OverlayLocalTrack,
  type OverlayRecording,
} from '@/services/tts/mediaOverlay';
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

const loadPairedOverlayRecording = async (
  bookDoc: BookDoc,
  pairedAudiobook: PairedAudiobook,
  onMismatch?: () => void,
): Promise<OverlayRecording | null> => {
  if (!pairedAudiobook.files.length) return null;

  let duration: number;
  let starts: number[];
  let localTracks: OverlayLocalTrack[] | undefined;

  if (pairedAudiobook.source) {
    if (pairedAudiobook.source.kind === 'audiobookshelf') {
      const server = findABSServerById(pairedAudiobook.source.serverId);
      if (!server || server.deletedAt) return null;
    } else if (pairedAudiobook.source.kind === 'bookorbit') {
      if (!createBookOrbitClient()) return null;
    }
    const tracks = pairedAudiobook.source.tracks;
    if (!tracks.length) return null;
    const fileDuration = pairedAudiobook.files.reduce((sum, file) => sum + file.duration, 0);
    const trackDuration = tracks.reduce((sum, track) => sum + track.duration, 0);
    duration = Number.isFinite(fileDuration) && fileDuration > 0 ? fileDuration : trackDuration;
    starts = [
      ...pairedAudiobook.chapters.map((chapter) => chapter.start),
      ...tracks.map((track) => track.startOffset),
    ];
  } else if (pairedAudiobook.files.length === 1) {
    duration = pairedAudiobook.files[0]!.duration;
    starts = [0, ...pairedAudiobook.chapters.map((chapter) => chapter.start)];
  } else {
    const fileStarts = new Map<string, number>();
    localTracks = [];
    let cursor = 0;
    for (const file of pairedAudiobook.files) {
      if (!Number.isFinite(file.duration) || file.duration <= 0) return null;
      fileStarts.set(file.id, cursor);
      localTracks.push({ path: file.path, startOffset: cursor, duration: file.duration });
      cursor += file.duration;
    }
    duration = cursor;
    starts = [
      ...localTracks.map((track) => track.startOffset),
      ...pairedAudiobook.chapters.flatMap((chapter) => {
        const base = fileStarts.get(chapter.fileId);
        return base !== undefined ? [base + chapter.start] : [];
      }),
    ];
  }

  if (!Number.isFinite(duration) || duration <= 0) return null;

  try {
    const timeline = await loadOverlayTimeline(bookDoc, starts);
    if (!timeline) return null;
    if (!matchesAudiobook(timeline, duration)) {
      onMismatch?.();
      return null;
    }
    return {
      href: pairedAudiobook.files[0]!.path,
      offsets: timeline.offsets,
      ...(pairedAudiobook.source ? { source: pairedAudiobook.source } : {}),
      ...(localTracks ? { localTracks } : {}),
      ...(pairedAudiobook.narrator ? { narrator: pairedAudiobook.narrator } : {}),
    };
  } catch (error) {
    console.warn('No paired audiobook recording for this ebook', error);
    return null;
  }
};

/**
 * The audiobook acting as the recording of an audio-stripped ebook's Media
 * Overlays — from a BookOrbit or local paired audiobook (#8658), or from the
 * same Audiobookshelf item (#8598). Null when no matching audiobook exists,
 * the two are different recordings, or it can't be played here and now.
 */
export const loadOverlayRecording = async (
  appService: AppService | null,
  book: Book,
  bookDoc: BookDoc,
  pairedAudiobook?: PairedAudiobook | null,
  onMismatch?: () => void,
): Promise<OverlayRecording | null> => {
  if (!appService || !hasMediaOverlays(bookDoc)) return null;

  const parsed = isAbsEbook(book) ? parseAbsFilePath(book.filePath) : null;
  const isSameAbsCompanion =
    !!parsed?.companion &&
    pairedAudiobook?.source?.kind === 'audiobookshelf' &&
    pairedAudiobook.source.serverId === parsed.serverId &&
    pairedAudiobook.source.itemId === parsed.itemId;

  if (pairedAudiobook && !isSameAbsCompanion) {
    return loadPairedOverlayRecording(bookDoc, pairedAudiobook, onMismatch);
  }

  if (parsed?.companion) {
    const server = findABSServerById(parsed.serverId);
    if (!server || server.deletedAt) return null;
    try {
      const item = await createAbsClient(appService, server).getItemExpanded(parsed.itemId);
      if (!canDecode(item)) return null;
      const { source, files, narrator } = buildAbsPairingSource(item, server.id);
      const duration =
        Number.isFinite(item.media.duration) && (item.media.duration ?? 0) > 0
          ? item.media.duration!
          : (files[0]?.duration ?? 0);
      if (!Number.isFinite(duration) || duration <= 0) return null;
      const timeline = await loadOverlayTimeline(bookDoc, audiobookStarts(item));
      if (!timeline) return null;
      if (!matchesAudiobook(timeline, duration)) {
        onMismatch?.();
        return null;
      }
      return { href: files[0]!.path, offsets: timeline.offsets, source, narrator };
    } catch (error) {
      console.warn('No Audiobookshelf recording for this ebook', error);
      return null;
    }
  }

  return null;
};
