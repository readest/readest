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
import { matchBookOrbitAudiobook } from './audiobookId';
import { BookOrbitClient } from './client';
import type { BookOrbitManifest } from './manifest';
import { buildBookOrbitPairing } from './pairing';
import { enqueueBookConfigWrite, useBookDataStore } from '@/store/bookDataStore';
import type { Book, BookConfig } from '@/types/book';
import type { SystemSettings } from '@/types/settings';

const AUTO_PAIR_MANIFEST_TIMEOUT_MS = 10_000;

type ClosableFile = File & { close?: () => void | Promise<void> };

const withTimeout = <T>(promise: Promise<T>, ms: number, label: string): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

export interface AutoPairDeps {
  book: Book;
  /** BookOrbit book id, taken from the acquisition href of the same entry. */
  bookId: number;
  loadManifest: (bookId: number) => Promise<BookOrbitManifest>;
  /** Ebook chapter ids in reading order, from the imported file's TOC. */
  loadTocChapterIds: (book: Book) => Promise<string[]>;
  /**
   * Optional ordered candidate chapter lists (top-level, leaf, flattened) so
   * hierarchical TOCs can be aligned without opening the book twice.
   */
  loadTocCandidateChapterLists?: (book: Book) => Promise<string[][]>;
  appService: {
    loadBookConfig: (book: Book, settings: SystemSettings) => Promise<BookConfig>;
    saveBookConfig: (book: Book, config: BookConfig, settings?: SystemSettings) => Promise<void>;
  };
  settings: SystemSettings;
}

const isEmptyBookOrbitAutoPairConfig = (config: BookConfig | null | undefined): boolean =>
  config?.audiobook?.source?.kind === 'bookorbit' &&
  Array.isArray(config.audiobook.mappings) &&
  config.audiobook.mappings.length === 0;

/** True when a chapter-mapped pairing was written, false when skipped or unmapped. */
export const autoPairBookOrbitAudiobook = async (deps: AutoPairDeps): Promise<boolean> => {
  const { book, bookId, loadManifest, loadTocChapterIds, appService, settings } = deps;
  try {
    if (book.format && book.format !== 'EPUB') return false;

    const initialConfig =
      useBookDataStore.getState().getConfig(book.hash) ??
      (await appService.loadBookConfig(book, settings));
    // Never overwrite a working or user-configured pairing. Only retry if a
    // prior BookOrbit auto-pairing was persisted with empty mappings.
    if (initialConfig.audiobook && !isEmptyBookOrbitAutoPairConfig(initialConfig)) return false;

    const candidateLists = deps.loadTocCandidateChapterLists
      ? await deps.loadTocCandidateChapterLists(book)
      : [await loadTocChapterIds(book)];
    const ebookChapterIds = candidateLists[0] ?? [];
    // With no TOC there is nothing to map the narration against; pairing the
    // audio to an empty list would produce an association that cannot narrate.
    if (candidateLists.every((list) => list.length === 0)) return false;

    const manifest = await loadManifest(bookId);
    const audiobook = buildBookOrbitPairing(manifest, ebookChapterIds, candidateLists.slice(1));
    if (audiobook.chapters.length === 0) return false;

    const hasMappings = audiobook.mappings.length > 0;
    // Serialize the config read-modify-write + live store publication with
    // bookDataStore.saveConfig so concurrent reader location/progress writes
    // cannot interleave and either revert location or drop the pairing.
    return await enqueueBookConfigWrite(book.hash, async () => {
      const latestConfig =
        useBookDataStore.getState().getConfig(book.hash) ??
        (await appService.loadBookConfig(book, settings));
      const isLatestEmptyAutoPair = isEmptyBookOrbitAutoPairConfig(latestConfig);
      if (latestConfig.audiobook && !isLatestEmptyAutoPair) return false;
      // When chapter counts disagree, still persist the pre-populated files and
      // chapters (without enabling ttsUseNarration) so AudiobookPairingDialog
      // opens ready for manual anchor selection, while isEmptyBookOrbitAutoPairConfig
      // above ensures future auto-pair retries are not blocked. Skip redundant
      // writes when an empty BookOrbit pairing is already persisted.
      if (!hasMappings && isLatestEmptyAutoPair) return false;

      const updatedAt = Date.now();
      await appService.saveBookConfig(
        book,
        {
          ...latestConfig,
          audiobook,
          ...(hasMappings
            ? { viewSettings: { ...latestConfig.viewSettings, ttsUseNarration: true } }
            : {}),
          updatedAt,
        } as BookConfig,
        settings,
      );

      // Publish the saved pairing into the live reader store when the book is
      // open so the active reader sees it immediately and future auto-saves do
      // not overwrite the pairing on disk.
      let updatedLiveBookData = false;
      useBookDataStore.setState((state) => {
        const bookData = state.booksData[book.hash];
        if (!bookData?.config) return state;
        if (bookData.config.audiobook && !isEmptyBookOrbitAutoPairConfig(bookData.config)) {
          return state;
        }
        updatedLiveBookData = true;
        return {
          booksData: {
            ...state.booksData,
            [book.hash]: {
              ...bookData,
              config: {
                ...bookData.config,
                audiobook,
                ...(hasMappings
                  ? { viewSettings: { ...bookData.config.viewSettings, ttsUseNarration: true } }
                  : {}),
                updatedAt,
              },
            },
          },
        };
      });
      if (hasMappings && updatedLiveBookData) {
        const { useReaderStore } = await import('@/store/readerStore');
        useReaderStore.setState((state) => {
          let changed = false;
          const nextViewStates = { ...state.viewStates };
          for (const [bookKey, viewState] of Object.entries(state.viewStates)) {
            if (
              bookKey.split('-')[0] === book.hash &&
              viewState?.viewSettings &&
              viewState.viewSettings.ttsUseNarration !== true
            ) {
              nextViewStates[bookKey] = {
                ...viewState,
                viewSettings: { ...viewState.viewSettings, ttsUseNarration: true },
              };
              changed = true;
            }
          }
          return changed ? { viewStates: nextViewStates } : state;
        });
      }
      return hasMappings;
    });
  } catch (error) {
    console.warn('[BookOrbit] auto-pairing the audiobook failed:', error);
    return false;
  }
};

