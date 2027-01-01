import type { BookMetadata } from '@/libs/document';
import type { ABSServer } from '@/types/audiobookshelf';
import type { Book } from '@/types/book';

/** An audiobook file imported into the library and stored on the device (#9153, #10219). */
export const isAudioFileFormat = (format: Book['format']): boolean =>
  format === 'M4B' || format === 'M4A' || format === 'MP3';

/** Scheme prefix for the synthetic filePath of an ABS streaming audiobook. */
export const ABS_FILE_SCHEME = 'abs://';

/**
 * Scheme prefix for the ebook in an ABS item that also has audio (#8483).
 * The item's audiobook keeps `abs://`, so its ebook needs a path of its own.
 * Releases before this one parse only `abs://`, so they skip these rows
 * instead of treating them as an item gone from the server.
 */
const ABS_COMPANION_EBOOK_SCHEME = 'abs-ebook://';

/**
 * True when `book` plays through the audiobook player rather than the reader:
 * an Audiobookshelf stream, audio streamed from an OPDS catalog (#6224), or an
 * audiobook file imported into the library (#9153, #10219). Only that has a
 * local file.
 */
export const isAudiobook = (book: {
  format: Book['format'];
  metadata?: Book['metadata'];
}): boolean =>
  book.format === 'OPDSAUDIO' ||
  book.format === 'BOOKORBIT' ||
  isAudioFileFormat(book.format) ||
  (book.format === 'ABS' && book.metadata?.absMediaType !== 'ebook');

/** True when `book` is an ebook streamed from an Audiobookshelf server. */
export const isAbsEbook = (book: {
  format: Book['format'];
  metadata?: Book['metadata'];
}): boolean => book.format === 'ABS' && book.metadata?.absMediaType === 'ebook';

/**
 * True when a separate audiobook can be paired with the open book: a
 * reflowable EPUB with a table of contents. Reads the format the document
 * parsed as, since a book streamed from Audiobookshelf keeps `format: 'ABS'`
 * whatever file sits behind it.
 */
export const canPairAudiobook = (
  bookData:
    | {
        book?: Pick<Book, 'format'> | null;
        docFormat?: Book['format'];
        bookDoc?: { rendition?: { layout?: string }; toc?: unknown[] } | null;
      }
    | null
    | undefined,
): boolean =>
  (bookData?.docFormat ?? bookData?.book?.format) === 'EPUB' &&
  bookData?.bookDoc?.rendition?.layout !== 'pre-paginated' &&
  !!bookData?.bookDoc?.toc?.length;

/**
 * True when an ABS book's media can be downloaded for offline use: audiobooks
 * and ebooks, not podcast shows. Reads both copies of the media type: a
 * metadata edit drops the mirror until the next library sync.
 */
export const isAbsOfflineCapable = (book: {
  format: Book['format'];
  absMediaType?: Book['absMediaType'];
  metadata?: Book['metadata'];
}): boolean =>
  book.format === 'ABS' &&
  book.absMediaType !== 'podcast' &&
  book.metadata?.absMediaType !== 'podcast';

/** Books-relative folder holding an ABS audiobook downloaded for offline use. */
export const getAbsOfflineDir = (bookHash: string): string => `${bookHash}/abs-offline`;

/** Builds the synthetic filePath for an ABS book: `abs://<serverId>/<itemId>`. */
export const makeAbsFilePath = (serverId: string, itemId: string): string =>
  `${ABS_FILE_SCHEME}${serverId}/${itemId}`;

/** Builds the filePath of the ebook in an ABS item that also has audio: `abs-ebook://<serverId>/<itemId>`. */
export const makeAbsCompanionEbookPath = (serverId: string, itemId: string): string =>
  `${ABS_COMPANION_EBOOK_SCHEME}${serverId}/${itemId}`;

/**
 * Parses a `filePath` produced by {@link makeAbsFilePath} or
 * {@link makeAbsCompanionEbookPath}, or returns null if it isn't one.
 * `companion` marks the ebook of an item that also has audio.
 */
export const parseAbsFilePath = (
  filePath: string | undefined,
): { serverId: string; itemId: string; companion?: boolean } | null => {
  if (!filePath) return null;
  const companion = filePath.startsWith(ABS_COMPANION_EBOOK_SCHEME);
  if (!companion && !filePath.startsWith(ABS_FILE_SCHEME)) return null;
  const rest = filePath.slice(
    companion ? ABS_COMPANION_EBOOK_SCHEME.length : ABS_FILE_SCHEME.length,
  );
  const slashIndex = rest.indexOf('/');
  if (slashIndex < 0) return null;
  const serverId = rest.slice(0, slashIndex);
  const itemId = rest.slice(slashIndex + 1);
  if (!serverId || !itemId) return null;
  return companion ? { serverId, itemId, companion } : { serverId, itemId };
};

