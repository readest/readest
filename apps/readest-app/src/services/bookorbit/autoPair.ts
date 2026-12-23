// Pairing a BookOrbit ebook with its audiobook at import time, without a wizard.
//
// The wizard exists because an Audiobookshelf ebook and audiobook are separate
// items a person has to match up. A BookOrbit entry is one book that happens to
// offer both -- its OPDS entry shows "Download EPUB" beside "Play" -- so there
// is no choice to present. Importing the ebook is enough to know what the
// narration is.
//
// Everything here is best effort: the import that triggered it must succeed
// whether or not the pairing does.
import { allowsSelfSignedCert } from '@/utils/tls';
import type { AudiobookChapterMapping, Book, BookConfig, PairedAudiobook } from '@/types/book';
import type { SystemSettings } from '@/types/settings';
import { matchBookOrbitAudiobook } from './audiobookId';
import { BookOrbitClient } from './client';
import type { BookOrbitManifest } from './manifest';
import {
  buildBookOrbitPairing,
  hasValidBookOrbitPairingDuration,
  isInvalidBookOrbitPairing,
} from './pairing';

interface EbookChapterIds {
  topLevel: string[];
  /** With sub-sections, which only a pairing made by hand maps. */
  all: string[];
}

export interface AutoPairDeps {
  book: Book;
  /** BookOrbit book id, taken from the acquisition href of the same entry. */
  bookId: number;
  loadManifest: (bookId: number) => Promise<BookOrbitManifest>;
  /** Ebook chapter ids in reading order, from the imported file's TOC. */
  loadTocChapterIds: (book: Book) => Promise<EbookChapterIds>;
  appService: {
    loadBookConfig: (book: Book, settings: SystemSettings) => Promise<BookConfig>;
    saveBookConfig: (book: Book, config: BookConfig, settings?: SystemSettings) => Promise<void>;
  };
  settings: SystemSettings;
}

const mapsAnyOf = (mappings: AudiobookChapterMapping[], ebookChapterIds: string[]): boolean =>
  mappings.some(({ ebookChapterId }) => ebookChapterIds.includes(ebookChapterId));

// The user may have adjusted the mappings by hand, and a re-import must not
// throw that away. Only a BookOrbit pairing is ever replaced: one saved without
// durations, or one carried over from a replaced EPUB whose chapters are not in
// this one.
const mustKeep = (saved: PairedAudiobook, ebookChapterIds: string[]): boolean =>
  saved.source?.kind !== 'bookorbit' ||
  (hasValidBookOrbitPairingDuration(saved) && mapsAnyOf(saved.mappings, ebookChapterIds));

/** True when a pairing was written, false when it was skipped for any reason. */
export const autoPairBookOrbitAudiobook = async (deps: AutoPairDeps): Promise<boolean> => {
  const { book, bookId, loadManifest, loadTocChapterIds, appService, settings } = deps;
  try {
    const config = await appService.loadBookConfig(book, settings);
    if (config.audiobook && config.audiobook.source?.kind !== 'bookorbit') return false;

    const { topLevel: ebookChapterIds, all: allChapterIds } = await loadTocChapterIds(book);
    // With no TOC there is nothing to map the narration against; pairing the
    // audio to an empty list would produce an association that cannot narrate.
    if (ebookChapterIds.length === 0) return false;
    if (config.audiobook && mustKeep(config.audiobook, allChapterIds)) return false;

    const manifest = await loadManifest(bookId);
    const audiobook = buildBookOrbitPairing(manifest, ebookChapterIds);
    if (audiobook.chapters.length === 0) return false;

    // Re-read config after async TOC/manifest work so concurrent sync pulls
    // (progress, notes) are not overwritten by the pre-manifest snapshot, and
    // preserve config.updatedAt so local-only pairing never advances LWW.
    const latest = await appService.loadBookConfig(book, settings);
    const saved = latest.audiobook;
    // Unpaired meanwhile.
    if (config.audiobook && !saved) return false;
    if (saved) {
      if (mustKeep(saved, allChapterIds) || !hasValidBookOrbitPairingDuration(audiobook)) {
        return false;
      }
      // The same recording keeps its chapter ids, so the saved mappings still apply.
      const audioIds = new Set(audiobook.chapters.map(({ id }) => id));
      const mappings = saved.mappings.filter(({ audioChapterId }) => audioIds.has(audioChapterId));
      if (mapsAnyOf(mappings, allChapterIds) || audiobook.mappings.length === 0) {
        audiobook.mappings = mappings;
      }
    } else if (!(audiobook.files[0]!.duration > 0)) {
      // Nothing can play until the server knows the durations. Saved unmapped,
      // Read Aloud keeps its voice and a later library sync asks again.
      audiobook.mappings = [];
    }

    await appService.saveBookConfig(
      book,
      {
        ...latest,
        audiobook,
        // Replacing a pairing keeps the voice chosen for the book since.
        viewSettings: saved
          ? latest.viewSettings
          : { ...latest.viewSettings, ttsUseNarration: true },
      } as BookConfig,
      settings,
    );
    return true;
  } catch (error) {
    console.warn('[BookOrbit] auto-pairing the audiobook failed:', error);
    return false;
  }
};