/**
 * Ebook chapter id candidates, in reading order, for a book already imported
 * to disk.
 *
 * The TOC lives on the parsed document, which the import does not hand back,
 * so the file is opened once here -- the same thing the library search index
 * does to read a book outside the reader. Pre-paginated (fixed-layout) EPUBs
 * cannot be paired with audiobooks and return an empty list.
 */
export const loadEbookChapterCandidates = async (
  appService: {
    loadBookContent: (book: Book) => Promise<{ file: File }>;
    resolveNativeBookFilePath: (book: Book) => Promise<string | null>;
  },
  book: Book,
): Promise<string[][]> => {
  const [content, nativeFilePath] = await Promise.all([
    appService.loadBookContent(book),
    appService.resolveNativeBookFilePath(book),
  ]);
  let bookDoc:
    | {
        toc?: import('@/libs/document').TOCItem[];
        rendition?: { layout?: string };
        destroy?: () => void | Promise<void>;
      }
    | undefined;
  try {
    const { DocumentLoader } = await import('@/libs/document');
    const { collectCandidateChapterIds } = await import('./pairing');
    bookDoc = (
      await new DocumentLoader(content.file, {
        nativeFilePath: nativeFilePath ?? undefined,
      }).open()
    ).book;
    if (bookDoc.rendition?.layout === 'pre-paginated') return [];
    return collectCandidateChapterIds(bookDoc.toc ?? []);
  } finally {
    await Promise.resolve(bookDoc?.destroy?.()).catch(() => {});
    await Promise.resolve((content.file as ClosableFile)?.close?.()).catch(() => {});
  }
};

export const loadEbookChapterIds = async (
  appService: {
    loadBookContent: (book: Book) => Promise<{ file: File }>;
    resolveNativeBookFilePath: (book: Book) => Promise<string | null>;
  },
  book: Book,
): Promise<string[]> => {
  const candidates = await loadEbookChapterCandidates(appService, book);
  return candidates[0] ?? [];
};

/**
 * Best-effort BookOrbit auto-pairing for an ebook imported from an OPDS entry
 * that also advertises BookOrbit audio links.
 */
export const autoPairBookOrbitFromOPDS = async (params: {
  book: Book;
  audioHrefs: string[];
  appService: AutoPairDeps['appService'] & {
    loadBookContent: (book: Book) => Promise<{ file: File }>;
    resolveNativeBookFilePath: (book: Book) => Promise<string | null>;
  };
  settings: SystemSettings;
}): Promise<boolean> => {
  const { book, audioHrefs, appService, settings } = params;
  if (book.format !== 'EPUB') return false;
  const bookorbit = settings.bookorbit;
  if (!bookorbit || audioHrefs.length === 0) return false;
  const native = matchBookOrbitAudiobook(audioHrefs, bookorbit);
  if (!native) return false;
  return autoPairBookOrbitAudiobook({
    book,
    bookId: native.bookId,
    loadManifest: (id) =>
      withTimeout(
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
        AUTO_PAIR_MANIFEST_TIMEOUT_MS,
        'BookOrbit manifest fetch',
      ),
    loadTocChapterIds: (target) => loadEbookChapterIds(appService, target),
    loadTocCandidateChapterLists: (target) => loadEbookChapterCandidates(appService, target),
    appService,
    settings,
  });
};