/**
 * Absolute media URL for a server-relative track path, authenticated by query
 * token (media elements cannot send headers). Takes the server row rather
 * than a client on purpose: callers pass the store's CURRENT row on every
 * load so a token rotated mid-session is used, not one captured at start.
 */
export const buildAbsMediaUrl = (
  server: Pick<ABSServer, 'url' | 'accessToken'>,
  contentPath: string,
): string => {
  const base = server.url.replace(/\/+$/, '');
  const separator = contentPath.includes('?') ? '&' : '?';
  // Encode the token: a `+`, `&`, or `#` in a non-JWT access token would
  // otherwise be reparsed as query syntax and the media request fail auth.
  return `${base}${contentPath}${separator}token=${encodeURIComponent(server.accessToken ?? '')}`;
};

/** Authenticated URL for the primary ebook file on an ABS item. */
export const buildAbsEbookUrl = (
  server: Pick<ABSServer, 'url' | 'accessToken'>,
  itemId: string,
): string => buildAbsMediaUrl(server, `/api/items/${encodeURIComponent(itemId)}/ebook`);

/**
 * Build the `metadata` payload an ABS stub syncs with.
 *
 * The cloud `books` row has no column for `filePath`, `duration`,
 * `absMediaType` or `episodeCount`, and the push strips `filePath` outright
 * because for every other format it is a device-local absolute path. An ABS
 * stub has no file at all — `abs://<serverId>/<itemId>` IS its identity, and
 * the mirrored fields are all a peer has to draw the row — so they travel
 * inside `metadata`, which does sync. Same trick a feed book uses for
 * `metadata.feedUrl` (src/services/rss/feedBookUrl.ts).
 *
 * Any existing metadata (a user's edit) is preserved; only the mirrors are
 * authoritative, so a metadata edit that dropped them is healed on the next
 * reconcile pass.
 */
export const buildAbsBookMetadata = (
  book: Pick<
    Book,
    | 'title'
    | 'author'
    | 'primaryLanguage'
    | 'metadata'
    | 'filePath'
    | 'duration'
    | 'absMediaType'
    | 'episodeCount'
  >,
): BookMetadata => ({
  title: book.title,
  author: book.author,
  language: book.primaryLanguage ?? '',
  ...book.metadata,
  absSource: book.filePath,
  absMediaType: book.absMediaType,
  absEpisodeCount: book.episodeCount,
  absDuration: book.duration,
});

/**
 * Rebuild the device-side fields of a pulled ABS row from its metadata mirror
 * (see {@link buildAbsBookMetadata}). A legacy row pushed before the mirror
 * existed carries nothing to rebuild from and is left untouched — it stays
 * filePath-less, and useBooksSync drops it on the way into the library.
 */
export const restoreAbsBookFields = (book: Book): void => {
  const source = book.metadata?.absSource;
  if (!source || !parseAbsFilePath(source)) return;
  book.filePath = source;
  book.absMediaType = book.metadata?.absMediaType;
  book.episodeCount = book.metadata?.absEpisodeCount;
  book.duration = book.metadata?.absDuration;
};

export interface LibraryOpenSplit {
  /** Set when the whole selection was a single audiobook: open it in the player instead. */
  audiobookHash: string | null;
  /** Remaining ids to open in the reader (audiobook ids filtered out). */
  readerIds: string[];
  /** True when a multi-id open dropped one or more audiobooks. */
  droppedAudiobooks: boolean;
}

/**
 * Splits a library "open these books" request by format: a lone audiobook
 * routes straight to the player, and a mixed multi-open drops audiobooks
 * from the reader ids (the caller toasts when droppedAudiobooks is true).
 * Shared by the library's tap, multi-select, and last-session-restore open
 * paths so the routing rule lives in exactly one place.
 */
export const splitLibraryOpenIds = (
  ids: string[],
  lookup: (hash: string) => Pick<Book, 'format' | 'metadata'> | undefined,
): LibraryOpenSplit => {
  if (ids.length === 1) {
    const book = lookup(ids[0]!);
    if (book && isAudiobook(book)) {
      return { audiobookHash: ids[0]!, readerIds: [], droppedAudiobooks: false };
    }
    return { audiobookHash: null, readerIds: ids, droppedAudiobooks: false };
  }
  const readerIds = ids.filter((id) => {
    const book = lookup(id);
    return !book || !isAudiobook(book);
  });
  return { audiobookHash: null, readerIds, droppedAudiobooks: readerIds.length < ids.length };
};
