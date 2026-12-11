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

// Linux builds without AAC play no M4B; a synthesized voice still reads there.
const canDecode = (item: ABSLibraryItem): boolean =>
  !item.media.tracks?.some((track) => track.codec === 'aac') ||
  new Audio().canPlayType('audio/mp4; codecs="mp4a.40.2"') !== '';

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
