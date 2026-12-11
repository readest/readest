// The audiobook an ebook's Media Overlays time, for a read-aloud EPUB kept in
// the same Audiobookshelf item without its own copy of the audio (#8598).

import type { BookDoc } from '@/libs/document';
import { buildAbsPairingSource } from '@/services/audiobook/absPairing';
import { hasMediaOverlays, type OverlayRecording } from '@/services/tts/mediaOverlay';
import { findABSServerById } from '@/store/absServerStore';
import type { ABSLibraryItem } from '@/types/audiobookshelf';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import { isAbsEbook, parseAbsFilePath } from '@/utils/audiobook';
import { createAbsClient } from './createClient';
import { audiobookStarts, loadOverlayTimeline, matchesAudiobook } from './overlayTimeline';

// Codecs an M4B can hold that not every app decodes (AAC on most Linux builds,
// ALAC and Dolby in Chromium), as canPlayType wants them: for a bare `audio/mp4`
// it says "maybe" whatever is inside.
const MP4_CODECS: Record<string, string> = {
  aac: 'mp4a.40.2',
  alac: 'alac',
  ac3: 'ac-3',
  eac3: 'ec-3',
};

const canDecode = (item: ABSLibraryItem): boolean => {
  const audio = new Audio();
  return (item.media.tracks ?? []).every(({ codec, mimeType }) => {
    const mp4Codec = MP4_CODECS[codec ?? ''];
    return audio.canPlayType(mp4Codec ? `audio/mp4; codecs="${mp4Codec}"` : mimeType) !== '';
  });
};

/**
 * The item's audiobook as the recording of its companion ebook's Media
 * Overlays. Null when the book has no such audiobook, the two are different
 * recordings, or it can't be played here and now.
 */
export const loadOverlayRecording = async (
  appService: AppService | null,
  book: Book,
  bookDoc: BookDoc,
): Promise<OverlayRecording | null> => {
  const parsed = isAbsEbook(book) ? parseAbsFilePath(book.filePath) : null;
  if (!appService || !parsed?.companion || !hasMediaOverlays(bookDoc)) return null;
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
