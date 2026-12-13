// Pairing a BookOrbit ebook with the audiobook of the same BookOrbit book.
//
// Unlike the Audiobookshelf pairing, there is nothing for the user to match
// up: one BookOrbit book owns both the EPUB and the audio assets, and its OPDS
// entry offers them together ("Download EPUB" beside "Play"). So the pairing
// can be built outright on import, chapter 1 against chapter 1, instead of
// putting a wizard in front of someone who has no choice to make.
//
// The shape follows the ABS pairing exactly: one virtual file spanning the
// book, chapters timed on the global timeline, and the track list carried
// along so playback can map that timeline onto the server's assets.
import { buildSequentialAudiobookMappings } from '@/services/audiobook/mapping';
import type { TOCItem } from '@/libs/document';
import type { AudiobookChapter, AudiobookFile, PairedAudiobook } from '@/types/book';
import { makeBookOrbitAudioFilePath } from './audiobookId';
import { manifestChapters, manifestTracks } from './manifest';
import type { BookOrbitManifest } from './manifest';

/** Id of the single virtual file a streamed BookOrbit pairing spans. */
export const BOOKORBIT_PAIRED_FILE_ID = 'bookorbit';

/**
 * True when an item points to a whole document (no `#fragment`) and every
 * nested subitem with a non-empty href targets a `#fragment` inside that same
 * document (e.g. a story split into sub-sections "I", "II", "III").
 */
const hasOnlyIntraDocumentSubitems = (item: TOCItem): boolean => {
  const parentHref = item.href?.trim();
  if (!parentHref || parentHref.includes('#') || !item.subitems?.length) return false;
  const prefix = `${parentHref}#`;
  let sawChildHref = false;
  const check = (subitems: TOCItem[]): boolean => {
    for (const sub of subitems) {
      const href = sub.href?.trim();
      if (href) {
        sawChildHref = true;
        if (!href.startsWith(prefix)) return false;
      }
      if (sub.subitems?.length && !check(sub.subitems)) return false;
    }
    return true;
  };
  return check(item.subitems) && sawChildHref;
};

/**
 * Top-level TOC entries only, in reading order.
 *
 * A sub-section nested under a chapter ("I", "II", "III" inside one story) is
 * never its own audio chapter, so flattening the tree the way the pairing
 * wizard does makes the ebook list longer than the recording and defeats the
 * count check below.
 */
export const collectTopLevelChapterIds = (toc: TOCItem[]): string[] => {
  const ids: string[] = [];
  const seen = new Set<string>();
  const visitTopLevel = (items: TOCItem[]) => {
    for (const item of items) {
      const href = item.href?.trim();
      if (href) {
        if (!seen.has(href)) {
          seen.add(href);
          ids.push(href);
        }
      } else if (item.subitems?.length) {
        // Container-only TOC nodes (no href) wrap real chapters underneath.
        visitTopLevel(item.subitems);
      }
    }
  };
  visitTopLevel(toc);
  return ids;
};

/**
 * Leaf-level TOC entries in reading order: when an item groups child chapters
 * (e.g. Part 1 -> Chapter 1, Chapter 2), descend into its subitems instead of
 * keeping only the part header. Intra-document `#fragment` sub-sections nested
 * under a whole-document chapter are kept collapsed under the chapter.
 */
export const collectLeafChapterIds = (toc: TOCItem[]): string[] => {
  const ids: string[] = [];
  const seen = new Set<string>();
  const visit = (items: TOCItem[]): boolean => {
    let foundAny = false;
    for (const item of items) {
      const hasChildChapters =
        item.subitems?.length && !hasOnlyIntraDocumentSubitems(item) ? visit(item.subitems) : false;
      if (hasChildChapters) {
        foundAny = true;
        continue;
      }
      const href = item.href?.trim();
      if (href) {
        foundAny = true;
        if (!seen.has(href)) {
          seen.add(href);
          ids.push(href);
        }
      }
    }
    return foundAny;
  };
  visit(toc);
  return ids;
};

/**
 * Pre-order flattened TOC entries (includes both part headers and sub-chapters,
 * while keeping intra-document `#fragment` sub-sections collapsed).
 */
export const collectAllChapterIds = (toc: TOCItem[]): string[] => {
  const ids: string[] = [];
  const seen = new Set<string>();
  const visit = (items: TOCItem[]) => {
    for (const item of items) {
      const href = item.href?.trim();
      if (href && !seen.has(href)) {
        seen.add(href);
        ids.push(href);
      }
      if (item.subitems?.length && !hasOnlyIntraDocumentSubitems(item)) {
        visit(item.subitems);
      }
    }
  };
  visit(toc);
  return ids;
};

/**
 * Ordered candidate chapter lists for a TOC: top-level first (so sub-sections
 * inside a chapter do not inflate the count), then leaf chapters (for
 * part-grouped TOCs), then full pre-order flattened entries.
 */
export const collectCandidateChapterIds = (toc: TOCItem[]): string[][] => {
  const candidates = [
    collectTopLevelChapterIds(toc),
    collectLeafChapterIds(toc),
    collectAllChapterIds(toc),
  ];
  const unique: string[][] = [];
  const seenKeys = new Set<string>();
  for (const list of candidates) {
    if (list.length === 0) continue;
    const key = list.join('\0');
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    unique.push(list);
  }
  return unique;
};

