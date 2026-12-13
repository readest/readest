import type { BookDoc } from '@/libs/document';
import { parseSmilDocument, smilAudioEnds } from './parseSmil';

export { parseSmil, parseSmilClock, type SmilPar } from './parseSmil';
export {
  loadMediaOverlaySection,
  MediaOverlaySection,
  paragraphRangeOf,
  type NarrationPar,
  type OverlayLocalTrack,
  type OverlayRecording,
} from './MediaOverlaySection';
export { MediaOverlayTTS } from './MediaOverlayTTS';
export {
  audioType,
  MediaOverlayClient,
  MEDIA_OVERLAY_CLIENT_NAME,
  MEDIA_OVERLAY_VOICE_ID,
} from './MediaOverlayClient';

// Whether this book can be narrated from its own recording: at least one
// section carries a Media Overlay, and the container can hand us the SMIL and
// the audio. Only EPUB satisfies the latter.
export const hasMediaOverlays = (book: BookDoc | null | undefined): boolean =>
  !!book?.loadText &&
  !!book.loadBlob &&
  !!book.sections?.some((section) => section.mediaOverlay?.href);

// Whether the book also holds audio for its Media Overlays. Readers who keep
// the audiobook elsewhere strip the audio from a read-aloud EPUB and leave its
// text and SMIL (#8598): there is no recording to play in that one. Reads SMIL
// files only until one names audio the book has, normally the first.
export const hasEmbeddedNarration = async (book: BookDoc | null | undefined): Promise<boolean> => {
  if (!book || !hasMediaOverlays(book)) return false;
  for (const section of book.sections) {
    const href = section.mediaOverlay?.href;
    if (!href) continue;
    const xml = await book.loadText!(href).catch(() => null);
    const doc = xml ? parseSmilDocument(xml) : null;
    const files = doc ? [...smilAudioEnds(doc, href).keys()] : [];
    for (const file of files) {
      if (typeof book.getSize === 'function') {
        let size: number | undefined;
        try {
          size = book.getSize(file);
        } catch {
          continue;
        }
        if (typeof size === 'number' && size > 0) return true;
      } else {
        const blob = await Promise.resolve()
          .then(() => book.loadBlob!(file))
          .catch(() => null);
        if (blob && blob.size > 0) return true;
      }
    }
  }
  return false;
};

// Nearest section at or after (direction 1) / at or before (direction -1)
// `from` that has a Media Overlay. Sections without one carry no narration, so
// playback steps over them. Returns -1 when there is none left.
export const findNarratedSection = (book: BookDoc, from: number, direction: 1 | -1): number => {
  const sections = book.sections ?? [];
  for (let i = from; i >= 0 && i < sections.length; i += direction) {
    if (sections[i]?.mediaOverlay?.href) return i;
  }
  return -1;
};