/**
 * Repairs a pairing saved without durations. The library sync retries it every
 * few minutes, so the server is asked before the ebook is opened for its TOC.
 */
export const refreshBookOrbitPairing = async (deps: AutoPairDeps): Promise<boolean> => {
  const manifest = await deps.loadManifest(deps.bookId);
  if (!hasValidBookOrbitPairingDuration(buildBookOrbitPairing(manifest, []))) return false;
  const { audiobook } = await deps.appService.loadBookConfig(deps.book, deps.settings);
  if (!isInvalidBookOrbitPairing(audiobook)) return false;
  return autoPairBookOrbitAudiobook({ ...deps, loadManifest: async () => manifest });
};

/**
 * Ebook chapter ids, in reading order, for a book already imported to disk.
 *
 * The TOC lives on the parsed document, which the import does not hand back,
 * so the file is opened once here -- the same thing the library search index
 * does to read a book outside the reader. Sub-sections are left out: only a
 * top-level entry can correspond to an audio chapter.
 */
export const loadEbookChapterIds = async (
  appService: {
    loadBookContent: (book: Book) => Promise<{ file: File }>;
    resolveNativeBookFilePath: (book: Book) => Promise<string | null>;
  },
  book: Book,
): Promise<EbookChapterIds> => {
  const [content, nativeFilePath] = await Promise.all([
    appService.loadBookContent(book),
    appService.resolveNativeBookFilePath(book),
  ]);
  const closeFile = () => (content.file as { close?: () => Promise<void> }).close?.();
  try {
    const { DocumentLoader } = await import('@/libs/document');
    const { collectAllChapterIds, collectTopLevelChapterIds } = await import('./pairing');
    const { book: bookDoc } = await new DocumentLoader(content.file, {
      nativeFilePath: nativeFilePath ?? undefined,
    }).open();
    try {
      // Top level only: the wizard's flattening pulls a story's sub-sections in as
      // chapters of their own, which never correspond to audio chapters.
      const toc = bookDoc?.toc ?? [];
      return { topLevel: collectTopLevelChapterIds(toc), all: collectAllChapterIds(toc) };
    } finally {
      // A PDF's pdf.js worker outlives GC (#5387).
      await bookDoc?.destroy?.();
    }
  } finally {
    await closeFile();
  }
};

/**
 * Pairs an ebook imported from an OPDS entry with the entry's audiobook, when
 * its audio links are on the BookOrbit server set up in Integrations. Shared by
 * the catalog's download button and subscription auto-download.
 */
export const autoPairBookOrbitFromOPDS = async (
  book: Book,
  audioHrefs: string[],
  appService: AutoPairDeps['appService'] & Parameters<typeof loadEbookChapterIds>[0],
  settings: SystemSettings,
): Promise<boolean> => {
  const bookorbit = settings.bookorbit;
  const native = bookorbit && matchBookOrbitAudiobook(audioHrefs, bookorbit);
  if (!native) return false;
  return autoPairBookOrbitAudiobook({
    book,
    bookId: native.bookId,
    loadManifest: (id) =>
      new BookOrbitClient(
        {
          serverUrl: bookorbit.serverUrl,
          username: bookorbit.username,
          password: bookorbit.password,
          apiKey: bookorbit.apiKey,
          customHeaders: bookorbit.customHeaders,
          allowSelfSignedCert: allowsSelfSignedCert(bookorbit),
        },
        { onTokensUpdated: () => {} },
      ).getManifest(id),
    loadTocChapterIds: (target) => loadEbookChapterIds(appService, target),
    appService,
    settings,
  });
};
