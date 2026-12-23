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
import type { Book, BookConfig } from '@/types/book';
import type { SystemSettings } from '@/types/settings';
import { matchBookOrbitAudiobook } from './audiobookId';
import { BookOrbitClient } from './client';
import type { BookOrbitManifest } from './manifest';
import {
  buildBookOrbitPairing,
  hasValidBookOrbitPairingDuration,
  isInvalidBookOrbitPairing,
} from './pairing';

export interface AutoPairDeps {
  book: Book;
  /** BookOrbit book id, taken from the acquisition href of the same entry. */
  bookId: number;
  loadManifest: (bookId: number) => Promise<BookOrbitManifest>;
  /** Ebook chapter ids in reading order, from the imported file's TOC. */
  loadTocChapterIds: (book: Book) => Promise<string[]>;
  appService: {
    loadBookConfig: (book: Book, settings: SystemSettings) => Promise<BookConfig>;
    saveBookConfig: (book: Book, config: BookConfig, settings?: SystemSettings) => Promise<void>;
  };
  settings: SystemSettings;
}

/** True when a pairing was written, false when it was skipped for any reason. */
export const autoPairBookOrbitAudiobook = async (deps: AutoPairDeps): Promise<boolean> => {
  const { book, bookId, loadManifest, loadTocChapterIds, appService, settings } = deps;
  try {
    const config = await appService.loadBookConfig(book, settings);
    // Never overwrite a valid pairing already there: the user may have adjusted
    // the mappings by hand, and a re-import must not throw that away. Allow
    // refreshing a BookOrbit pairing previously saved with missing/0s duration.
    if (config.audiobook && !isInvalidBookOrbitPairing(config.audiobook)) return false;

    const ebookChapterIds = await loadTocChapterIds(book);
    // With no TOC there is nothing to map the narration against; pairing the
    // audio to an empty list would produce an association that cannot narrate.
    if (ebookChapterIds.length === 0) return false;

    const manifest = await loadManifest(bookId);
    const audiobook = buildBookOrbitPairing(manifest, ebookChapterIds);
    if (audiobook.chapters.length === 0 || !hasValidBookOrbitPairingDuration(audiobook)) {
      return false;
    }

    // Re-read config after async TOC/manifest work so concurrent sync pulls
    // (progress, notes) are not overwritten by the pre-manifest snapshot, and
    // preserve config.updatedAt so local-only pairing never advances LWW.
    const latest = await appService.loadBookConfig(book, settings);
    if (latest.audiobook && !isInvalidBookOrbitPairing(latest.audiobook)) return false;

    const existing = latest.audiobook;
    let nextAudiobook = audiobook;
    if (
      existing?.source?.kind === 'bookorbit' &&
      existing.source.bookId === bookId &&
      existing.mappings.length > 0
    ) {
      const validEbookIds = new Set(ebookChapterIds);
      const validAudioIds = new Set(audiobook.chapters.map((chapter) => chapter.id));
      const preservedMappings = existing.mappings.filter(
        (mapping) =>
          validEbookIds.has(mapping.ebookChapterId) && validAudioIds.has(mapping.audioChapterId),
      );
      if (preservedMappings.length > 0) {
        nextAudiobook = { ...audiobook, mappings: preservedMappings };
      }
    }

    const isRepair = Boolean(existing);
    const ttsUseNarration =
      isRepair && latest.viewSettings?.ttsUseNarration !== undefined
        ? latest.viewSettings.ttsUseNarration
        : true;

    await appService.saveBookConfig(
      book,
      {
        ...latest,
        audiobook: nextAudiobook,
        viewSettings: { ...latest.viewSettings, ttsUseNarration },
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
): Promise<string[]> => {
  const [content, nativeFilePath] = await Promise.all([
    appService.loadBookContent(book),
    appService.resolveNativeBookFilePath(book),
  ]);
  const closeFile = () => (content.file as { close?: () => Promise<void> }).close?.();
  try {
    const { DocumentLoader } = await import('@/libs/document');
    const { collectTopLevelChapterIds } = await import('./pairing');
    const { book: bookDoc } = await new DocumentLoader(content.file, {
      nativeFilePath: nativeFilePath ?? undefined,
    }).open();
    try {
      // Top level only: the wizard's flattening pulls a story's sub-sections in as
      // chapters of their own, which never correspond to audio chapters.
      return collectTopLevelChapterIds(bookDoc?.toc ?? []);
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