// Non-narrative sections publishers put around the text. Standard Ebooks,
// EBPAJ Japanese EPUB3 conventions (p-cover, p-toc, p-colophon, p-fmatter-001,
// p-caution, p-ad, navigation-documents, etc.), and most EPUB toolchains name
// these files predictably, and a recording of the book proper never includes them.
const MATTER = new Set([
  'titlepage',
  'title-page',
  'halftitle',
  'half-title',
  'tobira',
  'cover',
  'fmatter',
  'frontmatter',
  'front-matter',
  'bmatter',
  'backmatter',
  'back-matter',
  'imprint',
  'colophon',
  'okuduke',
  'okuzuke',
  'uncopyright',
  'copyright',
  'caution',
  'notice',
  'dedication',
  'epigraph',
  'acknowledgements',
  'acknowledgments',
  'toc',
  'contents',
  'mokuji',
  'nav',
  'navigation-documents',
  'ad',
  'ads',
  'advertisement',
  'kuchie',
  'frontispiece',
  'gallery',
  'illustration',
  'illustrations',
  'credit',
  'credits',
]);

const isMatter = (id: string): boolean => {
  const path = id.split('#')[0]!.split('?')[0]!;
  const rawName = (path.split(/[\\/]/).pop() ?? path).replace(/\.x?html?$/i, '').toLowerCase();
  const normalized = rawName
    .replace(/^(?:\d+[-_])+/, '')
    .replace(/^p[-_]/, '')
    .replace(/_/g, '-')
    .replace(/-?\d+(?:-\d+)*$/, '');
  return MATTER.has(rawName) || MATTER.has(normalized);
};

/**
 * The ebook chapters that correspond to a recording of `audioCount` chapters,
 * or an empty list when no confident alignment exists.
 *
 * Trimming front and back matter is allowed only to *reach* an exact match:
 * the whole risk of auto-pairing is narrating the wrong text, so an
 * approximate fit is worse than leaving it to the pairing dialog.
 */
export const alignEbookChapters = (ids: string[], audioCount: number): string[] => {
  if (audioCount <= 0) return [];
  if (ids.length === audioCount && !isMatter(ids[0]!) && !isMatter(ids[ids.length - 1]!)) {
    return ids;
  }
  if (ids.length < audioCount) return [];

  let start = 0;
  let end = ids.length;
  while (start < end && isMatter(ids[start]!)) start++;
  while (end > start && isMatter(ids[end - 1]!)) end--;
  const trimmed = ids.slice(start, end);
  return trimmed.length === audioCount ? trimmed : [];
};

export const buildBookOrbitPairing = (
  manifest: BookOrbitManifest,
  ebookChapterIds: string[],
  fallbackChapterLists: string[][] = [],
): PairedAudiobook => {
  const tracks = manifestTracks(manifest);
  const chapters = manifestChapters(manifest);
  const duration = tracks.reduce((sum, track) => sum + track.duration, 0);

  const file: AudiobookFile = {
    id: BOOKORBIT_PAIRED_FILE_ID,
    name: manifest.book.title,
    path: makeBookOrbitAudioFilePath(manifest.book.id),
    duration,
  };

  // Keyed by sequence, not by position: `manifestChapters` sorts its output but
  // `manifest.chapters` keeps the server's order, so indexing into the raw
  // array pairs a title and timing with another chapter's id whenever the
  // server answers out of order.
  const idBySequence = new Map(manifest.chapters.map((chapter) => [chapter.sequence, chapter.id]));

  const audioChapters: AudiobookChapter[] = chapters.map((chapter) => ({
    // The manifest's own chapter id, so a re-pair against the same book keeps
    // existing mappings pointing at the same audio. `ABSChapter.id` carries the
    // sequence (see manifestChapters).
    id: idBySequence.get(chapter.id) ?? String(chapter.id),
    fileId: BOOKORBIT_PAIRED_FILE_ID,
    label: chapter.title,
    start: chapter.start,
    end: chapter.end,
  }));

  const audioChapterIds = audioChapters.map((chapter) => chapter.id);
  // Map first-to-first ONLY when the two lists are the same length. An EPUB
  // TOC usually opens with front matter (titlepage, imprint) and often nests
  // sub-sections, so anchoring blind shifted every chapter: titlepage took
  // audio chapter 1 and the real first chapter narrated the third. Equal
  // counts are the signal that the TOC really is one entry per audio chapter;
  // anything else is left for the pairing dialog, which opens pre-populated
  // with these files and chapters so only the anchor is left to choose.
  let aligned = alignEbookChapters(ebookChapterIds, audioChapterIds.length);
  if (aligned.length === 0) {
    for (const candidate of fallbackChapterLists) {
      aligned = alignEbookChapters(candidate, audioChapterIds.length);
      if (aligned.length > 0) break;
    }
  }
  const mappings =
    aligned.length > 0
      ? buildSequentialAudiobookMappings(aligned, audioChapterIds, {
          ebookChapterId: aligned[0]!,
          audioChapterId: audioChapterIds[0]!,
        })
      : [];

  return {
    version: 1,
    title: manifest.book.title,
    ...(manifest.book.narrators?.[0] ? { narrator: manifest.book.narrators[0] } : {}),
    files: [file],
    chapters: audioChapters,
    mappings,
    createdAt: Date.now(),
    source: {
      kind: 'bookorbit',
      bookId: manifest.book.id,
      tracks: tracks.map((track) => ({
        index: track.index,
        startOffset: track.startOffset,
        duration: track.duration,
        contentUrl: track.contentUrl,
      })),
    },
  };
};
